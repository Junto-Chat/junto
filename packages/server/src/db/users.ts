import {
  AiAvatar,
  capitalizeAiName,
  DEFAULT_NOTIFY_PREFS,
  newId,
  NotifyPrefs,
  type Me,
  type PublicUser,
  type UpdateMe,
} from '@junto/shared';
import { parseJsonColumn } from './json';
import type { Identity } from '../auth/identity';
import type { Db } from './index';

export type UserRow = {
  id: string;
  tailnet_login: string;
  display_name: string;
  avatar_url: string | null;
  /** ADR 0043. */
  ai_character?: string | null;
  ai_name: string;
  git_name: string | null;
  git_email: string | null;
  created_at: number;
  notify_prefs?: string | null;
  ai_avatar?: string | null;
};

export function createUsers(db: Db, now: () => number = Date.now) {
  const byLogin = db.prepare<[string], UserRow>('SELECT * FROM users WHERE tailnet_login = ?');
  const byId = db.prepare<[string], UserRow>('SELECT * FROM users WHERE id = ?');
  const all = db.prepare<[], UserRow>('SELECT * FROM users ORDER BY created_at, id');
  const insert = db.prepare(
    `INSERT INTO users (id, tailnet_login, display_name, avatar_url, ai_name, git_name, git_email, created_at)
     VALUES (@id, @tailnet_login, @display_name, @avatar_url, @ai_name, @git_name, @git_email, @created_at)`,
  );
  const setAvatar = db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?');
  const insertPrimary = db.prepare(
    `INSERT OR IGNORE INTO agents (id, owner_id, name, avatar, provider, character, created_at, archived)
     VALUES (@id, @id, @name, NULL, 'claude', NULL, @created_at, 0)`,
  );
  // The users table keeps the first agent's name, avatar and character too (ADR 0045); both stay in step.
  const mirrorToAgent = db.prepare(
    'UPDATE agents SET name = @name, avatar = @avatar, character = @character WHERE id = @id',
  );

  return {
    /**
     * Upsert by tailnet login. Display name, AI name and git identity are set on first sight
     * only (users may override them later); the avatar follows Tailscale.
     */
    upsert(identity: Identity): UserRow {
      const existing = byLogin.get(identity.login);
      if (existing) {
        if (existing.avatar_url !== identity.avatarUrl) {
          setAvatar.run(identity.avatarUrl, existing.id);
          existing.avatar_url = identity.avatarUrl;
        }
        return existing;
      }
      const row: UserRow = {
        id: newId(),
        tailnet_login: identity.login,
        display_name: identity.name,
        avatar_url: identity.avatarUrl,
        ai_name: capitalizeAiName(`${identity.name}'s Claude`),
        git_name: identity.name,
        git_email: identity.login.includes('@') ? identity.login : null,
        created_at: now(),
      };
      try {
        db.transaction(() => {
          insert.run(row);
          // ADR 0045: everyone's first AI agent has their user id.
          insertPrimary.run({ id: row.id, name: row.ai_name, created_at: row.created_at });
        })();
        return row;
      } catch (err) {
        // Two first requests racing: the other one won.
        const raced = byLogin.get(identity.login);
        if (raced) return raced;
        throw err;
      }
    },
    get: (id: string) => byId.get(id),
    list: () => all.all(),
    update(id: string, patch: UpdateMe): UserRow | undefined {
      const cols: Record<keyof UpdateMe, string> = {
        displayName: 'display_name',
        aiName: 'ai_name',
        aiAvatar: 'ai_avatar',
        gitName: 'git_name',
        gitEmail: 'git_email',
        notifyPrefs: 'notify_prefs',
        aiCharacter: 'ai_character',
      };
      const sets = (Object.keys(patch) as (keyof UpdateMe)[]).filter((k) => patch[k] !== undefined);
      if (sets.length > 0) {
        const sql = `UPDATE users SET ${sets.map((k) => `${cols[k]} = @${k}`).join(', ')} WHERE id = @id`;
        const values = Object.fromEntries(
          sets.map((k) => [
            k,
            k === 'notifyPrefs'
              ? JSON.stringify(patch[k])
              : k === 'aiName'
                ? capitalizeAiName(patch.aiName!)
                : k === 'aiCharacter'
                  ? patch.aiCharacter || null
                  : patch[k],
          ]),
        );
        db.prepare(sql).run({ ...values, id });
        const u = byId.get(id);
        if (u)
          mirrorToAgent.run({
            id,
            name: u.ai_name,
            avatar: u.ai_avatar ?? null,
            character: u.ai_character ?? null,
          });
      }
      return byId.get(id);
    },
  };
}
export type Users = ReturnType<typeof createUsers>;

export function toMe(row: UserRow, hostLogin: string | undefined): Me {
  return {
    id: row.id,
    login: row.tailnet_login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    aiName: row.ai_name,
    aiAvatar: aiAvatarOf(row),
    gitName: row.git_name,
    gitEmail: row.git_email,
    isHost: hostLogin !== undefined && hostLogin !== '' && row.tailnet_login === hostLogin,
    notifyPrefs: parseJsonColumn(NotifyPrefs, row.notify_prefs ?? null) ?? DEFAULT_NOTIFY_PREFS,
    aiCharacter: row.ai_character ?? '',
  };
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    aiName: row.ai_name,
    aiAvatar: aiAvatarOf(row),
  };
}

/** A stored preset that no longer exists (or a bad value) reads as the default. */
function aiAvatarOf(row: UserRow): AiAvatar | null {
  const r = AiAvatar.safeParse(row.ai_avatar);
  return r.success ? r.data : null;
}

/** ADR 0045: the first agent changed through the agents API: keep the users row in step. */
export function mirrorPrimaryAgent(
  db: Db,
  a: { id: string; name: string; avatar: string | null; character: string | null },
): void {
  db.prepare(
    'UPDATE users SET ai_name = @name, ai_avatar = @avatar, ai_character = @character WHERE id = @id',
  ).run(a);
}
