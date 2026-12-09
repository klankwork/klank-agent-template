import type { RouteHandlerArgs } from 'eve/channels';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { klankWebhook } from '../lib/channels';
import { signWebhook, verifyWebhook } from '../lib/klank-webhook';
import { defineKlankAgent } from '../lib/spec';

const coder = defineKlankAgent({ name: 'coder' });
const SECRET = 'test-webhook-secret';
const community = '1fad9fab-71d8-4b76-b579-7a2a92c57497';
const task = '9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10';

const envelope = (over: Record<string, unknown> = {}) => ({
  delivery_id: 'dlv-1',
  event_type: 'work_request.dispatched',
  occurred_at: '2026-12-06T12:00:00.000Z',
  agent: { id: 'a9e7c1d2-0000-4000-8000-000000000001', handle: 'example-agent' },
  community: { id: community, handle: 'acme', name: 'Acme' },
  task: { id: task, key: 'ACME-1', title: 'Fix the leap year' },
  data: { work_request_id: 'wr-1' },
  ...over,
});

/** A request signed the way Klank signs one. */
function delivery(body: Record<string, unknown>, opts: { secret?: string; at?: number } = {}): Request {
  const raw = JSON.stringify(body);
  const timestamp = String(opts.at ?? Date.now());
  const deliveryId = String(body.delivery_id);
  return new Request('https://agents.example.com/eve/coder/v1/klank', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-klank-event': String(body.event_type),
      'x-klank-delivery-id': deliveryId,
      'x-klank-timestamp': timestamp,
      'x-klank-signature': signWebhook({ secret: opts.secret ?? SECRET, timestamp, deliveryId, body: raw }),
    },
    body: raw,
  });
}

type Sent = { address: string; message: unknown; options: Record<string, unknown> };

function harness() {
  const sent: Sent[] = [];
  const pending: Promise<unknown>[] = [];
  const from = (address: string) => ({
    send: async (message: unknown, options: Record<string, unknown>) => {
      sent.push({ address, message, options });
      return { sessionId: 'session-1' };
    },
  });
  const args = { from, waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as RouteHandlerArgs;
  return { sent, pending, args };
}

const channel = klankWebhook(coder);
const route = channel.routes[0]!;
if (route.transport === 'websocket') throw new Error('expected an HTTP route');
const handler = route.handler;

async function post(request: Request) {
  const h = harness();
  const response = await handler(request, h.args);
  await Promise.all(h.pending);
  return { status: response.status, sent: h.sent };
}

const selfLookup = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
  Response.json({ data: { id: 'a9e7c1d2-0000-4000-8000-000000000001', handle: 'example-agent' }, meta: {} }),
);

beforeAll(() => {
  vi.stubEnv('KLANK_WEBHOOK_SECRET_CODER', SECRET);
  vi.stubEnv('KLANK_API_KEY_CODER', 'test-agent-key');
  vi.stubEnv('KLANK_API_URL', 'https://klank.test/');
  vi.stubGlobal('fetch', selfLookup);
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(() => selfLookup.mockClear());

describe('the route', () => {
  it('is served at /eve/<name>/v1/klank', () => {
    expect(route.method).toBe('POST');
    expect(route.path).toBe('/eve/v1/klank');
  });
});

describe('a signed delivery', () => {
  it('reaches the task session as Klank work and answers 202', async () => {
    const { status, sent } = await post(delivery(envelope()));
    expect(status).toBe(202);
    expect(selfLookup.mock.calls).toEqual([
      ['https://klank.test/v1/agent', { headers: { authorization: 'Bearer test-agent-key', accept: 'application/json' } }],
    ]);
    expect(sent).toEqual([
      {
        address: 'task:9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10',
        message:
          'Klank event: work_request.dispatched for community 1fad9fab-71d8-4b76-b579-7a2a92c57497, task 9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10. Read your Klank inbox and act on what is there with your Klank tools. Ack each item after you act on it.',
        options: {
          auth: {
            authenticator: 'klank-work',
            principalId: 'klank:coder',
            principalType: 'service',
            attributes: { community: '1fad9fab-71d8-4b76-b579-7a2a92c57497', task: '9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10' },
          },
          turnPolicy: 'queue',
          idempotencyKey: 'klank:dlv-1',
        },
      },
    ]);
  });

  it('sends a community event to the community session and an agent event to the agent session', async () => {
    const chat = await post(delivery(envelope({ delivery_id: 'dlv-2', event_type: 'chat.mention', task: null })));
    expect(chat.sent.map((s) => [s.address, s.options.auth])).toEqual([
      [
        'community:1fad9fab-71d8-4b76-b579-7a2a92c57497',
        { authenticator: 'klank-work', principalId: 'klank:coder', principalType: 'service', attributes: { community: '1fad9fab-71d8-4b76-b579-7a2a92c57497' } },
      ],
    ]);
    const notice = await post(delivery(envelope({ delivery_id: 'dlv-3', event_type: 'agent.notice', community: null, task: null })));
    expect(notice.sent.map((s) => [s.address, s.options.auth])).toEqual([
      ['agent:coder', { authenticator: 'klank-work', principalId: 'klank:coder', principalType: 'service', attributes: {} }],
    ]);
  });

  it('looks its handle up once per process', async () => {
    expect((await post(delivery(envelope({ delivery_id: 'dlv-4' })))).status).toBe(202);
    // The first test looked the handle up, so this delivery used the cached one.
    expect(selfLookup).not.toHaveBeenCalled();
  });
});

describe('refusals', () => {
  it('answers 401 to a wrong secret, a tampered body, and a missing signature', async () => {
    expect(await post(delivery(envelope(), { secret: 'not-the-secret' }))).toEqual({ status: 401, sent: [] });

    const signed = delivery(envelope());
    const tampered = new Request(signed.url, {
      method: 'POST',
      headers: signed.headers,
      body: JSON.stringify(envelope({ task: { id: 'other-task', key: 'ACME-2', title: 'x' } })),
    });
    expect(await post(tampered)).toEqual({ status: 401, sent: [] });

    const unsigned = new Request(signed.url, { method: 'POST', body: JSON.stringify(envelope()) });
    expect(await post(unsigned)).toEqual({ status: 401, sent: [] });
  });

  it('answers 401 to a delivery signed more than five minutes ago', async () => {
    expect(await post(delivery(envelope(), { at: Date.now() - 5 * 60_000 - 1_000 }))).toEqual({ status: 401, sent: [] });
  });

  it('answers 403 when the delivery is for another agent', async () => {
    const other = envelope({ agent: { id: '00000000-0000-4000-8000-000000000000', handle: 'someone-else' } });
    expect(await post(delivery(other))).toEqual({ status: 403, sent: [] });
  });

  it('answers 400 when the body names another delivery than the signed header', async () => {
    const body = envelope({ delivery_id: 'dlv-body' });
    const raw = JSON.stringify(body);
    const timestamp = String(Date.now());
    const request = new Request('https://agents.example.com/eve/coder/v1/klank', {
      method: 'POST',
      headers: {
        'x-klank-delivery-id': 'dlv-header',
        'x-klank-timestamp': timestamp,
        'x-klank-signature': signWebhook({ secret: SECRET, timestamp, deliveryId: 'dlv-header', body: raw }),
      },
      body: raw,
    });
    expect(await post(request)).toEqual({ status: 400, sent: [] });
  });
});

describe('webhook.test', () => {
  it('answers 200 and starts nothing', async () => {
    const ping = envelope({ delivery_id: 'dlv-ping', event_type: 'webhook.test', community: null, task: null, data: {} });
    expect(await post(delivery(ping))).toEqual({ status: 200, sent: [] });
  });
});

describe('cross-channel hand-off', () => {
  it('takes a KlankWork target to the same address, with the channel setting the auth', async () => {
    const sent: Sent[] = [];
    const from = (address: string) => ({
      send: async (message: unknown, options: Record<string, unknown>) => {
        sent.push({ address, message, options });
        return {};
      },
    });
    await channel.receive!(
      {
        message: 'from the inbox schedule',
        target: { communityId: community, taskId: task, event: 'work_request.dispatched' },
        auth: null,
        idempotencyKey: 'klank-inbox:item-1',
      },
      { from, resolveSession: async () => null } as never,
    );
    expect(sent).toEqual([
      {
        address: 'task:9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10',
        message: 'from the inbox schedule',
        options: {
          auth: {
            authenticator: 'klank-work',
            principalId: 'klank:coder',
            principalType: 'service',
            attributes: { community: '1fad9fab-71d8-4b76-b579-7a2a92c57497', task: '9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10' },
          },
          idempotencyKey: 'klank-inbox:item-1',
          turnPolicy: 'queue',
        },
      },
    ]);
  });
});

describe('klank_hmac_v1', () => {
  // Computed outside code: printf '1700000000000.d-1.<sha256 of {}>' | openssl dgst -sha256 -hmac s3cret
  it('matches the known vector', () => {
    const signed = { secret: 's3cret', timestamp: '1700000000000', deliveryId: 'd-1', body: '{}' };
    const signature = signWebhook(signed);
    expect(signature).toBe('543b81915516a01fe3c09ac4f9a5302efb9a18cf032374e52654f26ac8b9d67e');
    expect(verifyWebhook({ ...signed, signature, now: 1700000000000 + 300_000 })).toEqual({ ok: true });
    expect(verifyWebhook({ ...signed, signature, now: 1700000000000 + 300_001 })).toEqual({ ok: false, reason: 'stale' });
  });
});
