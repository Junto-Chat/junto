import {
  DEFAULT_AUTO_COMPRESS_TOKENS,
  DEFAULT_REACTIONS,
  ReactionSet,
  newId,
  parseGitHubUrl,
  type RepoStatus,
  type Table,
  type UpdateTable,
} from '@junto/shared';
import type { Db } from './index';

export type TableRow = {
  id: string;
  slug: string;
  name: string;
  repo_path: string;
  remote_url: string | null;
  default_branch: string | null;
  retention_days: number | null;
  archived: number;
  /** ADR 0038; absent only on rows built in code before insert (the column defaults to 0). */
  auto_setup?: number;
  /** ADR 0039; absent only on rows built in code before insert (the column defaults to 'tagged'). */
  ai_replies?: 'tagged' | 'always';
  auto_compress_tokens?: number;
  /** ADR 0040 (columns default to 'hook' and '.junto/deploy.sh'). */
  deploy_mode?: 'hook' | 'script';
  deploy_script?: string;
  /** ADR 0041; a data URL, or null for the default mark. */
  icon?: string | null;
  /** ADR 0042: JSON array of five emoji; NULL = the defaults. */
  reactions?: string | null;
  created_by: string;
  created_at: number;
  repo_status: RepoStatus;
};
type TableListRow = TableRow & {
  last_read_message_id: string | null;
  main_agent_id?: string | null;
  unread_count: number;
  has_unread_mention: number;
};

/** Turn a table name into a slug candidate: [a-z0-9-], 1–40 chars, starting with a letter or digit. */
export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return base === '' ? 'table' : base;
}

export function createTables(db: Db, workspaceDir: string, now: () => number = Date.now) {
  const bySlug = db.prepare<[string], { id: string }>('SELECT id FROM tables WHERE slug = ?');
  const rowBySlug = db.prepare<[string], TableRow>('SELECT * FROM tables WHERE slug = ?');
  const byId = db.prepare<[string], TableRow>('SELECT * FROM tables WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO tables (id, slug, name, repo_path, remote_url, default_branch, retention_days, archived, created_by, created_at, repo_status)
     VALUES (@id, @slug, @name, @repo_path, @remote_url, @default_branch, @retention_days, @archived, @created_by, @created_at, @repo_status)`,
  );
  // Unread = newer than the marker, not mine, not an activity log (PLAN step 2.9).
  const listSql = (includeArchived: boolean) => `
    SELECT r.*, rm.last_read_message_id, rm.main_agent_id,
      (SELECT COUNT(*) FROM messages m
        WHERE m.table_id = r.id AND m.private_to IS NULL
          AND (rm.last_read_message_id IS NULL OR m.id > rm.last_read_message_id)
          AND m.kind != 'ai_activity'
          AND (m.author_user_id IS NULL OR m.author_user_id != @userId)) AS unread_count,
      EXISTS (SELECT 1 FROM messages m, json_each(m.meta, '$.mentions') j
        WHERE m.table_id = r.id AND m.private_to IS NULL
          AND (rm.last_read_message_id IS NULL OR m.id > rm.last_read_message_id)
          AND (m.author_user_id IS NULL OR m.author_user_id != @userId)
          AND json_valid(m.meta)
          AND json_extract(j.value, '$.userId') = @userId) AS has_unread_mention
    FROM tables r
    LEFT JOIN table_members rm ON rm.table_id = r.id AND rm.user_id = @userId
    ${includeArchived ? '' : 'WHERE r.archived = 0'}
    ORDER BY r.created_at, r.id`;
  const list = db.prepare<[{ userId: string }], TableListRow>(listSql(false));
  const listAll = db.prepare<[{ userId: string }], TableListRow>(listSql(true));
  const setRepo = db.prepare(
    'UPDATE tables SET repo_status = @status, remote_url = COALESCE(@remote, remote_url) WHERE id = @id',
  );
  const remove = db.prepare('DELETE FROM tables WHERE id = ?');
  const active = db.prepare<[], TableRow>('SELECT * FROM tables WHERE archived = 0');
  const withRetention = db.prepare<[], TableRow>(
    'SELECT * FROM tables WHERE retention_days IS NOT NULL',
  );

  return {
    get: (id: string) => byId.get(id),
    getBySlug: (slug: string) => rowBySlug.get(slug),
    listFor: (userId: string, includeArchived = false) =>
      (includeArchived ? listAll : list).all({ userId }).map(toTable),
    getFor(id: string, userId: string): Table | undefined {
      return listAll
        .all({ userId })
        .map(toTable)
        .find((r) => r.id === id);
    },
    withRetention: () => withRetention.all(),
    active: () => active.all(),
    setRepoStatus(id: string, status: RepoStatus, remoteUrl: string | null = null): void {
      setRepo.run({ id, status, remote: remoteUrl });
    },
    remove: (id: string) => void remove.run(id),
    /**
     * Insert a table with a unique slug. `isTaken` lets the caller also skip slugs whose folder
     * already exists in /workspace (an AI may have created one).
     */
    create(
      name: string,
      createdBy: string,
      opts: {
        isTaken?: (slug: string) => boolean;
        repoStatus?: RepoStatus;
        remoteUrl?: string | null;
      } = {},
    ): TableRow {
      const taken = (slug: string) => !!bySlug.get(slug) || (opts.isTaken?.(slug) ?? false);
      return db.transaction(() => {
        const base = slugify(name);
        let slug = base;
        for (let n = 2; taken(slug); n++) {
          const suffix = `-${n}`;
          slug = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
        }
        const row: TableRow = {
          id: newId(),
          slug,
          name,
          repo_path: `${workspaceDir}/${slug}`,
          remote_url: opts.remoteUrl ?? null,
          default_branch: 'main',
          retention_days: null,
          archived: 0,
          created_by: createdBy,
          created_at: now(),
          repo_status: opts.repoStatus ?? 'ready',
        };
        insert.run(row);
        return row;
      })();
    },
    /** ADR 0040: how `/deploy` deploys this table. */
    setDeploy(id: string, mode: 'hook' | 'script', script?: string): void {
      db.prepare(
        'UPDATE tables SET deploy_mode = @mode, deploy_script = COALESCE(@script, deploy_script) WHERE id = @id',
      ).run({ id, mode, script: script ?? null });
    },
    /** Renaming changes the name only, never the slug or folder. */
    update(id: string, patch: UpdateTable): TableRow | undefined {
      const sets: string[] = [];
      const params: Record<string, unknown> = { id };
      if (patch.name !== undefined) {
        sets.push('name = @name');
        params.name = patch.name;
      }
      if (patch.remoteUrl !== undefined) {
        sets.push('remote_url = @remote_url');
        params.remote_url =
          patch.remoteUrl === null ? null : (parseGitHubUrl(patch.remoteUrl)?.url ?? null);
      }
      if (patch.defaultBranch !== undefined) {
        sets.push('default_branch = @default_branch');
        params.default_branch = patch.defaultBranch;
      }
      if (patch.retentionDays !== undefined) {
        sets.push('retention_days = @retention_days');
        params.retention_days = patch.retentionDays;
      }
      if (patch.archived !== undefined) {
        sets.push('archived = @archived');
        params.archived = patch.archived ? 1 : 0;
      }
      if (patch.aiReplies !== undefined) {
        sets.push('ai_replies = @ai_replies');
        params.ai_replies = patch.aiReplies;
      }
      if (patch.autoCompressTokens !== undefined) {
        sets.push('auto_compress_tokens = @auto_compress_tokens');
        params.auto_compress_tokens = patch.autoCompressTokens;
      }
      if (patch.reactions !== undefined) {
        sets.push('reactions = @reactions');
        params.reactions = patch.reactions === null ? null : JSON.stringify(patch.reactions);
      }
      if (patch.icon !== undefined) {
        sets.push('icon = @icon');
        params.icon = patch.icon;
      }
      if (patch.autoSetup !== undefined) {
        sets.push('auto_setup = @auto_setup');
        params.auto_setup = patch.autoSetup ? 1 : 0;
      }
      if (sets.length > 0)
        db.prepare(`UPDATE tables SET ${sets.join(', ')} WHERE id = @id`).run(params);
      return byId.get(id);
    },
  };
}
export type Tables = ReturnType<typeof createTables>;

function toTable(r: TableListRow): Table {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    repoPath: r.repo_path,
    remoteUrl: r.remote_url,
    defaultBranch: r.default_branch,
    retentionDays: r.retention_days,
    archived: r.archived === 1,
    autoSetup: r.auto_setup === 1,
    aiReplies: r.ai_replies ?? 'tagged',
    autoCompressTokens: r.auto_compress_tokens ?? DEFAULT_AUTO_COMPRESS_TOKENS,
    icon: r.icon ?? null,
    reactions: tableReactions(r.reactions),
    createdBy: r.created_by,
    createdAt: r.created_at,
    repoStatus: r.repo_status,
    unreadCount: r.unread_count,
    hasUnreadMention: r.has_unread_mention === 1,
    lastReadMessageId: r.last_read_message_id,
    myMainAgentId: r.main_agent_id ?? null,
  };
}

/** The stored five, or the defaults if unset or unreadable. */
function tableReactions(raw: string | null | undefined): string[] {
  if (raw) {
    try {
      const parsed = ReactionSet.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // fall through to the defaults
    }
  }
  return [...DEFAULT_REACTIONS];
}
