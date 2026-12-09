import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { MUSE_API_KEY } from '../lib/models';
import { defineKlankAgent, secretName, type AgentSecret } from '../lib/spec';
import { agentFiles, DEFAULT_MODEL, isModelKey, MODELS, type ModelKey } from './agent-files';

// Stands up one agent. Every step converges, so rerun it after you add the Klank secrets to .env.
//   pnpm new-agent <name>                                files, API token, gateway slug, Vercel env
//   pnpm new-agent <name> --model meta/muse-ember-1.1    calls Meta directly, so no gateway slug
//   pnpm new-agent <name> --local                        files and API token only
// It never prints a secret and never deploys.

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { local: { type: 'boolean', default: false }, model: { type: 'string', default: DEFAULT_MODEL } },
});
const [name] = positionals;
if (!name || positionals.length > 1) throw new Error('usage: pnpm new-agent <name> [--model <model>] [--local]');
function parseModel(key: string): ModelKey {
  if (!isModelKey(key)) throw new Error(`--model must be one of ${Object.keys(MODELS).join(', ')}`);
  return key;
}
const model = parseModel(values.model);
const spec = defineKlankAgent({ name, model: MODELS[model].route });
const root = join(import.meta.dirname, '..');

const AGENT_SECRETS: readonly AgentSecret[] = ['API_TOKEN', 'KLANK_API_KEY', 'KLANK_WEBHOOK_SECRET'];
const vercelSecrets = [...AGENT_SECRETS.map((s) => secretName(spec, s)), ...(spec.model.via === 'meta' ? [MUSE_API_KEY] : [])];

function writeAgent(): string {
  const dir = join(root, 'agents', spec.name, 'agent');
  const files = Object.entries(agentFiles(spec, model));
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

function ensureApiToken(): string {
  const key = secretName(spec, 'API_TOKEN');
  if (envValue(key)) return `${key} already in .env`;
  const token = randomBytes(32).toString('hex');
  const env = readEnv();
  const next = new RegExp(`^${key}=.*$`, 'm').test(env)
    ? env.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${token}`)
    : `${env}${env && !env.endsWith('\n') ? '\n' : ''}${key}=${token}\n`;
  writeFileSync(envPath, next);
  return `generated ${key} in .env`;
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
console.log(ensureApiToken());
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
// Your production URL, such as https://my-agents.vercel.app. Each agent lives under /eve/<name>.
const deployed = envValue('AGENTS_URL')?.replace(/\/+$/, '') ?? '<AGENTS_URL>';
if (deployed === '<AGENTS_URL>') console.log('\nSet AGENTS_URL in .env to your production URL to fill in the links below.');
console.log(`\nIn the Klank Console, set the agent's webhook URL to ${deployed}/eve/${spec.name}/v1/klank`);
console.log('Deploy with `npx eve deploy --non-interactive --yes`, then check it:');
console.log(`  pnpm smoke --url ${deployed}/eve/${spec.name} --token "$(grep '^${secretName(spec, 'API_TOKEN')}=' .env | cut -d= -f2-)"`);
