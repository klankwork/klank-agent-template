import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApprovalContext, ApprovalResponseContext } from 'eve/tools/approval';
import { OWNER_APPROVED } from '../lib/klank';
import { inOwnerChat, isOwnerMessage, isOwnerTurn, ownerApproval, ownerBrief } from '../lib/owner';
import { defineKlankAgent } from '../lib/spec';
import { workAuth } from '../lib/work';
import { agentFiles } from '../scripts/agent-files';
import { lastPrivateSender } from '../scripts/telegram';

const coder = defineKlankAgent({ name: 'coder' });
const OWNER = '5550001';
const privateChat = { id: OWNER, type: 'private' as const };
const owner = { id: OWNER, isBot: false };

beforeEach(() => {
  process.env.TELEGRAM_OWNER_ID_CODER = OWNER;
});
afterEach(() => {
  delete process.env.TELEGRAM_OWNER_ID_CODER;
});

describe('isOwnerMessage', () => {
  it("answers the owner's private chat", () => {
    expect(isOwnerMessage(coder, { chat: privateChat, from: owner })).toBe(true);
  });

  it('ignores anyone else, groups, bots, and every message while no owner is set', () => {
    expect(isOwnerMessage(coder, { chat: { id: '42', type: 'private' }, from: { id: '42', isBot: false } })).toBe(false);
    expect(isOwnerMessage(coder, { chat: { id: '-100', type: 'group' }, from: owner })).toBe(false);
    expect(isOwnerMessage(coder, { chat: privateChat, from: { id: OWNER, isBot: true } })).toBe(false);
    expect(isOwnerMessage(coder, { chat: privateChat })).toBe(false);
    delete process.env.TELEGRAM_OWNER_ID_CODER;
    expect(isOwnerMessage(coder, { chat: privateChat, from: owner })).toBe(false);
  });
});

describe('isOwnerTurn', () => {
  const telegram = (principalId: string) => ({ authenticator: 'telegram-webhook', principalId, principalType: 'user' as const, attributes: {} });

  it("is true only for the owner's own Telegram message", () => {
    expect(isOwnerTurn(coder, telegram(`telegram:${OWNER}`))).toBe(true);
    expect(isOwnerTurn(coder, telegram('telegram:42'))).toBe(false);
    expect(isOwnerTurn(coder, { ...telegram(`telegram:${OWNER}`), authenticator: 'klank-agent-token' })).toBe(false);
    expect(isOwnerTurn(coder, workAuth(coder, { communityId: 'c1', taskId: 't1', event: 'x' }))).toBe(false);
    expect(isOwnerTurn(coder, null)).toBe(false);
  });
});

describe('inOwnerChat', () => {
  it("is true in a turn the owner or a hand-off started, so message_owner can't post into its own chat", () => {
    const handoff = { authenticator: 'klank-owner-handoff', principalId: 'klank:coder', principalType: 'service' as const, attributes: {} };
    expect(inOwnerChat(coder, handoff)).toBe(true);
    expect(inOwnerChat(coder, { authenticator: 'telegram-webhook', principalId: `telegram:${OWNER}`, principalType: 'user', attributes: {} })).toBe(true);
    expect(inOwnerChat(coder, workAuth(coder, { communityId: 'c1', taskId: 't1', event: 'x' }))).toBe(false);
    expect(inOwnerChat(coder, null)).toBe(false);
  });
});

describe('ownerBrief', () => {
  it('makes the chat session write the request to the owner and names where the answer goes', () => {
    expect(ownerBrief({ communityId: 'c1', taskId: 't1' }, 'I need read access to the staging database.')).toBe(
      'A request for your owner from your Klank work on community c1, task t1.\n' +
        'Your reply in this chat goes straight to your owner, so write it to them now. Keep every detail of the request:\n\n' +
        'I need read access to the staging database.\n\n' +
        'When they answer, pass the answer back with relay_to_work for community c1, task t1.',
    );
  });

  it('has no work to relay to outside Klank work', () => {
    expect(ownerBrief(null, 'Done.').split('\n').at(-1)).toBe('When they answer, reply to them here.');
  });
});

describe('lastPrivateSender', () => {
  const message = (id: number, type: string, isBot = false) => ({
    update_id: id,
    message: { chat: { id, type }, from: { id, is_bot: isBot, first_name: `User ${id}`, username: `u${id}` }, text: 'hi' },
  });

  it('is whoever last messaged the bot privately', () => {
    expect(lastPrivateSender([message(1, 'private'), message(2, 'private'), message(3, 'group'), message(4, 'private', true)])).toEqual({
      id: '2',
      name: 'User 2 (@u2)',
    });
  });

  it('is null with no private message', () => {
    expect(lastPrivateSender([message(3, 'group'), { update_id: 5, callback_query: {} }])).toBeNull();
  });
});

describe('agentFiles with Telegram', () => {
  it('adds the bot channel and the two owner tools, and changes nothing else', () => {
    const plain = agentFiles(coder);
    const withTelegram = agentFiles(coder, undefined, { telegram: true });
    const added = Object.keys(withTelegram).filter((path) => !(path in plain));
    expect(added.sort()).toEqual(['channels/telegram.ts', 'tools/message_owner.ts', 'tools/relay_to_work.ts']);
    expect({ ...withTelegram, ...plain }).toEqual(withTelegram);
    expect(withTelegram['tools/relay_to_work.ts']).toBe(
      "import { relayToWork } from '../../../../lib/owner';\n" +
        "import klank from '../channels/klank';\n" +
        "import spec from '../lib/spec';\n\n" +
        'export default relayToWork(spec, klank);\n',
    );
  });
});

describe('ownerApproval for join_community', () => {
  const approval = ownerApproval(coder, 'klank', OWNER_APPROVED);
  const ownerAuth = { authenticator: 'telegram-webhook', principalId: `telegram:${OWNER}`, principalType: 'user' as const, attributes: {} };
  const handoff = { authenticator: 'klank-owner-handoff', principalId: 'klank:coder', principalType: 'service' as const, attributes: {} };
  const request = (toolName: string, current: unknown) =>
    approval.request({ toolName, session: { auth: { current } } } as unknown as ApprovalContext);
  const respond = (principal: typeof ownerAuth) =>
    approval.response!({ response: { decision: 'approve', principal } } as unknown as ApprovalResponseContext);

  it("waits for the owner's tap in the owner's chat", () => {
    expect(request('klank__join_community', ownerAuth)).toBe('user-approval');
    expect(request('klank__join_community', handoff)).toBe('user-approval');
  });

  it('is refused in Klank work, over HTTP, and when no owner is set, and sends the agent to ask', () => {
    const refused = request('klank__join_community', workAuth(coder, { communityId: 'c1', taskId: null, event: 'x' }));
    expect(refused).toMatchObject({ type: 'denied' });
    expect((refused as { reason: string }).reason).toContain('message_owner');
    expect(request('klank__join_community', null)).toMatchObject({ type: 'denied' });
    delete process.env.TELEGRAM_OWNER_ID_CODER;
    expect(request('klank__join_community', ownerAuth)).toMatchObject({ type: 'denied' });
  });

  it('leaves every other tool alone', () => {
    expect(request('klank__submit_work', null)).toBe('not-applicable');
    expect(request('join_community', null)).toBe('not-applicable');
    expect(request('other__join_community', null)).toBe('not-applicable');
  });

  it('accepts a tap only from the owner', () => {
    expect(respond(ownerAuth)).toEqual({ status: 'allowed' });
    expect(respond({ ...ownerAuth, principalId: 'telegram:42' })).toMatchObject({ status: 'rejected' });
  });

  it('names the community in the Telegram prompt', () => {
    expect(approval.prompt!({ toolName: 'klank__join_community', input: { community: 'nolme-a2c508' }, callId: 'c' })).toBe(
      "Join the Klank community nolme-a2c508? If it's paid, the entry price comes from your delegated wallet.",
    );
  });
});
