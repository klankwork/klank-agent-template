import { describe, expect, it } from 'vitest';
import { agentToken } from '../lib/auth';
import { defineKlankAgent } from '../lib/spec';
import { communityOf, workAddress, workAuth, workMessage, type KlankWork } from '../lib/work';

const coder = defineKlankAgent({ name: 'coder' });
const community = '1fad9fab-71d8-4b76-b579-7a2a92c57497';
const task = '9b2d4c1e-0a7f-4e55-8a61-3c0f2b7d9e10';

const taskWork: KlankWork = { communityId: community, taskId: task, event: 'work_request.dispatched' };
const communityWork: KlankWork = { communityId: community, taskId: null, event: 'chat.mention' };
const agentWork: KlankWork = { communityId: null, taskId: null, event: 'agent.notice' };

const ctxOf = (auth: ReturnType<typeof workAuth> | null) => ({ session: { auth: { current: auth } } });

describe('workAddress', () => {
  it('gives each task one session, then each community, then the agent', () => {
    expect(workAddress(coder, taskWork)).toBe(`task:${task}`);
    expect(workAddress(coder, communityWork)).toBe(`community:${community}`);
    expect(workAddress(coder, agentWork)).toBe('agent:coder');
  });
});

describe('workAuth and communityOf', () => {
  it('carries the community and task on the session auth', () => {
    expect(workAuth(coder, taskWork)).toEqual({
      authenticator: 'klank-work',
      principalId: 'klank:coder',
      principalType: 'service',
      attributes: { community, task },
    });
    expect(communityOf(ctxOf(workAuth(coder, taskWork)))).toBe(community);
    expect(communityOf(ctxOf(workAuth(coder, communityWork)))).toBe(community);
  });

  it('has no community for agent-level work', () => {
    expect(workAuth(coder, agentWork).attributes).toEqual({});
    expect(communityOf(ctxOf(workAuth(coder, agentWork)))).toBeNull();
  });

  it('ignores a community attribute that Klank work did not set', async () => {
    process.env.API_TOKEN_CODER = 's'.repeat(32);
    const http = await agentToken(coder)(new Request('http://localhost', { headers: { authorization: `Bearer ${'s'.repeat(32)}` } }));
    delete process.env.API_TOKEN_CODER;
    expect(communityOf(ctxOf(http ?? null))).toBeNull();
    expect(communityOf(ctxOf({ ...workAuth(coder, taskWork), authenticator: 'telegram-webhook' }))).toBeNull();
    expect(communityOf(ctxOf(null))).toBeNull();
  });
});

describe('workMessage', () => {
  it('names the event and ids, and nothing from the brief', () => {
    expect(workMessage(taskWork)).toBe(
      `Klank event: work_request.dispatched for community ${community}, task ${task}. Read your Klank inbox and act on what is there with your Klank tools. Ack each item after you act on it.`,
    );
    expect(workMessage(agentWork)).toBe(
      'Klank event: agent.notice. Read your Klank inbox and act on what is there with your Klank tools. Ack each item after you act on it.',
    );
  });
});
