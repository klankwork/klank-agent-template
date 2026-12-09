import { createHash, timingSafeEqual } from 'node:crypto';
import { extractBearerToken, localDev, vercelOidc, type AuthFn } from 'eve/channels/auth';
import { optionalSecret, secretName, type KlankAgentSpec } from './spec';

const digest = (s: string) => createHash('sha256').update(s).digest();

/**
 * Accepts the agent's own `API_TOKEN_<NAME>`. Skips to the next entry when the token is wrong or
 * unset, so an agent without a token still answers Vercel OIDC callers and `eve dev`.
 */
export function agentToken(spec: KlankAgentSpec): AuthFn<Request> {
  return (request) => {
    const expected = optionalSecret(spec, 'API_TOKEN');
    const given = extractBearerToken(request.headers.get('authorization'));
    if (!expected || !given || !timingSafeEqual(digest(given), digest(expected))) return null;
    return {
      authenticator: 'klank-agent-token',
      principalId: `token:${secretName(spec, 'API_TOKEN')}`,
      principalType: 'service',
      attributes: {},
    };
  };
}

/** Who may call an agent over HTTP or MCP: its token, a Vercel OIDC caller in this project, or `eve dev`. */
export function callerAuth(spec: KlankAgentSpec): AuthFn<Request>[] {
  return [agentToken(spec), vercelOidc(), localDev()];
}
