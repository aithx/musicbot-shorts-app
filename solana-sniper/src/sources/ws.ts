import WebSocket from 'ws';
import { log } from '../logger.js';

export interface ReconnectingWsOptions {
  url: string;
  name: string;
  onOpen?: (ws: WebSocket) => void;
  onMessage: (data: unknown) => void;
  /** Backoff ceiling in ms. */
  maxBackoffMs?: number;
}

/**
 * Websocket that reconnects with exponential backoff and replays whatever the
 * caller does in onOpen (subscriptions) on every reconnect. Launch feeds drop
 * often enough that an unmanaged socket silently stops producing signals.
 */
export class ReconnectingWs {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private closed = false;
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(private readonly opts: ReconnectingWsOptions) {}

  start(): void {
    this.closed = false;
    this.connect();
  }

  send(payload: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  close(): void {
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.ws?.close();
    this.ws = null;
  }

  private connect(): void {
    if (this.closed) return;
    const { url, name } = this.opts;
    log.debug(`[${name}] connecting`, { url });

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.on('open', () => {
      this.attempt = 0;
      log.info(`[${name}] connected`);
      this.opts.onOpen?.(ws);
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, 30_000);
    });

    ws.on('message', (raw) => {
      try {
        this.opts.onMessage(JSON.parse(raw.toString()));
      } catch {
        log.debug(`[${name}] non-JSON message ignored`);
      }
    });

    ws.on('error', (err: Error) => {
      log.warn(`[${name}] socket error`, { error: err.message });
    });

    ws.on('close', () => {
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      if (this.closed) return;
      const delay = Math.min(this.opts.maxBackoffMs ?? 30_000, 1000 * 2 ** this.attempt);
      this.attempt += 1;
      log.warn(`[${name}] disconnected, reconnecting in ${delay}ms`);
      setTimeout(() => this.connect(), delay);
    });
  }
}
