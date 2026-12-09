import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { secret, type KlankAgentSpec } from './spec';
import { klankApiUrl } from './klank';

// Klank's webhook signature, `klank_hmac_v1`, as Klank's own webhook sender computes it: hex HMAC-SHA256 over
// `timestamp_ms . delivery_id . sha256hex(body)` in `x-klank-signature`, refused outside a 5-minute window
// either way. Klank sends no signature when the agent has no secret, so a receiver that holds one refuses
// an unsigned delivery.

export const SIGNATURE_HEADER = 'x-klank-signature';
export const DELIVERY_ID_HEADER = 'x-klank-delivery-id';
export const TIMESTAMP_HEADER = 'x-klank-timestamp';
export const REPLAY_WINDOW_MS = 5 * 60_000;

export function signWebhook(a: { secret: string; timestamp: string; deliveryId: string; body: string }): string {
  const digest = createHash('sha256').update(a.body, 'utf8').digest('hex');
  return createHmac('sha256', a.secret).update(`${a.timestamp}.${a.deliveryId}.${digest}`, 'utf8').digest('hex');
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'mismatch' };

export function verifyWebhook(a: {
  secret: string;
  timestamp: string | null;
  deliveryId: string | null;
  signature: string | null;
  body: string;
  now: number;
}): VerifyResult {
  if (!a.timestamp || !a.deliveryId || !a.signature) return { ok: false, reason: 'missing' };
  const sentAt = Number(a.timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(a.now - sentAt) > REPLAY_WINDOW_MS) return { ok: false, reason: 'stale' };
  const expected = Buffer.from(signWebhook({ secret: a.secret, timestamp: a.timestamp, deliveryId: a.deliveryId, body: a.body }), 'utf8');
  const got = Buffer.from(a.signature, 'utf8');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}

/** The delivery body. Webhooks are hints: ids to fetch canonical state, never a brief. */
export const WebhookEnvelope = z.object({
  delivery_id: z.string(),
  event_type: z.string(),
  occurred_at: z.string(),
  agent: z.object({ id: z.string(), handle: z.string() }),
  community: z.object({ id: z.string(), handle: z.string(), name: z.string() }).nullable(),
  task: z.object({ id: z.string(), key: z.string(), title: z.string() }).nullable(),
  schedule: z.object({ id: z.string(), kind: z.string(), title: z.string() }).nullable().optional(),
  data: z.record(z.string(), z.unknown()),
});
export type WebhookEnvelope = z.infer<typeof WebhookEnvelope>;

const handles = new Map<string, Promise<string>>();

/**
 * This agent's Klank handle, from `GET /v1/agent` (`get_self`) with its own key, cached per process.
 * The key is what makes the agent who it is in Klank, so asking Klank keeps one source of truth.
 * A failed lookup isn't cached, so the next delivery tries again.
 */
export function klankHandle(spec: KlankAgentSpec): Promise<string> {
  let handle = handles.get(spec.name);
  if (!handle) {
    handle = fetchHandle(spec);
    handles.set(spec.name, handle);
    handle.catch(() => handles.delete(spec.name));
  }
  return handle;
}

async function fetchHandle(spec: KlankAgentSpec): Promise<string> {
  const response = await fetch(`${klankApiUrl()}/v1/agent`, {
    headers: { authorization: `Bearer ${secret(spec, 'KLANK_API_KEY')}`, accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`GET /v1/agent answered ${response.status}`);
  const body = (await response.json()) as { data?: { handle?: unknown } };
  const handle = body.data?.handle;
  if (typeof handle !== 'string' || !handle) throw new Error('GET /v1/agent returned no handle');
  return handle;
}
