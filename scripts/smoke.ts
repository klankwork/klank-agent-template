import { parseArgs } from 'node:util';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client } from 'eve/client';

// Calls one agent over HTTP and over MCP and prints both replies.
//   pnpm smoke --url http://127.0.0.1:2101
//   pnpm smoke --url https://my-agents.vercel.app/eve/coder --token "$API_TOKEN_CODER"
// pnpm runs script arguments through a shell, so a --message with backticks or $(...) runs on
// this machine first. For those, call `npx tsx scripts/smoke.ts` directly.

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    token: { type: 'string' },
    message: { type: 'string', default: 'Reply with exactly the word "pong" and nothing else.' },
    only: { type: 'string' },
  },
});
if (!values.url) throw new Error('pass --url, the agent base URL');
const base = values.url.replace(/\/+$/, '');
const headers: Record<string, string> = values.token ? { authorization: `Bearer ${values.token}` } : {};

async function http(): Promise<string> {
  const client = new Client({ baseUrl: base, ...(values.token ? { auth: { bearer: values.token } } : {}) });
  const { session, delivery } = await client.sessions.create({ message: values.message! });
  const result = await delivery.result();
  await session.end({ reason: 'smoke finished' }).catch(() => undefined);
  if (result.status === 'failed') throw new Error(`http turn failed: ${result.error.message}`);
  return result.reply ?? '';
}

type Invocation = { status: string; pollAfterMs?: number; result?: string; error?: unknown };

async function mcp(): Promise<string> {
  const endpoint = new URL(base.includes('/eve/') ? `${base}/v1/mcp` : `${base}/eve/v1/mcp`);
  const client = new McpClient({ name: 'klank-smoke', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }));
  try {
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      if (r.isError) throw new Error(`${name} rejected: ${JSON.stringify(r.structuredContent ?? r.content)}`);
      return r.structuredContent as Record<string, unknown>;
    };
    const { invocationId } = (await call('agent_start', { message: values.message })) as { invocationId: string };
    for (;;) {
      const inv = (await call('agent_get', { invocationId })) as Invocation;
      if (inv.status === 'completed') return inv.result ?? '';
      if (inv.status !== 'working') throw new Error(`mcp invocation ${inv.status}: ${JSON.stringify(inv.error ?? inv)}`);
      await new Promise((r) => setTimeout(r, inv.pollAfterMs ?? 1000));
    }
  } finally {
    await client.close();
  }
}

const paths = { http, mcp } as const;
const selected = values.only ? [values.only as keyof typeof paths] : (Object.keys(paths) as (keyof typeof paths)[]);
let failed = false;
for (const name of selected) {
  const started = Date.now();
  try {
    const reply = await paths[name]();
    console.log(`${name} ok in ${Date.now() - started} ms: ${JSON.stringify(reply.slice(0, 200))}`);
  } catch (err) {
    failed = true;
    console.error(`${name} failed in ${Date.now() - started} ms: ${err instanceof Error ? err.message : String(err)}`);
  }
}
process.exit(failed ? 1 : 0);
