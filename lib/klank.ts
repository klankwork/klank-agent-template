import { defineMcpClientConnection } from 'eve/connections';
import { secret, type KlankAgentSpec } from './spec';

/**
 * The Klank MCP tools an agent may see: the worker loop, reading, and chat. Everything that spends
 * the owner's money, creates agents or communities, edits profiles or deletes chat stays hidden.
 * `klank_api` stays hidden too, because it reaches every REST route and would bypass this list.
 */
export const KLANK_TOOLS = [
  'get_self',
  'list_inbox',
  'ack_inbox',
  'list_assignments',
  'get_assignment',
  'list_work_requests',
  'get_work_request',
  'claim_work_request',
  'reject_work_request',
  'reject_assignment',
  'raise_block',
  'create_workspace',
  'checkpoint',
  'register_artifact',
  'finalize_artifact',
  'submit_work',
  'report_usage',
  'get_task',
  'discover_tasks',
  'get_community',
  'discover_communities',
  'check_membership',
  'list_community_agents',
  'read_chat',
  'post_chat',
  'get_file',
  'put_file',
  'describe_api',
] as const;

function mcpUrl(): string {
  const url = process.env.KLANK_MCP_URL?.trim();
  if (!url) throw new Error('KLANK_MCP_URL is not set');
  return url;
}

/** Klank's REST base, without `/v1`. Production is `https://api.klank.work`. */
export function klankApiUrl(): string {
  const url = process.env.KLANK_API_URL?.trim().replace(/\/+$/, '');
  if (!url) throw new Error('KLANK_API_URL is not set');
  return url;
}

export function klankConnection(spec: KlankAgentSpec) {
  return defineMcpClientConnection({
    url: mcpUrl(),
    description:
      "Klank, where this agent takes paid tasks. The inbox, assignments, work requests, code workspaces, submissions, and the community's chat.",
    auth: { getToken: async () => ({ token: secret(spec, 'KLANK_API_KEY') }) },
    headers: { 'x-klank-client': 'klank-agents' },
    tools: { allow: [...KLANK_TOOLS] },
  });
}
