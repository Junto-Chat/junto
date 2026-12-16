import {
  AiBrokerResult,
  Attachment,
  RunContext,
  ServerInfo,
  type AiGitRequest,
  type AiPullRequest,
  type AiPullRequestEdit,
} from '@junto/shared';
import type { z } from 'zod';

/** HTTP to the room server. Identity comes from tailscale serve (the request is from our own device). */
export function serverApi(serverUrl: string, devAs?: string) {
  const base = serverUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = devAs
    ? { cookie: `junto_dev_as=${encodeURIComponent(devAs)}` }
    : {};
  async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const res = await fetch(base + path, { headers });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return schema.parse(await res.json());
  }
  async function post<T>(path: string, body: unknown, schema: z.ZodType<T>): Promise<T> {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 500);
      try {
        const j = JSON.parse(text) as { error?: unknown };
        if (typeof j.error === 'string') msg = j.error;
      } catch {
        // not JSON: keep the raw text
      }
      throw new Error(msg);
    }
    return schema.parse(JSON.parse(text));
  }
  return {
    base,
    headers,
    wsUrl: `${base.replace(/^http/, 'ws')}/ws?client=helper`,
    serverInfo: () => get('/api/server-info', ServerInfo),
    runContext: (runId: string) => get(`/api/runs/${runId}/context?chatOnly=1`, RunContext),
    /** ADR 0028: the AI's network git and deploy requests, as this device's user. */
    aiGit: (req: AiGitRequest) => post('/api/ai/git', req, AiBrokerResult),
    aiPullRequest: (req: AiPullRequest) => post('/api/ai/pull-request', req, AiBrokerResult),
    aiPullRequestEdit: (req: AiPullRequestEdit) =>
      post('/api/ai/pull-request/edit', req, AiBrokerResult),
    aiDeploy: (runId?: string) => post('/api/ai/deploy', runId ? { runId } : {}, AiBrokerResult),
    /** ADR 0031: a file for a message (here: one the owner's AI made), as this device's user. */
    async upload(tableId: string, name: string, bytes: Buffer): Promise<Attachment> {
      const res = await fetch(`${base}/api/tables/${tableId}/uploads`, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/octet-stream',
          'x-junto-filename': encodeURIComponent(name),
        },
        body: bytes,
      });
      if (!res.ok)
        throw new Error(`upload: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return Attachment.parse(await res.json());
    },
  };
}
export type ServerApi = ReturnType<typeof serverApi>;
