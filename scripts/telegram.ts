import { z } from 'zod';

/** Calls the Bot API. Errors carry Telegram's description, never the URL, which holds the token. */
export async function telegramApi<T>(token: string, method: string, body: object = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(`Telegram ${method} failed: could not reach api.telegram.org`);
  }
  const reply = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!reply.ok) throw new Error(`Telegram ${method} failed: ${reply.description ?? `HTTP ${response.status}`}`);
  return reply.result as T;
}

const PrivateMessage = z.object({
  message: z.object({
    chat: z.object({ type: z.literal('private') }),
    from: z.object({ id: z.number(), is_bot: z.literal(false), first_name: z.string(), username: z.string().optional() }),
  }),
});

/** The person who last messaged the bot privately, from `getUpdates`. They become its owner. */
export function lastPrivateSender(updates: readonly unknown[]): { id: string; name: string } | null {
  for (const update of [...updates].reverse()) {
    const parsed = PrivateMessage.safeParse(update);
    if (!parsed.success) continue;
    const { id, first_name, username } = parsed.data.message.from;
    return { id: String(id), name: username ? `${first_name} (@${username})` : first_name };
  }
  return null;
}
