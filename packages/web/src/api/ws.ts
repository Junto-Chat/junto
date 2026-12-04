import { ServerToWeb, type WebToServer } from '@junto/shared';

export type SocketStatus = 'connecting' | 'open' | 'closed';

type Handlers = {
  onEvent: (event: ServerToWeb) => void;
  onStatus: (status: SocketStatus) => void;
  /** Called after a REconnect. We refetch rather than replay (see server Hub). */
  onReconnect: () => void;
};

/** One socket for the whole app, reconnecting with backoff from 1 s up to 30 s. */
export function startSocket(h: Handlers) {
  let ws: WebSocket | undefined;
  let attempt = 0;
  let opened = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    h.onStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?client=web`);
    ws.onopen = () => {
      attempt = 0;
      h.onStatus('open');
      if (opened) h.onReconnect();
      opened = true;
    };
    ws.onmessage = (msg) => {
      if (typeof msg.data !== 'string') return;
      try {
        const parsed = ServerToWeb.safeParse(JSON.parse(msg.data));
        if (parsed.success) h.onEvent(parsed.data);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = () => {
      h.onStatus('closed');
      if (stopped) return;
      const delay = Math.min(30_000, 1000 * 2 ** attempt);
      attempt += 1;
      timer = setTimeout(connect, delay);
    };
  };
  connect();

  return {
    send(event: WebToServer) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
