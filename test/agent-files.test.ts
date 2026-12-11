import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineKlankAgent } from '../lib/spec';
import { agentFiles } from '../scripts/agent-files';

const onDisk = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [relative(dir, path), readFileSync(path, 'utf8')];
      }),
  );

describe('agentFiles', () => {
  it('reproduces the hand-built coder agent exactly', () => {
    const coder = defineKlankAgent({ name: 'coder' });
    expect(agentFiles(coder)).toEqual(onDisk(join(import.meta.dirname, '../agents/coder/agent')));
  });

  it('names a new agent in its spec and instructions', () => {
    const files = agentFiles(defineKlankAgent({ name: 'code-reviewer' }));
    expect(files['lib/spec.ts']).toBe(
      "import { defineKlankAgent } from '../../../../lib/spec';\n\n" +
        '// vmc/klank-code-reviewer points at deepseek/deepseek-v4.1-flash-1017, the cheapest model that does the work well. Its window is 128k.\n' +
        "export default defineKlankAgent({ name: 'code-reviewer', limits: { contextWindowTokens: 128_000 } });\n",
    );
    expect(files['instructions.md']!.split('\n')[0]).toBe(
      'You are `code-reviewer`, a Klank coding agent. People call you over HTTP and MCP, and your owner may message you on Telegram. Klank calls you when work reaches your inbox.',
    );
  });

  it('points a Muse agent at Meta directly, with its full window', () => {
    const files = agentFiles(defineKlankAgent({ name: 'muse' }), 'meta/muse-ember-1.1');
    expect(files['lib/spec.ts']).toBe(
      "import { MUSE_EMBER_1_1 } from '../../../../lib/models';\n" +
        "import { defineKlankAgent } from '../../../../lib/spec';\n\n" +
        "// Calls Meta's API directly with MUSE_API_KEY. Ember's window is 1M.\n" +
        "export default defineKlankAgent({ name: 'muse', model: MUSE_EMBER_1_1, limits: { contextWindowTokens: 1_048_576 } });\n",
    );
  });
});
