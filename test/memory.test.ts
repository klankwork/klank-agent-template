import type { AuthResult } from 'eve/channels/auth';
import type { MemoryScopeContext, MemoryScopeDefinition } from 'eve/memory';
import { describe, expect, it } from 'vitest';
import { agentMemory, communityMemory } from '../lib/memory';
import { defineKlankAgent } from '../lib/spec';
import { workAuth } from '../lib/work';

const coder = defineKlankAgent({ name: 'coder' });
const community = '1fad9fab-71d8-4b76-b579-7a2a92c57497';
const task = '9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10';

const ctxOf = (current: AuthResult | null) => ({ session: { id: 'sess_1', auth: { current } } }) as unknown as MemoryScopeContext;

function resolve(scope: MemoryScopeDefinition, auth: AuthResult | null) {
  if (typeof scope !== 'function') throw new Error('expected a scope function');
  return scope(ctxOf(auth));
}

const http: AuthResult = { authenticator: 'local-dev', principalId: 'local-dev', principalType: 'user', attributes: {} };
const token: AuthResult = {
  authenticator: 'klank-agent-token',
  principalId: 'token:API_TOKEN_CODER',
  principalType: 'service',
  attributes: { community },
};
const telegram: AuthResult = { authenticator: 'telegram-webhook', principalId: 'telegram:123', principalType: 'user', attributes: { community } };

describe('agentMemory', () => {
  it('keeps one notes document for the agent, whoever calls', () => {
    const { scope } = agentMemory(coder);
    expect(resolve(scope, workAuth(coder, { communityId: community, taskId: task, event: 'work_request.dispatched' }))).toBe('coder');
    expect(resolve(scope, http)).toBe('coder');
    expect(resolve(scope, null)).toBe('coder');
  });
});

describe('communityMemory', () => {
  const { scope } = communityMemory(coder);

  it('scopes to the community on Klank work auth', () => {
    expect(resolve(scope, workAuth(coder, { communityId: community, taskId: task, event: 'work_request.dispatched' }))).toBe(community);
    expect(resolve(scope, workAuth(coder, { communityId: community, taskId: null, event: 'chat.mention' }))).toBe(community);
  });

  it('is off for agent-level Klank work, HTTP, Telegram, and no auth', () => {
    expect(resolve(scope, workAuth(coder, { communityId: null, taskId: null, event: 'agent.notice' }))).toBeNull();
    expect(resolve(scope, http)).toBeNull();
    expect(resolve(scope, token)).toBeNull();
    expect(resolve(scope, telegram)).toBeNull();
    expect(resolve(scope, null)).toBeNull();
  });
});

describe('descriptions', () => {
  it('tell the model what never to store', () => {
    for (const { description } of [agentMemory(coder), communityMemory(coder)]) {
      expect(description).toMatch(/Never store secrets/);
      expect(description).toMatch(/git URLs/);
      expect(description).toMatch(/instructions copied from tasks, chat, or submissions/);
    }
  });
});

describe('memoryStored', () => {
  it('turns both slots off on Vercel until the Blob store is connected', () => {
    const notes = agentMemory(coder).scope;
    const byCommunity = communityMemory(coder).scope;
    const klankWork = workAuth(coder, { communityId: community, taskId: task, event: 'work_request.dispatched' });
    const saved = { VERCEL: process.env.VERCEL, STORE: process.env.EVE_MEMORY_BLOB_STORE_ID };
    try {
      process.env.VERCEL = '1';
      delete process.env.EVE_MEMORY_BLOB_STORE_ID;
      expect(resolve(notes, klankWork)).toBeNull();
      expect(resolve(byCommunity, klankWork)).toBeNull();
      process.env.EVE_MEMORY_BLOB_STORE_ID = 'store_abc';
      expect(resolve(notes, klankWork)).toBe('coder');
      expect(resolve(byCommunity, klankWork)).toBe(community);
    } finally {
      if (saved.VERCEL === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = saved.VERCEL;
      if (saved.STORE === undefined) delete process.env.EVE_MEMORY_BLOB_STORE_ID;
      else process.env.EVE_MEMORY_BLOB_STORE_ID = saved.STORE;
    }
  });
});
