import { defineChannel, POST } from 'eve/channels';
import { eveChannel } from 'eve/channels/eve';
import { mcpChannel } from 'eve/channels/mcp';
import { callerAuth } from './auth';
import {
  DELIVERY_ID_HEADER,
  klankHandle,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifyWebhook,
  WebhookEnvelope,
} from './klank-webhook';
import { secret, type KlankAgentSpec } from './spec';
import { workAddress, workAuth, workMessage, type KlankWork } from './work';

export function klankHttp(spec: KlankAgentSpec) {
  return eveChannel({ auth: callerAuth(spec) });
}

export function klankMcp(spec: KlankAgentSpec) {
  return mcpChannel({ auth: callerAuth(spec) });
}

/** Klank's envelopes are a few hundred bytes. Anything far larger isn't one. */
const MAX_BODY_BYTES = 256 * 1024;

const status = (code: number, error?: string) => Response.json(error ? { error } : { ok: true }, { status: code });

/**
 * `POST /eve/<name>/v1/klank`, Klank's signed webhook. Each verified delivery reaches the session at
 * `workAddress`, with `workAuth` carrying the community and task. A schedule hands it work the same way:
 * `to(klank, work).send(workMessage(work), { auth: null, idempotencyKey })`, and `receive` sets the auth.
 */
export function klankWebhook(spec: KlankAgentSpec) {
  return defineChannel<undefined, void, KlankWork>({
    turnPolicy: 'queue',
    routes: [
      POST('/eve/v1/klank', async (request, { from, waitUntil }) => {
        if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return status(413, 'too large');
        const body = await request.text();
        if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return status(413, 'too large');

        const deliveryId = request.headers.get(DELIVERY_ID_HEADER);
        const verified = verifyWebhook({
          secret: secret(spec, 'KLANK_WEBHOOK_SECRET'),
          timestamp: request.headers.get(TIMESTAMP_HEADER),
          deliveryId,
          signature: request.headers.get(SIGNATURE_HEADER),
          body,
          now: Date.now(),
        });
        if (!verified.ok) return status(401, `signature ${verified.reason}`);

        let envelope: WebhookEnvelope;
        try {
          envelope = WebhookEnvelope.parse(JSON.parse(body));
        } catch {
          return status(400, 'not a Klank envelope');
        }
        // The header id is the one the signature covers, so the body must name the same delivery.
        if (envelope.delivery_id !== deliveryId) return status(400, 'delivery id mismatch');

        let handle: string;
        try {
          handle = await klankHandle(spec);
        } catch (error) {
          console.error('klank webhook: could not read this agent’s handle', error);
          return status(503, 'handle unavailable');
        }
        if (envelope.agent.handle !== handle) return status(403, 'wrong agent');

        if (envelope.event_type === 'webhook.test') return status(200);

        const work: KlankWork = {
          communityId: envelope.community?.id ?? null,
          taskId: envelope.task?.id ?? null,
          event: envelope.event_type,
        };
        waitUntil(
          from(workAddress(spec, work))
            .send(workMessage(work), { auth: workAuth(spec, work), turnPolicy: 'queue', idempotencyKey: `klank:${deliveryId}` })
            .catch((error) => console.error('klank webhook: send failed', { deliveryId, error })),
        );
        return status(202);
      }),
    ],
    // Cross-channel hand-off: the target is a `KlankWork`, and the channel, not the sender, sets the auth.
    async receive({ message, target, ...send }, { from }) {
      return await from(workAddress(spec, target)).send(message, {
        ...send,
        auth: workAuth(spec, target),
        turnPolicy: send.turnPolicy ?? 'queue',
      });
    },
  });
}
