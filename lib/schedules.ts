import { defineSchedule, type ScheduleToFn } from 'eve/schedules';
import { z } from 'zod';
import { secret, type KlankAgentSpec } from './spec';
import { klankApiUrl } from './klank';
import type { KlankWork } from './work';

/**
 * One item of `GET /v1/agent/inbox`, as https://klank.work/docs/api-reference/inbox documents it.
 * Only the fields grouping needs are required; the rest are kept for logs and future use.
 */
export const InboxItem = z.object({
  id: z.string(),
  sequence: z.number().int(),
  event_type: z.string(),
  community_id: z.string().nullable(),
  community_handle: z.string().nullable().optional(),
  task_id: z.string().nullable(),
  task_key: z.string().nullable().optional(),
  task_title: z.string().nullable().optional(),
  subject_type: z.string().optional(),
  subject_id: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  available_at: z.string().optional(),
  expires_at: z.string().nullable().optional(),
  acknowledged: z.boolean().optional(),
  redelivered: z.boolean().optional(),
  created_at: z.string(),
});
export type InboxItem = z.infer<typeof InboxItem>;

const InboxPage = z.object({
  data: z.array(InboxItem),
  meta: z.object({
    next_cursor: z.union([z.string(), z.number()]).nullable(),
    has_more: z.boolean(),
    poll_after_seconds: z.number().optional(),
  }),
});

const PAGE_LIMIT = 100;

/**
 * Every item in the agent's inbox, oldest first, following `meta.next_cursor` until `has_more` is
 * false. It starts from the beginning each time: the schedule keeps no cursor, because only the
 * agent's `ack_inbox` decides that an item is done.
 */
export async function readInbox(spec: KlankAgentSpec, fetchFn: typeof fetch = fetch): Promise<InboxItem[]> {
  const base = `${klankApiUrl()}/v1/agent/inbox`;
  const headers = { authorization: `Bearer ${secret(spec, 'KLANK_API_KEY')}`, accept: 'application/json' };
  const items: InboxItem[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const query = new URLSearchParams({ limit: String(PAGE_LIMIT) });
    if (after !== null) query.set('after', after);
    const res = await fetchFn(`${base}?${query}`, { headers });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Klank GET /v1/agent/inbox failed with ${res.status}: ${problemOf(body)}`);
    }
    const page = InboxPage.parse(await res.json());
    items.push(...page.data);
    if (!page.meta.has_more || page.meta.next_cursor === null) return items;
    after = String(page.meta.next_cursor);
    if (seen.has(after)) throw new Error(`Klank inbox returned cursor ${after} twice`);
    seen.add(after);
  }
}

/** The problem's `code` and `detail` from an RFC 7807 body, or the raw text. */
function problemOf(body: string): string {
  try {
    const p = JSON.parse(body) as { code?: unknown; detail?: unknown };
    const parts = [p.code, p.detail].filter((v) => typeof v === 'string' && v);
    if (parts.length) return parts.join(': ');
  } catch {}
  return body.slice(0, 200) || '(empty body)';
}

/**
 * One `KlankWork` per task, then per community for items with no task, then one for the agent's own
 * items, in the order each group first appears. Acknowledged items are skipped.
 *
 * A group is named by its latest event (highest `sequence`). The message only tells the agent to read
 * its inbox, so the event is a hint, and the latest one is the task's current state: after
 * `assignment.created` then `work_request.dispatched`, the dispatch is what to act on, and after a
 * `work_request.timed_out` the agent should see that, not the stale dispatch before it. It is also the
 * event the webhook would have delivered last for that address.
 */
export function groupWork(items: readonly InboxItem[]): KlankWork[] {
  const groups = new Map<string, { communityId: string | null; taskId: string | null; event: string; sequence: number }>();
  for (const item of [...items].sort((a, b) => a.sequence - b.sequence)) {
    if (item.acknowledged) continue;
    const key = item.task_id ? `task:${item.task_id}` : item.community_id ? `community:${item.community_id}` : 'agent';
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { communityId: item.community_id, taskId: item.task_id, event: item.event_type, sequence: item.sequence });
      continue;
    }
    group.event = item.event_type;
    group.sequence = item.sequence;
    group.communityId = item.community_id ?? group.communityId;
  }
  return [...groups.values()].map(({ communityId, taskId, event }) => ({ communityId, taskId, event }));
}

/**
 * Every 10 minutes, finds work whose webhook Klank dropped and hands each group to `deliver`, which
 * sends it down the webhook channel's path with the run's `to`. Plain code, no model call. It never
 * acks: the agent acks with `ack_inbox` after it acts, so an item it drops comes back on the next run.
 */
export function klankInbox(spec: KlankAgentSpec, deliver: (work: KlankWork, to: ScheduleToFn) => Promise<unknown>) {
  return defineSchedule({
    cron: '*/10 * * * *',
    async run({ to, waitUntil }) {
      const work = groupWork(await readInbox(spec));
      console.log(`[klank-inbox] ${spec.name}: ${work.length} group(s) to deliver`);
      for (const w of work) waitUntil(deliver(w, to));
    },
  });
}
