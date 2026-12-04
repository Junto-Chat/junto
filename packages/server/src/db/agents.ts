import {
  AiAvatar,
  capitalizeAiName,
  newId,
  type Agent,
  type AgentAuth,
  type AgentEffort,
  type CreateAgent,
  type UpdateAgent,
} from '@junto/shared';
import type { Db } from './index';

export type AgentRow = {
  id: string;
  owner_id: string;
  name: string;
  avatar: string | null;
  provider: Agent['provider'];
  character: string | null;
  model: string | null;
  effort: AgentEffort | null;
  auth: AgentAuth | null;
  created_at: number;
  archived: number;
};

/** ADR 0045: people's AI agents. An owner's first agent has the owner's user id. */
export function createAgents(db: Db, now: () => number = Date.now) {
  const byId = db.prepare<[string], AgentRow>('SELECT * FROM agents WHERE id = ?');
  const active = db.prepare<[], AgentRow>(
    'SELECT * FROM agents WHERE archived = 0 ORDER BY created_at, id',
  );
  const ofOwner = db.prepare<[string], AgentRow>(
    'SELECT * FROM agents WHERE owner_id = ? AND archived = 0 ORDER BY (id = owner_id) DESC, created_at, id',
  );
  const insert = db.prepare(
    `INSERT INTO agents (id, owner_id, name, avatar, provider, character, model, effort, auth, created_at, archived)
     VALUES (@id, @owner_id, @name, @avatar, @provider, @character, @model, @effort, @auth, @created_at, 0)`,
  );
  const mainAt = db.prepare<[string, string], { main_agent_id: string | null }>(
    'SELECT main_agent_id FROM table_members WHERE table_id = ? AND user_id = ?',
  );
  const setMainAt = db.prepare(
    `INSERT INTO table_members (table_id, user_id, joined_at, main_agent_id) VALUES (@table, @user, @now, @agent)
     ON CONFLICT(table_id, user_id) DO UPDATE SET main_agent_id = excluded.main_agent_id`,
  );
  return {
    get: (id: string) => byId.get(id),
    /** An agent that exists and isn't archived. */
    live: (id: string) => {
      const a = byId.get(id);
      return a && a.archived === 0 ? a : undefined;
    },
    list: () => active.all(),
    ofOwner: (ownerId: string) => ofOwner.all(ownerId),
    /** The owner's first agent (same id as the owner), created with the user. */
    ensurePrimary(ownerId: string, name: string, createdAt: number): void {
      if (byId.get(ownerId)) return;
      insert.run({
        id: ownerId,
        owner_id: ownerId,
        name,
        avatar: null,
        provider: 'claude',
        character: null,
        model: null,
        effort: null,
        auth: null,
        created_at: createdAt,
      });
    },
    create(ownerId: string, a: CreateAgent): AgentRow {
      const id = newId();
      insert.run({
        id,
        owner_id: ownerId,
        name: capitalizeAiName(a.name),
        avatar: a.avatar ?? null,
        provider: a.provider,
        character: a.character || null,
        model: a.model ?? null,
        effort: a.effort ?? null,
        auth: a.auth ?? null,
        created_at: now(),
      });
      return byId.get(id)!;
    },
    update(id: string, patch: UpdateAgent): AgentRow | undefined {
      const sets: string[] = [];
      const params: Record<string, unknown> = { id };
      if (patch.name !== undefined) {
        sets.push('name = @name');
        params.name = capitalizeAiName(patch.name);
      }
      if (patch.avatar !== undefined) {
        sets.push('avatar = @avatar');
        params.avatar = patch.avatar;
      }
      if (patch.provider !== undefined) {
        sets.push('provider = @provider');
        params.provider = patch.provider;
      }
      if (patch.character !== undefined) {
        sets.push('character = @character');
        params.character = patch.character || null;
      }
      if (patch.model !== undefined) {
        sets.push('model = @model');
        params.model = patch.model;
      }
      if (patch.effort !== undefined) {
        sets.push('effort = @effort');
        params.effort = patch.effort;
      }
      if (patch.auth !== undefined) {
        sets.push('auth = @auth');
        params.auth = patch.auth;
      }
      if (sets.length > 0)
        db.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = @id`).run(params);
      return byId.get(id);
    },
    archive: (id: string) => void db.prepare('UPDATE agents SET archived = 1 WHERE id = ?').run(id),
    /** Which of the owner's agents answers their untagged messages and whispers at this table. */
    mainAt(tableId: string, ownerId: string): string {
      const chosen = mainAt.get(tableId, ownerId)?.main_agent_id;
      const live = chosen ? byId.get(chosen) : undefined;
      return live && live.archived === 0 && live.owner_id === ownerId ? live.id : ownerId;
    },
    setMainAt(tableId: string, ownerId: string, agentId: string): void {
      setMainAt.run({ table: tableId, user: ownerId, agent: agentId, now: now() });
    },
  };
}
export type Agents = ReturnType<typeof createAgents>;

export function toAgent(r: AgentRow): Agent {
  const avatar = AiAvatar.safeParse(r.avatar);
  return {
    id: r.id,
    ownerId: r.owner_id,
    name: r.name,
    avatar: avatar.success ? avatar.data : null,
    provider: r.provider,
  };
}
