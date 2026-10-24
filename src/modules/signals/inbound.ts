import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { isHttpUrl, truncate } from '@shared/text';

/**
 * Inbound events from the HTTPS feed and the local webhook — pure parsing and request handling.
 * Expected feed shape: { events: [{ id, type, title, body?, url?, ts }] }, de-duplicated by id.
 */
export interface InboundEvent {
  externalId: string | null;
  type: string;
  title: string;
  body: string;
  url: string | null;
  ts: string;
}

export const MAX_EVENTS_PER_BATCH = 200;

/** Seconds or milliseconds since epoch, or any Date-parsable string; falls back to `fallback`. */
export function normalizeTs(value: unknown, fallback: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value.trim());
    return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
  }
  return fallback;
}

const RawEventSchema = z.object({
  id: z.union([z.string().trim().min(1).max(200), z.number().int()]).optional(),
  type: z.string().trim().min(1).max(60).optional(),
  title: z.string().trim().min(1).max(500),
  body: z.string().max(10_000).optional(),
  url: z.string().max(2000).optional(),
  ts: z.union([z.string(), z.number()]).optional(),
});

export function toInboundEvent(raw: unknown, receivedAt: string, requireId: boolean): InboundEvent | null {
  const parsed = RawEventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const e = parsed.data;
  if (requireId && e.id === undefined) return null;
  return {
    externalId: e.id === undefined ? null : String(e.id),
    type: e.type ?? 'event',
    title: truncate(e.title, 300),
    body: truncate(e.body ?? '', 4000),
    url: e.url && isHttpUrl(e.url) ? e.url : null,
    ts: normalizeTs(e.ts, receivedAt),
  };
}

export interface ParsedBatch {
  events: InboundEvent[];
  rejected: number;
  error: string | null;
}

/** Validates a feed payload; invalid events are skipped individually (counted in `rejected`). */
export function parseFeedPayload(payload: unknown, receivedAt: string, options: { requireId: boolean } = { requireId: true }): ParsedBatch {
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { events?: unknown }).events)) {
    return { events: [], rejected: 0, error: 'expected { "events": [...] }' };
  }
  const raw = (payload as { events: unknown[] }).events.slice(0, MAX_EVENTS_PER_BATCH);
  const events: InboundEvent[] = [];
  let rejected = 0;
  const seen = new Set<string>();
  for (const item of raw) {
    const event = toInboundEvent(item, receivedAt, options.requireId);
    if (!event) {
      rejected += 1;
      continue;
    }
    if (event.externalId !== null) {
      if (seen.has(event.externalId)) continue;
      seen.add(event.externalId);
    }
    events.push(event);
  }
  return { events, rejected, error: null };
}

/* ------------------------------- local webhook ------------------------------- */

export const WEBHOOK_SECRET_HEADER = 'x-s3x-secret';
export const WEBHOOK_MAX_BYTES = 64 * 1024;
export const WEBHOOK_PATHS = new Set(['/signal', '/signals']);

export interface WebhookRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface WebhookResult {
  status: number;
  body: Record<string, unknown>;
  events: InboundEvent[];
}

const header = (headers: WebhookRequest['headers'], name: string): string => {
  const value = headers[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
};

/** Constant-time comparison of two secrets of any length. */
export function secretsMatch(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b) && given.length === expected.length;
}

/**
 * Handles one request to the 127.0.0.1 listener. Browsers are refused (any Origin header), the
 * shared secret must match, only JSON is accepted. Body: one event or { events: [...] }.
 */
export function handleWebhook(req: WebhookRequest, secret: string | null, receivedAt: string): WebhookResult {
  const fail = (status: number, error: string): WebhookResult => ({ status, body: { error }, events: [] });
  const path = req.path.split('?')[0] ?? '';
  if (!WEBHOOK_PATHS.has(path)) return fail(404, 'not found');
  if (req.method !== 'POST') return fail(405, 'method not allowed');
  if (header(req.headers, 'origin')) return fail(403, 'browser requests are not accepted');
  if (!secret) return fail(503, 'webhook secret is not configured');
  if (!secretsMatch(header(req.headers, WEBHOOK_SECRET_HEADER), secret)) return fail(401, 'invalid secret');
  if (!header(req.headers, 'content-type').toLowerCase().includes('application/json')) return fail(415, 'content-type must be application/json');
  if (Buffer.byteLength(req.body, 'utf8') > WEBHOOK_MAX_BYTES) return fail(413, 'payload too large');
  let json: unknown;
  try {
    json = JSON.parse(req.body);
  } catch {
    return fail(400, 'invalid JSON');
  }
  const batch =
    json && typeof json === 'object' && Array.isArray((json as { events?: unknown }).events)
      ? parseFeedPayload(json, receivedAt, { requireId: false })
      : (() => {
          const single = toInboundEvent(json, receivedAt, false);
          return { events: single ? [single] : [], rejected: single ? 0 : 1, error: null };
        })();
  if (batch.events.length === 0) return fail(400, 'no valid events');
  return { status: 202, body: { accepted: batch.events.length, rejected: batch.rejected }, events: batch.events };
}
