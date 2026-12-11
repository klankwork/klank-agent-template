import { afterEach, describe, expect, it } from 'vitest';
import { agentToken } from '../lib/auth';
import { defineKlankAgent, modelSlug, secret, secretName } from '../lib/spec';

const reviewer = defineKlankAgent({ name: 'code-reviewer' });

afterEach(() => {
  delete process.env.API_TOKEN_CODE_REVIEWER;
});

describe('defineKlankAgent', () => {
  it('derives every per-agent name from the agent name', () => {
    expect(modelSlug(reviewer)).toBe('vmc/klank-code-reviewer');
    expect(secretName(reviewer, 'TELEGRAM_BOT_TOKEN')).toBe('TELEGRAM_BOT_TOKEN_CODE_REVIEWER');
    expect(reviewer.limits).toEqual({ costUsdPerSession: 20, idleDays: 7, contextWindowTokens: 200_000 });
  });

  it('keeps defaults for limits the agent leaves out', () => {
    expect(defineKlankAgent({ name: 'cheap', limits: { costUsdPerSession: 2 } }).limits).toEqual({
      costUsdPerSession: 2,
      idleDays: 7,
      contextWindowTokens: 200_000,
    });
  });

  it.each(['A', 'x', 'Coder', 'coder_1', '-coder', 'coder-', 'co--der', 'a'.repeat(31)])('refuses the name %j', (name) => {
    expect(() => defineKlankAgent({ name })).toThrow('must be lowercase kebab-case');
  });

  it('names the missing variable', () => {
    expect(() => secret(reviewer, 'API_TOKEN')).toThrow('API_TOKEN_CODE_REVIEWER is not set');
  });
});

describe('agentToken', () => {
  const request = (authorization?: string) =>
    new Request('http://localhost/eve/v1/sessions', authorization ? { headers: { authorization } } : {});
  const auth = agentToken(reviewer);

  it('accepts the agent token', async () => {
    process.env.API_TOKEN_CODE_REVIEWER = 's'.repeat(32);
    expect(await auth(request(`Bearer ${'s'.repeat(32)}`))).toEqual({
      authenticator: 'klank-agent-token',
      principalId: 'token:API_TOKEN_CODE_REVIEWER',
      principalType: 'service',
      attributes: {},
    });
  });

  it('skips a wrong token, a missing header, and an unset token', async () => {
    process.env.API_TOKEN_CODE_REVIEWER = 's'.repeat(32);
    expect(await auth(request(`Bearer ${'t'.repeat(32)}`))).toBeNull();
    expect(await auth(request())).toBeNull();
    delete process.env.API_TOKEN_CODE_REVIEWER;
    expect(await auth(request('Bearer anything'))).toBeNull();
  });
});
