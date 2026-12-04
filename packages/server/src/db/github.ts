import type { Db } from './index';

type Row = {
  user_id: string;
  github_login: string;
  access_token_enc: Buffer;
  scopes: string | null;
  created_at: number;
  updated_at: number;
};

export function createGitHubConnections(db: Db, now: () => number = Date.now) {
  const get = db.prepare<[string], Row>('SELECT * FROM github_connections WHERE user_id = ?');
  const upsert = db.prepare(
    `INSERT INTO github_connections (user_id, github_login, access_token_enc, refresh_token_enc, expires_at, scopes, created_at, updated_at)
     VALUES (@user_id, @github_login, @access_token_enc, NULL, NULL, @scopes, @now, @now)
     ON CONFLICT(user_id) DO UPDATE SET github_login = excluded.github_login,
       access_token_enc = excluded.access_token_enc, scopes = excluded.scopes, updated_at = excluded.updated_at`,
  );
  const remove = db.prepare('DELETE FROM github_connections WHERE user_id = ?');
  return {
    get: (userId: string) => get.get(userId),
    upsert(userId: string, login: string, tokenEnc: Buffer, scopes: string | null): void {
      upsert.run({
        user_id: userId,
        github_login: login,
        access_token_enc: tokenEnc,
        scopes,
        now: now(),
      });
    },
    remove: (userId: string) => void remove.run(userId),
  };
}
export type GitHubConnections = ReturnType<typeof createGitHubConnections>;
