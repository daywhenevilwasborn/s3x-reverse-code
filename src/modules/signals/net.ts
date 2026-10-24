import { createServer, type Server } from 'node:http';
import { isHttpsUrl } from '@shared/text';
import type { HttpFetch } from '@main/core/context';
import type { Logger } from '@main/core/logger';
import { handleWebhook, WEBHOOK_MAX_BYTES, type InboundEvent } from './inbound';

export const FEED_MAX_BYTES = 1024 * 1024;

export type FetchResult = { ok: true; payload: unknown } | { ok: false; error: string };

/** GETs the feed (https only, size- and time-limited). */
export async function fetchFeed(http: HttpFetch, url: string, token: string | null, timeoutMs = 15_000): Promise<FetchResult> {
  if (!isHttpsUrl(url)) return { ok: false, error: 'feed URL must be https' };
  try {
    const response = await http(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > FEED_MAX_BYTES) return { ok: false, error: 'response too large' };
    const text = await response.text();
    if (text.length > FEED_MAX_BYTES) return { ok: false, error: 'response too large' };
    return { ok: true, payload: JSON.parse(text) as unknown };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message.slice(0, 200) };
  }
}

export interface ListenerStatus {
  listening: boolean;
  port: number | null;
  error: string | null;
}

/** HTTP listener bound to 127.0.0.1 only, for local tools (scripts, n8n on this PC, etc.). */
export class WebhookListener {
  private server: Server | null = null;
  private state: ListenerStatus = { listening: false, port: null, error: null };

  constructor(
    private readonly onEvents: (events: InboundEvent[]) => void,
    private readonly getSecret: () => string | null,
    private readonly log: Logger,
  ) {}

  status(): ListenerStatus {
    return { ...this.state };
  }

  async start(port: number): Promise<ListenerStatus> {
    await this.stop();
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let aborted = false;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > WEBHOOK_MAX_BYTES && !aborted) {
          aborted = true;
          res.writeHead(413, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'payload too large' }));
          req.destroy();
          return;
        }
        if (!aborted) chunks.push(chunk);
      });
      req.on('end', () => {
        if (aborted) return;
        const result = handleWebhook(
          { method: req.method ?? '', path: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') },
          this.getSecret(),
          new Date().toISOString(),
        );
        res.writeHead(result.status, { 'content-type': 'application/json' }).end(JSON.stringify(result.body));
        if (result.events.length > 0) {
          try {
            this.onEvents(result.events);
          } catch (error) {
            this.log.error('webhook events could not be stored', error);
          }
        }
      });
    });
    server.requestTimeout = 10_000;
    server.headersTimeout = 5_000;
    server.maxHeadersCount = 50;
    this.server = server;
    await new Promise<void>((resolve) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        this.state = { listening: false, port, error: error.code ?? error.message };
        this.log.warn(`webhook listener failed on 127.0.0.1:${port}`, error);
        resolve();
      });
      server.listen(port, '127.0.0.1', () => {
        const address = server.address();
        this.state = { listening: true, port: typeof address === 'object' && address ? address.port : port, error: null };
        this.log.info(`webhook listener on 127.0.0.1:${this.state.port}`);
        resolve();
      });
    });
    return this.status();
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.state = { listening: false, port: null, error: null };
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
