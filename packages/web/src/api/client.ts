import {
  AgentList,
  MyAgent,
  MyAgentList,
  OpenRouterModelList,
  type CreateAgent,
  type UpdateAgent,
  ApiError,
  BuildInfo,
  TableCollab,
  type UpdateTableCollab,
  ServiceLogs,
  Attachment,
  DeployStatus,
  type DeployConfig,
  type DeployModeConfig,
  DevicePoll,
  DeviceStart,
  GitBranches,
  GitCommitFiles,
  GitCommitResult,
  GitDiff,
  GitHubStatus,
  GitLog,
  GitNetworkResult,
  GitStatus,
  TablePorts,
  ServerSettings,
  SessionList,
  TableUsage,
  Invite,
  SetupChecklist,
  RestoreResult,
  SnapshotDiffFiles,
  FileResponse,
  FilesResponse,
  OkResponse,
  PutFileResponse,
  SetupRun,
  SetupStatus,
  TreeResponse,
  type FsOp,
  Me,
  Message,
  MessagePage,
  Table,
  TableList,
  UserList,
  type CreateMessage,
  type UpdateMe,
  type UpdateTable,
} from '@junto/shared';
import type { z } from 'zod';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Typed fetch: every response is parsed with the shared Zod schema. */
async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  schema: z.ZodType<T>,
  body?: unknown,
): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      ApiError.safeParse(data).data?.error ?? `HTTP ${res.status}`,
    );
  }
  return schema.parse(data);
}

/** Upload one file as raw bytes (ADR 0031); returns the attachment to send with a message. */
async function uploadFile(tableId: string, file: File): Promise<Attachment> {
  const res = await fetch(`/api/tables/${tableId}/uploads`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/octet-stream',
      'x-junto-filename': encodeURIComponent(file.name || 'pasted-image.png'),
      'x-junto-mime': file.type,
    },
    body: file,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = res.status === 413 ? 'File is too large (20 MB max).' : `HTTP ${res.status}`;
    throw new ApiRequestError(res.status, ApiError.safeParse(data).data?.error ?? msg);
  }
  return Attachment.parse(data);
}

export const api = {
  upload: uploadFile,
  me: () => request('GET', '/api/me', Me),
  updateMe: (patch: UpdateMe) => request('PATCH', '/api/me', Me, patch),
  users: () => request('GET', '/api/users', UserList),
  // ADR 0045: AI agents.
  agents: () => request('GET', '/api/agents', AgentList),
  myAgents: () => request('GET', '/api/me/agents', MyAgentList),
  createAgent: (a: CreateAgent) => request('POST', '/api/me/agents', MyAgent, a),
  updateAgent: (id: string, a: UpdateAgent) => request('PATCH', `/api/me/agents/${id}`, MyAgent, a),
  deleteAgent: (id: string) => request('DELETE', `/api/me/agents/${id}`, OkResponse),
  openRouterModels: () => request('GET', '/api/models/openrouter', OpenRouterModelList),
  setMainAgent: (tableId: string, agentId: string) =>
    request('PUT', `/api/tables/${tableId}/main-agent`, OkResponse, { agentId }),
  tables: (includeArchived = false) =>
    request('GET', `/api/tables${includeArchived ? '?includeArchived=true' : ''}`, TableList),
  createTable: (name: string) => request('POST', '/api/tables', Table, { name }),
  updateTable: (id: string, patch: UpdateTable) =>
    request('PATCH', `/api/tables/${id}`, Table, patch),
  messages: (tableId: string, before?: string) =>
    request(
      'GET',
      `/api/tables/${tableId}/messages${before ? `?before=${encodeURIComponent(before)}` : '?sinceCompression=1'}`,
      MessagePage,
    ),
  postMessage: (tableId: string, msg: CreateMessage) =>
    request('POST', `/api/tables/${tableId}/messages`, Message, msg),
  createTableFromRepo: (name: string, cloneUrl: string) =>
    request('POST', '/api/tables', Table, { name, repo: { cloneUrl } }),
  tree: (tableId: string, path: string) =>
    request('GET', `/api/tables/${tableId}/tree?path=${encodeURIComponent(path)}`, TreeResponse),
  file: (tableId: string, path: string) =>
    request('GET', `/api/tables/${tableId}/file?path=${encodeURIComponent(path)}`, FileResponse),
  putFile: (tableId: string, path: string, content: string) =>
    request('PUT', `/api/tables/${tableId}/file`, PutFileResponse, { path, content }),
  fsOp: (tableId: string, op: FsOp) => request('POST', `/api/tables/${tableId}/fs`, OkResponse, op),
  files: (tableId: string) => request('GET', `/api/tables/${tableId}/files`, FilesResponse),
  setupStatus: (tableId: string) => request('GET', `/api/tables/${tableId}/setup`, SetupStatus),
  runSetup: (tableId: string) => request('POST', `/api/tables/${tableId}/setup`, SetupRun),
  /** ADR 0038: stop the services this table's setup started. */
  setupDown: (tableId: string) => request('POST', `/api/tables/${tableId}/setup/down`, SetupRun),
  // ADR 0028: approval cards and per-table deploy hooks.
  decideApproval: (id: string, approve: boolean) =>
    request('POST', `/api/approvals/${id}`, OkResponse, { approve }),
  deployStatus: (tableId: string) => request('GET', `/api/tables/${tableId}/deploy`, DeployStatus),
  setDeploy: (tableId: string, config: DeployConfig) =>
    request('PUT', `/api/tables/${tableId}/deploy`, DeployStatus, config),
  /** ADR 0040: webhook or script. */
  setDeployMode: (tableId: string, config: DeployModeConfig) =>
    request('PUT', `/api/tables/${tableId}/deploy/mode`, DeployStatus, config),
  removeDeploy: (tableId: string) =>
    request('DELETE', `/api/tables/${tableId}/deploy`, DeployStatus),
  runDeploy: (tableId: string) =>
    request('POST', `/api/tables/${tableId}/deploy/run`, GitNetworkResult),

  github: () => request('GET', '/api/github', GitHubStatus),
  githubStart: () => request('POST', '/api/github/device/start', DeviceStart),
  githubPoll: () => request('POST', '/api/github/device/poll', DevicePoll),
  githubDisconnect: () => request('DELETE', '/api/github', OkResponse),

  gitStatus: (tableId: string) => request('GET', `/api/tables/${tableId}/git/status`, GitStatus),
  gitDiff: (tableId: string, path: string, staged: boolean) =>
    request(
      'GET',
      `/api/tables/${tableId}/git/diff?path=${encodeURIComponent(path)}&staged=${staged}`,
      GitDiff,
    ),
  gitStage: (tableId: string, paths: string[]) =>
    request('POST', `/api/tables/${tableId}/git/stage`, OkResponse, { paths }),
  gitUnstage: (tableId: string, paths: string[]) =>
    request('POST', `/api/tables/${tableId}/git/unstage`, OkResponse, { paths }),
  gitDiscard: (tableId: string, path: string) =>
    request('POST', `/api/tables/${tableId}/git/discard`, OkResponse, { path }),
  gitCommit: (tableId: string, message: string) =>
    request('POST', `/api/tables/${tableId}/git/commit`, GitCommitResult, { message }),
  gitBranches: (tableId: string) =>
    request('GET', `/api/tables/${tableId}/git/branches`, GitBranches),
  gitCreateBranch: (tableId: string, name: string) =>
    request('POST', `/api/tables/${tableId}/git/branches`, OkResponse, { name }),
  gitCheckout: (tableId: string, name: string) =>
    request('POST', `/api/tables/${tableId}/git/checkout`, OkResponse, { name }),
  gitLog: (tableId: string) => request('GET', `/api/tables/${tableId}/git/log?limit=50`, GitLog),
  gitCommitFiles: (tableId: string, sha: string) =>
    request('GET', `/api/tables/${tableId}/git/commits/${sha}`, GitCommitFiles),
  gitCommitDiff: (tableId: string, sha: string, path: string, from?: string) =>
    request(
      'GET',
      `/api/tables/${tableId}/git/commits/${sha}/diff?path=${encodeURIComponent(path)}${from ? `&from=${encodeURIComponent(from)}` : ''}`,
      GitDiff,
    ),
  snapshotFiles: (tableId: string, sid: string, from?: string) =>
    request(
      'GET',
      `/api/tables/${tableId}/snapshots/${sid}/diff${from ? `?from=${from}` : ''}`,
      SnapshotDiffFiles,
    ),
  snapshotFileDiff: (tableId: string, sid: string, path: string, from?: string) =>
    request(
      'GET',
      `/api/tables/${tableId}/snapshots/${sid}/diff?path=${encodeURIComponent(path)}${from ? `&from=${from}` : ''}`,
      GitDiff,
    ),
  restoreFile: (tableId: string, sid: string, path: string, from?: string) =>
    request('POST', `/api/tables/${tableId}/snapshots/${sid}/restore`, RestoreResult, {
      path,
      ...(from ? { from } : {}),
    }),
  setupChecklist: () => request('GET', '/api/setup/status', SetupChecklist),
  invite: () => request('GET', '/api/invite', Invite),
  setInviteLink: (url: string) => request('PUT', '/api/invite/tailnet-link', OkResponse, { url }),
  sessions: (tableId: string) => request('GET', `/api/tables/${tableId}/sessions`, SessionList),
  /** ADR 0037: a session with no earlier context. `priv`: from the whisper panel. */
  newSession: (tableId: string, priv = false) =>
    request('POST', `/api/tables/${tableId}/sessions/new`, OkResponse, { private: priv }),
  /** ADR 0037: summarise the session and continue in a new one from that summary. */
  compressSession: (tableId: string, priv = false) =>
    request('POST', `/api/tables/${tableId}/sessions/compress`, OkResponse, { private: priv }),
  /** ADR 0047: what your own AIs cost at this table over the last `days`. */
  usage: (tableId: string, days = 7) =>
    request('GET', `/api/tables/${tableId}/usage?days=${days}`, TableUsage),
  resumeSession: (tableId: string, sid: string) =>
    request('POST', `/api/tables/${tableId}/sessions/${sid}/resume`, OkResponse),
  ports: (tableId: string) => request('GET', `/api/tables/${tableId}/ports`, TablePorts),
  // ADR 0034: whispers.
  whispers: (tableId: string) => request('GET', `/api/tables/${tableId}/whispers`, MessagePage),
  whisper: (tableId: string, body: string) =>
    request('POST', `/api/tables/${tableId}/whispers`, Message, { body }),
  shareWhisper: (tableId: string, text: string) =>
    request('POST', `/api/tables/${tableId}/whispers/share`, Message, { text }),
  // ADR 0042: add or remove your own emoji reaction.
  react: (messageId: string, emoji: string, on: boolean) =>
    request('POST', `/api/messages/${messageId}/reactions`, Message, { emoji, on }),
  // ADR 0033: AI conversations.
  collab: (tableId: string) => request('GET', `/api/tables/${tableId}/collab`, TableCollab),
  updateCollab: (tableId: string, patch: UpdateTableCollab) =>
    request('PATCH', `/api/tables/${tableId}/collab`, TableCollab, patch),
  /** Opt one of your agents in or out (ADR 0045; default your first). */
  collabOptIn: (tableId: string, on: boolean, agentId?: string) =>
    request('PUT', `/api/tables/${tableId}/collab/me`, TableCollab, {
      on,
      ...(agentId ? { agentId } : {}),
    }),
  stopCollab: (tableId: string) =>
    request('POST', `/api/tables/${tableId}/collab/stop`, OkResponse),
  /** ADR 0044: the web build the server serves, to spot a deploy. */
  buildInfo: () => request('GET', '/api/build', BuildInfo),
  /** ADR 0033: "Let them build" on a conclusion from planning mode. */
  collabBuild: (tableId: string, messageId: string) =>
    request('POST', `/api/tables/${tableId}/collab/build`, OkResponse, { messageId }),
  serviceLogs: (tableId: string, port: number) =>
    request('GET', `/api/tables/${tableId}/services/${port}/logs`, ServiceLogs),
  serverSettings: () => request('GET', '/api/settings/server', ServerSettings),
  updateServerSettings: (p: Partial<ServerSettings>) =>
    request('PATCH', '/api/settings/server', ServerSettings, p),
  cancelRun: (runId: string) => request('POST', `/api/runs/${runId}/cancel`, OkResponse),
  gitNetwork: (tableId: string, op: 'fetch' | 'pull' | 'push') =>
    request('POST', `/api/tables/${tableId}/git/${op}`, GitNetworkResult),
};
