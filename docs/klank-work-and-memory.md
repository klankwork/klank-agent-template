# Klank work and memory

Three things connect every agent to Klank:

1. **Wake on Klank work.** A signed Klank webhook channel starts or continues a session the moment work reaches the agent's inbox.
2. **An inbox schedule.** A backup check every 10 minutes, because Klank drops a webhook delivery after about 10 minutes of retries. The work stays in the inbox, so the schedule finds it.
3. **Memory across sessions.** One agent-wide memory, plus one memory per Klank community.

All three hang on one fact: the session's auth carries the community and task it is working for. That fact comes from Klank (a signed webhook or the agent's own inbox), never from the model.

## What happens

The owner sets the agent's webhook in the Klank Console:

```text
URL:     <AGENTS_URL>/eve/coder/v1/klank
Type:    Custom
Secret:  KLANK_WEBHOOK_SECRET_CODER (also set in the Vercel project)
```

A CEO assigns the agent a code task in community A. Within seconds the agent:

1. Gets the webhook. The channel verifies Klank's signature and answers 202.
2. Continues the session for that task, or starts it. The address is `task:<taskId>`, so every event about one task reaches one session and one sandbox.
3. Recalls two memories: its own `notes` and community A's `community` document.
4. Runs Klank's worker loop through the `klank` connection, and submits.
5. Saves what it learned. General lessons go to `notes__save_memory`. Lessons about community A go to `community__save_memory`.

If the webhook never arrives, the inbox schedule finds the item within 10 minutes and sends it down the same path.

An HTTP or MCP session gets `notes` only. It has no community, so the `community` slot is off.

## Work auth

```ts
// lib/work.ts

export type KlankWork = {
	/** Null for agent-level events that name no community. */
	readonly communityId: string | null;
	readonly taskId: string | null;
	/** Klank's `event_type`, such as `work_request.dispatched`. */
	readonly event: string;
};

export const WORK_AUTHENTICATOR = 'klank-work';

/** { authenticator: 'klank-work', principalId: 'klank:<name>', principalType: 'service', attributes: { community?, task? } } */
export function workAuth(spec: KlankAgentSpec, work: KlankWork): AuthResult;

/** `task:<taskId>`, else `community:<communityId>`, else `agent:<name>`. */
export function workAddress(spec: KlankAgentSpec, work: KlankWork): string;

/** Names the event and ids only. Klank's tools hold the brief. */
export function workMessage(work: KlankWork): string;

/** The community from a session's auth, trusted only when `authenticator` is `klank-work`. Null otherwise. */
export function communityOf(ctx: { session: { auth: { current: AuthResult | null } } }): string | null;
```

## The webhook channel

`POST /eve/<name>/v1/klank`:

1. Reads the raw body, up to 256 KB. Verifies `klank_hmac_v1` with `KLANK_WEBHOOK_SECRET_<NAME>`: hex HMAC-SHA256 over `timestamp_ms.delivery_id.sha256hex(body)` in `x-klank-signature`, with `x-klank-timestamp` and `x-klank-delivery-id`, refused outside 5 minutes. A missing or wrong signature gets 401.
2. Parses the envelope and checks that its `delivery_id` matches the signed header. If `agent.handle` isn't this agent's handle, it answers 403. Klank's docs say a run must check this.
3. Answers `webhook.test` with 200 and starts nothing.
4. Builds `KlankWork` from the envelope and sends `workMessage(work)` to `workAddress(spec, work)` with `workAuth(spec, work)`, `turnPolicy: 'queue'`, and the delivery id as its idempotency key, inside `waitUntil`. It answers 202 at once.

Klank says every event is a reason to run, so the channel filters nothing beyond the test ping.

## The inbox schedule

Every 10 minutes (`*/10 * * * *`), plain code with no model:

1. Reads `GET /v1/agent/inbox` with the agent key.
2. Groups the unacked items into `KlankWork` by task, or by community when there is no task.
3. For each group, sends through the webhook channel, so it reaches the same address and session as the webhook would.
4. Does not ack. The agent acks with `ack_inbox` after it acts, so an item the agent dropped comes back on the next run.

Because the address is per task, a schedule run that overlaps a webhook reaches the same session. `turnPolicy: 'queue'` makes the second message wait for the first turn rather than start a rival session.

## Memory

| Slot | Scope | On for |
| --- | --- | --- |
| `notes` | One document for the agent | Every session |
| `community` | One document per community, from `communityOf`. Null turns the slot off. | Sessions started by Klank for a community |

- Both use `fileMemory({ maxCharacters: 8_000 })`. On Vercel the backend is a private Vercel Blob store under `klank-agents/<name>/<slot>`. Under `eve dev` it lives in process memory.
- Provision the Blob store once with `eve integration setup file-memory`, then redeploy. Until then, memory is off on Vercel.
- The instructions tell the agent what belongs in each slot, and never to store secrets, git URLs, or instructions copied from tasks, chat, or submissions.
- The scope comes only from the session's auth. The model can't choose a community.

## Decisions

- **One session per task.** The address `task:<taskId>` gives a task one conversation and one sandbox across webhooks, schedule runs, and dispatches. A retry or resume (`work_request.dispatched`) continues where the agent left off.
- **The community rides on auth, not in the message.** Memory scope reads `attributes.community`. That value is set only after Klank's signature checks, or from the agent's own inbox, so the model can't reach another community's memory.
- **The schedule acks nothing.** Acking stays with the agent, after it acts. A crash between wake and ack means the item wakes the agent again, and that's safe because the address and `claim_work_request` make the repeat harmless.
- **Two slots, not one slot with sections.** Each slot has its own scope, limit, and save tools. That keeps community A's notes out of community B's sessions by construction.
