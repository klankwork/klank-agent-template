import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { MUSE_API_KEY } from '../lib/models';
import { defineKlankAgent, secretName, type AgentSecret } from '../lib/spec';
import { agentFiles, DEFAULT_MODEL, isModelKey, MODELS, TELEGRAM_FILES, type ModelKey } from './agent-files';
import { lastPrivateSender, telegramApi } from './telegram';

// Stands up one agent. Every step converges, so rerun it after you add the Klank secrets to .env.
//   pnpm new-agent <name>                                files, API token, gateway slug, Vercel env
//   pnpm new-agent <name> --model meta/muse-ember-1.1    calls Meta directly, so no gateway slug
//   pnpm new-agent <name> --telegram                     adds the owner's Telegram bot. It stays on after.
//   pnpm new-agent <name> --local                        files and API token only
// It never prints a secret and never deploys.

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    local: { type: 'boolean', default: false },
    model: { type: 'string', default: DEFAULT_MODEL },
    telegram: { type: 'boolean', default: false },
  },
});
const [name] = positionals;
if (!name || positionals.length > 1) throw new Error('usage: pnpm new-agent <name> [--model <model>] [--telegram] [--local]');
function parseModel(key: string): ModelKey {
  if (!isModelKey(key)) throw new Error(`--model must be one of ${Object.keys(MODELS).join(', ')}`);
  return key;
}
const model = parseModel(values.model);
const spec = defineKlankAgent({ name, model: MODELS[model].route });
const root = join(import.meta.dirname, '..');
const dir = join(root, 'agents', spec.name, 'agent');
const telegram = values.telegram || Object.keys(TELEGRAM_FILES).some((path) => existsSync(join(dir, path)));

const AGENT_SECRETS: readonly AgentSecret[] = [
  'API_TOKEN',
  'KLANK_API_KEY',
  'KLANK_WEBHOOK_SECRET',
  ...(telegram ? (['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_OWNER_ID'] as const) : []),
];
const vercelSecrets = [...AGENT_SECRETS.map((s) => secretName(spec, s)), ...(spec.model.via === 'meta' ? [MUSE_API_KEY] : [])];

function writeAgent(): string {
  const files = Object.entries(agentFiles(spec, model, { telegram }));
  const differing = files.filter(([path, text]) => existsSync(join(dir, path)) && readFileSync(join(dir, path), 'utf8') !== text);
  if (differing.length) {
    throw new Error(`agents/${spec.name} differs from the template in ${differing.map(([p]) => p).join(', ')}. Nothing was written.`);
  }
  const missing = files.filter(([path]) => !existsSync(join(dir, path)));
  for (const [path, text] of missing) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return missing.length ? `wrote ${missing.length} files in agents/${spec.name}/agent` : `agents/${spec.name} already matches the template`;
}

const envPath = join(root, '.env');
const readEnv = () => (existsSync(envPath) ? readFileSync(envPath, 'utf8') : '');

function envValue(key: string): string | null {
  const line = readEnv().split('\n').find((l) => l.startsWith(`${key}=`));
  return line?.slice(key.length + 1).trim() || null;
}

function setEnv(key: string, value: string) {
  const env = readEnv();
  const line = new RegExp(`^${key}=.*$`, 'm');
  writeFileSync(envPath, line.test(env) ? env.replace(line, `${key}=${value}`) : `${env}${env && !env.endsWith('\n') ? '\n' : ''}${key}=${value}\n`);
}

/** A random secret only this repo knows, such as the agent's API token. */
function ensureGenerated(secret: AgentSecret): string {
  const key = secretName(spec, secret);
  if (envValue(key)) return `${key} already in .env`;
  setEnv(key, randomBytes(32).toString('hex'));
  return `generated ${key} in .env`;
}

// Your production URL, such as https://my-agents.vercel.app. Each agent lives under /eve/<name>.
const deployed = envValue('AGENTS_URL')?.replace(/\/+$/, '') ?? null;

/** Your Telegram user id. Every new bot takes it as its owner, so only the first bot needs your first message. */
const SHARED_OWNER = 'TELEGRAM_OWNER_ID';

/** Bot token from .env, a generated webhook secret, the owner's id from their first message, then the webhook. */
async function ensureTelegram(): Promise<string[]> {
  const tokenKey = secretName(spec, 'TELEGRAM_BOT_TOKEN');
  const token = envValue(tokenKey);
  if (!token) return [`Telegram: create a bot with @BotFather, put its token in .env as ${tokenKey}, then run this again.`];
  const lines = [ensureGenerated('TELEGRAM_WEBHOOK_SECRET')];
  const bot = await telegramApi<{ username: string }>(token, 'getMe');
  lines.push(`Telegram bot is @${bot.username}`);

  const ownerKey = secretName(spec, 'TELEGRAM_OWNER_ID');
  const sharedOwner = envValue(SHARED_OWNER);
  if (!envValue(ownerKey) && sharedOwner) {
    setEnv(ownerKey, sharedOwner);
    // Telegram lets a bot message only people who have started a chat with it.
    lines.push(`owner is ${SHARED_OWNER} from .env, saved as ${ownerKey}. Press Start in @${bot.username} once so it can message you.`);
  }
  if (!envValue(ownerKey)) {
    // getUpdates only works while the bot has no webhook.
    const hook = await telegramApi<{ url: string }>(token, 'getWebhookInfo');
    if (hook.url) return [...lines, `${ownerKey} is missing and @${bot.username} already has a webhook. Set ${ownerKey} to your Telegram user id in .env.`];
    const owner = lastPrivateSender(await telegramApi<unknown[]>(token, 'getUpdates'));
    if (!owner) return [...lines, `Send any message to @${bot.username} from your own Telegram account, then run this again.`];
    setEnv(ownerKey, owner.id);
    setEnv(SHARED_OWNER, owner.id);
    lines.push(`owner is ${owner.name}, saved as ${ownerKey} and as ${SHARED_OWNER} for your next bots. If that isn't you, delete both from .env and run this again.`);
  }

  if (values.local) return [...lines, 'skipped the Telegram webhook (--local)'];
  if (!deployed) return [...lines, 'Set AGENTS_URL in .env, then run this again to register the Telegram webhook.'];
  const url = `${deployed}/eve/${spec.name}/v1/telegram`;
  await telegramApi(token, 'setWebhook', {
    url,
    secret_token: envValue(secretName(spec, 'TELEGRAM_WEBHOOK_SECRET')),
    allowed_updates: ['message', 'callback_query'],
  });
  return [...lines, `Telegram sends @${bot.username}'s messages to ${url}`];
}

function vercel(args: string[], input?: string) {
  return spawnSync('npx', ['-y', 'vercel@latest', ...args], { cwd: root, input, encoding: 'utf8' });
}

function ensureGatewaySlug(): string {
  const id = `klank-${spec.name}`;
  const found = vercel(['ai-gateway', 'virtual-models', 'inspect', id]);
  if (found.status === 0) return `gateway slug vmc/${id} exists`;
  if (!`${found.stdout}${found.stderr}`.includes('not found')) {
    throw new Error(`could not read vmc/${id}: ${found.stderr.trim().split('\n').at(-1)}`);
  }
  const made = vercel(['ai-gateway', 'virtual-models', 'create', id, '--model', DEFAULT_MODEL, '--description', `Klank ${spec.name} agent`]);
  if (made.status !== 0) throw new Error(`could not create vmc/${id}: ${made.stderr.trim().split('\n').at(-1)}`);
  return `created gateway slug vmc/${id} on ${DEFAULT_MODEL}`;
}

/** Copies each secret .env holds to Vercel production. Returns the ones still missing from .env. */
function syncVercelEnv(): { done: string[]; missing: string[] } {
  const done: string[] = [];
  const missing: string[] = [];
  for (const key of vercelSecrets) {
    const value = envValue(key);
    if (!value) {
      missing.push(key);
      continue;
    }
    const added = vercel(['env', 'add', key, 'production', '--force'], value);
    if (added.status !== 0) throw new Error(`could not set ${key} on Vercel: ${added.stderr.trim().split('\n').at(-1)}`);
    done.push(key);
  }
  return { done, missing };
}

console.log(writeAgent());
console.log(ensureGenerated('API_TOKEN'));
if (telegram) for (const line of await ensureTelegram()) console.log(line);
if (values.local) {
  console.log('skipped the gateway and Vercel (--local)');
} else {
  console.log(spec.model.via === 'gateway' ? ensureGatewaySlug() : `no gateway slug: ${spec.name} calls ${model} directly`);
  const { done, missing } = syncVercelEnv();
  if (done.length) console.log(`set on Vercel production: ${done.join(', ')}`);
  if (missing.length) {
    console.log(`\nStill needed in .env: ${missing.join(', ')}. Klank secrets come from the agent's Connect tab in the Klank Console.`);
    console.log('Then run this again.');
  }
}
const base = deployed ?? '<AGENTS_URL>';
if (!deployed) console.log('\nSet AGENTS_URL in .env to your production URL to fill in the links below.');
console.log(`\nIn the Klank Console, set the agent's webhook URL to ${base}/eve/${spec.name}/v1/klank`);
console.log('Deploy with `npx eve deploy --non-interactive --yes`, then check it:');
console.log(`  pnpm smoke --url ${base}/eve/${spec.name} --token "$(grep '^${secretName(spec, 'API_TOKEN')}=' .env | cut -d= -f2-)"`);
