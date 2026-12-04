import { HelperToServer, ServerToHelper, type HelperToServer as Out } from '@junto/shared';
import WebSocket from 'ws';

const HEARTBEAT_MS = 15_000;
const QUEUE_CAP_BYTES = 5 * 1024 * 1024;

type Hello = Extract<Out, { type: 'helper.hello' }>['payload'];

/**
 * The helper's connection to the room server. Reconnects with backoff (1 s → 30 s), says hello
 * after every (re)connect, heartbeats every 15 s, and queues outgoing events while disconnected
 * (capped at ~5 MB, dropping the oldest text deltas first) so a run survives a dropped link.
 */
export class HelperSocket {
  private ws: WebSocket | undefined;
  private queue: string[] = [];
  private queueBytes = 0;
  private attempt = 0;
  private stopped = false;
  private heartbeat: NodeJS.Timeout | undefined;
  private reconnect: NodeJS.Timeout | undefined;

  constructor(
    private readonly url: string,
    private readonly opts: {
      headers?: Record<string, string>;
      hello: () => Hello;
      onEvent: (e: ServerToHelper) => void;
      onStatus?: (s: 'open' | 'closed', detail?: string) => void;
    },
  ) {}

  start(): void {
    this.connect();
  }

  private connect(): void {
    const ws = new WebSocket(this.url, { headers: this.opts.headers });
    this.ws = ws;
    ws.on('open', () => {
      this.attempt = 0;
      this.raw({ type: 'helper.hello', payload: this.opts.hello(), ts: Date.now() });
      // Flush what the run produced while we were away.
      const pending = this.queue;
      this.queue = [];
      this.queueBytes = 0;
      for (const f of pending) ws.send(f);
      this.heartbeat = setInterval(
        () => this.raw({ type: 'helper.heartbeat', payload: {}, ts: Date.now() }),
        HEARTBEAT_MS,
      );
      this.opts.onStatus?.('open');
    });
    ws.on('message', (data) => {
      try {
        const parsed = ServerToHelper.safeParse(JSON.parse((data as Buffer).toString('utf8')));
        if (parsed.success) this.opts.onEvent(parsed.data);
      } catch {
        // ignore malformed frames
      }
    });
    ws.on('close', (code, reason) => {
      clearInterval(this.heartbeat);
      this.opts.onStatus?.('closed', `${code} ${reason.toString()}`);
      if (code === 4001) {
        // Replaced by a newer helper for the same user: don't fight it.
        this.stopped = true;
        return;
      }
      if (this.stopped) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.attempt++);
      this.reconnect = setTimeout(() => this.connect(), delay);
    });
    ws.on('error', () => {
      // 'close' follows and schedules the reconnect.
    });
  }

  /** Send a fresh helper.hello (after re-checking Claude/SSH). */
  hello(): void {
    this.raw({ type: 'helper.hello', payload: this.opts.hello(), ts: Date.now() });
  }

  private raw(e: Out): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(e));
  }

  /** Send now, or queue until reconnected. */
  send(e: Out): void {
    const frame = JSON.stringify(HelperToServer.parse(e));
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(frame);
      return;
    }
    this.queue.push(frame);
    this.queueBytes += frame.length;
    while (this.queueBytes > QUEUE_CAP_BYTES) {
      const i = this.queue.findIndex((f) => f.includes('"type":"ai.run.delta"'));
      const [dropped] = this.queue.splice(i >= 0 ? i : 0, 1);
      this.queueBytes -= dropped?.length ?? 0;
    }
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.reconnect);
    this.ws?.close();
  }
}
