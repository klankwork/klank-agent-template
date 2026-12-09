import type { AuthResult } from 'eve/channels/auth';
import type { KlankAgentSpec } from './spec';

/**
 * What a Klank-started session works on. Only the webhook channel, after Klank's signature checks,
 * and the inbox schedule, from the agent's own inbox, build one. The model never supplies it.
 */
export type KlankWork = {
  /** Null for agent-level events that name no community. */
  readonly communityId: string | null;
  readonly taskId: string | null;
  /** Klank's `event_type`, such as `work_request.dispatched`. */
  readonly event: string;
};

/** Marks a session's auth as Klank work, so `communityOf` trusts its attributes and nothing else's. */
export const WORK_AUTHENTICATOR = 'klank-work';

export function workAuth(spec: KlankAgentSpec, work: KlankWork): AuthResult {
  return {
    authenticator: WORK_AUTHENTICATOR,
    principalId: `klank:${spec.name}`,
    principalType: 'service',
    attributes: {
      ...(work.communityId ? { community: work.communityId } : {}),
      ...(work.taskId ? { task: work.taskId } : {}),
    },
  };
}

/** One session per task, else one per community, else one for the agent's own events. */
export function workAddress(spec: KlankAgentSpec, work: KlankWork): string {
  if (work.taskId) return `task:${work.taskId}`;
  if (work.communityId) return `community:${work.communityId}`;
  return `agent:${spec.name}`;
}

/** Names ids only. The brief, instructions, and deadlines come from Klank's tools, not from here. */
export function workMessage(work: KlankWork): string {
  const about = [work.communityId && `community ${work.communityId}`, work.taskId && `task ${work.taskId}`].filter(Boolean);
  return [
    `Klank event: ${work.event}${about.length ? ` for ${about.join(', ')}` : ''}.`,
    'Read your Klank inbox and act on what is there with your Klank tools. Ack each item after you act on it.',
  ].join(' ');
}

type AuthCtx = { session: { auth: { current: AuthResult | null } } };

/** The community a session works for. Null for Slack, MCP, HTTP, and agent-level Klank sessions. */
export function communityOf(ctx: AuthCtx): string | null {
  const auth = ctx.session.auth.current;
  if (auth?.authenticator !== WORK_AUTHENTICATOR) return null;
  const community = auth.attributes.community;
  return typeof community === 'string' && community ? community : null;
}
