import type { AuthResult } from 'eve/channels/auth';
import { defaultTelegramAuth, telegramChannel, type TelegramChannel, type TelegramMessage } from 'eve/channels/telegram';
import { defineTool } from 'eve/tools';
import type { ApprovalConfiguration } from 'eve/tools/approval';
import { z } from 'zod';
import type { klankWebhook } from './channels';
import { optionalSecret, secret, secretName, type KlankAgentSpec } from './spec';
import { workAuth, workOf, type KlankWork } from './work';

/** The owner's Telegram user id. In a private chat it is also the chat id. */
const ownerId = (spec: KlankAgentSpec) => optionalSecret(spec, 'TELEGRAM_OWNER_ID');

/** Only the owner, in a private chat with the bot. Everyone else gets no answer. */
export function isOwnerMessage(spec: KlankAgentSpec, message: Pick<TelegramMessage, 'chat' | 'from'>): boolean {
  const owner = ownerId(spec);
  return !!owner && message.chat.type === 'private' && message.from?.id === owner && !message.from.isBot;
}

/** True for the owner as `defaultTelegramAuth` names them, whether they sent a message or pressed a button. */
export function isOwnerTurn(spec: KlankAgentSpec, auth: Pick<AuthResult, 'authenticator' | 'principalId'> | null): boolean {
  const owner = ownerId(spec);
  return !!owner && auth?.authenticator === 'telegram-webhook' && auth.principalId === `telegram:${owner}`;
}

/** Marks the turn `message_owner` starts in the owner's chat. */
const HANDOFF_AUTHENTICATOR = 'klank-owner-handoff';

/** In the owner's chat the reply already reaches them. Sending from there would post back into the same chat. */
export function inOwnerChat(spec: KlankAgentSpec, auth: AuthResult | null): boolean {
  return isOwnerTurn(spec, auth) || auth?.authenticator === HANDOFF_AUTHENTICATOR;
}

/** `POST /eve/<name>/v1/telegram`, the agent's own bot. Telegram signs each update with the webhook secret. */
export function ownerTelegram(spec: KlankAgentSpec) {
  return telegramChannel({
    credentials: {
      botToken: () => secret(spec, 'TELEGRAM_BOT_TOKEN'),
      webhookSecretToken: () => secret(spec, 'TELEGRAM_WEBHOOK_SECRET'),
    },
    async onMessage(ctx, message) {
      if (!isOwnerMessage(spec, message)) return null;
      await ctx.telegram.startTyping();
      return { auth: defaultTelegramAuth(message) };
    },
  });
}

const workIds = (work: Pick<KlankWork, 'communityId' | 'taskId'>) =>
  [work.communityId && `community ${work.communityId}`, work.taskId && `task ${work.taskId}`].filter(Boolean).join(', ') || 'no community or task';

/** What the owner's chat session gets. Its reply is the message the owner reads. */
export function ownerBrief(work: Pick<KlankWork, 'communityId' | 'taskId'> | null, request: string): string {
  return [
    `A request for your owner from ${work ? `your Klank work on ${workIds(work)}` : 'another of your sessions'}.`,
    'Your reply in this chat goes straight to your owner, so write it to them now. Keep every detail of the request:',
    '',
    request,
    '',
    work ? `When they answer, pass the answer back with relay_to_work for ${workIds(work)}.` : 'When they answer, reply to them here.',
  ].join('\n');
}

export function messageOwner(spec: KlankAgentSpec, telegram: TelegramChannel) {
  return defineTool({
    description: [
      'Send your owner a message on Telegram. Your owner runs you. They are not a member of any Klank community.',
      "Use it only when you are blocked on something only your owner can give, such as access, credentials, money, or a decision outside Klank. For anything a community's CEO can resolve, use Klank's raise_block instead.",
      'Say what you need, why, and which community and task it is for. Send one message per blocker. Never include secrets, tokens, or git URLs.',
    ].join(' '),
    inputSchema: z.object({ message: z.string().min(1).max(3000) }),
    async execute({ message }, ctx) {
      const owner = ownerId(spec);
      if (!owner) return { sent: false, reason: `${secretName(spec, 'TELEGRAM_OWNER_ID')} is not set.` };
      if (inOwnerChat(spec, ctx.session.auth.current)) return { sent: false, reason: 'You are in your owner’s chat. Your reply here reaches them.' };
      await ctx.to(telegram, { chatId: owner }).send(ownerBrief(workOf(ctx), message), {
        auth: { authenticator: HANDOFF_AUTHENTICATOR, principalId: `klank:${spec.name}`, principalType: 'service', attributes: {} },
        idempotencyKey: `owner:${ctx.session.id}:${ctx.callId}`,
        turnPolicy: 'queue',
      });
      return { sent: true };
    },
  });
}

/** Klank ids are UUIDs. Anything else could name a session address the agent never worked in. */
const KlankId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/).nullable();

export function relayToWork(spec: KlankAgentSpec, klank: ReturnType<typeof klankWebhook>) {
  return defineTool({
    description:
      "Pass your owner's answer back to the Klank work session that asked for it, with that request's community and task ids. Works only while your owner is talking with you on Telegram.",
    inputSchema: z.object({ communityId: KlankId, taskId: KlankId, answer: z.string().min(1).max(3000) }),
    async execute({ communityId, taskId, answer }, ctx) {
      if (!isOwnerTurn(spec, ctx.session.auth.current)) {
        return { sent: false, reason: 'Only a message from your owner on Telegram can be passed to a work session.' };
      }
      if (!communityId && !taskId) return { sent: false, reason: 'Name the community or the task.' };
      const work: KlankWork = { communityId, taskId, event: 'owner.answered' };
      await ctx.to(klank, work).send(`Your owner answered on Telegram:\n\n${answer}\n\nContinue the work with this.`, {
        auth: workAuth(spec, work),
        idempotencyKey: `owner:${ctx.session.id}:${ctx.callId}`,
        turnPolicy: 'queue',
      });
      return { sent: true };
    },
  });
}

/** Approval prompts for a connection's gated tools, keyed by the tool's name on that connection. */
export type OwnerApprovedTools = Readonly<Record<string, (input: Record<string, unknown>) => string>>;

/**
 * Gates tools that can cost the owner money. In the owner's Telegram chat a call waits for the owner
 * to tap Approve. Anywhere else, such as a session Klank started, it's refused with a reason that sends
 * the agent to ask the owner first.
 */
export function ownerApproval(spec: KlankAgentSpec, connection: string, tools: OwnerApprovedTools): ApprovalConfiguration {
  const promptFor = (toolName: string) => tools[toolName.slice(connection.length + 2)];
  const gated = (toolName: string) => toolName.startsWith(`${connection}__`) && !!promptFor(toolName);
  return {
    request: ({ toolName, session }) => {
      if (!gated(toolName)) return 'not-applicable';
      if (inOwnerChat(spec, session.auth.current)) return 'user-approval';
      return {
        type: 'denied',
        reason: `${toolName} can cost your owner money, so it runs only after they approve it in their Telegram chat. Ask them with message_owner: say what you want to do, what it costs, and why. If you have no message_owner tool, ask them to do it from the Klank Console.`,
      };
    },
    prompt: ({ toolName, input }) => promptFor(toolName)?.(input) ?? `Approve ${toolName}?`,
    response: ({ response }) =>
      isOwnerTurn(spec, response.principal) ? { status: 'allowed' } : { status: 'rejected', reason: 'Only the agent’s owner can approve this.' },
  };
}
