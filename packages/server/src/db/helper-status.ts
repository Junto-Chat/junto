import type { HelperBuild, ProviderStatus } from '@junto/shared';
import type { Db } from './index';

export function createHelperStatus(db: Db, now: () => number = Date.now) {
  const upsert = db.prepare(
    `INSERT INTO helper_status (user_id, version, claude_ok, claude_version, ssh_ok, ssh_checked_at, last_heartbeat)
     VALUES (@user_id, @version, @claude_ok, @claude_version, @ssh_ok, @now, @now)
     ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, claude_ok = excluded.claude_ok,
       claude_version = excluded.claude_version, ssh_ok = excluded.ssh_ok, ssh_checked_at = excluded.ssh_checked_at,
       last_heartbeat = excluded.last_heartbeat`,
  );
  const beat = db.prepare('UPDATE helper_status SET last_heartbeat = ? WHERE user_id = ?');
  const get = db.prepare<
    [string],
    {
      version: string;
      claude_ok: number;
      claude_version: string | null;
      ssh_ok: number;
      ssh_checked_at: number;
      last_heartbeat: number;
    }
  >('SELECT * FROM helper_status WHERE user_id = ?');
  const builds = new Map<string, HelperBuild | null>();
  /** ADR 0045: the coding agents each helper last reported. */
  const providers = new Map<string, ProviderStatus[]>();
  return {
    hello(
      userId: string,
      h: {
        version: string;
        claudeOk: boolean;
        claudeVersion: string | null;
        sshOk: boolean;
        build?: HelperBuild | null;
        providers?: ProviderStatus[];
      },
    ): void {
      builds.set(userId, h.build ?? null);
      if (h.providers) providers.set(userId, h.providers);
      upsert.run({
        user_id: userId,
        version: h.version,
        claude_ok: h.claudeOk ? 1 : 0,
        claude_version: h.claudeVersion,
        ssh_ok: h.sshOk ? 1 : 0,
        now: now(),
      });
    },
    heartbeat: (userId: string) => void beat.run(now(), userId),
    get: (userId: string) => get.get(userId),
    /** The binary the user's helper said it runs in its last hello (memory only: helpers re-send it). */
    build: (userId: string): HelperBuild | null => builds.get(userId) ?? null,
    providers: (userId: string): ProviderStatus[] => providers.get(userId) ?? [],
  };
}
export type HelperStatusRepo = ReturnType<typeof createHelperStatus>;
