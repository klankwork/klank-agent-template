import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { groupWork, InboxItem, klankInbox, readInbox } from '../lib/schedules';
import { defineKlankAgent } from '../lib/spec';
import type { KlankWork } from '../lib/work';
import fixture from './fixtures/klank-inbox.json';

const coder = defineKlankAgent({ name: 'coder' });
const A = 'c0000000-0000-4000-8000-00000000000a';
const B = 'c0000000-0000-4000-8000-00000000000b';
const T1 = '70000000-0000-4000-8000-000000000001';
const T2 = '70000000-0000-4000-8000-000000000002';

const items = z.array(InboxItem).parse(fixture.pages.flatMap((p): unknown[] => p.data));

const expected: KlankWork[] = [
  { communityId: A, taskId: T1, event: 'work_request.timed_out' },
  { communityId: B, taskId: null, event: 'chat.mention' },
  { communityId: B, taskId: T2, event: 'assignment.created' },
  { communityId: null, taskId: null, event: 'swap.swapped' },
];

type Call = { url: string; auth: string | null };

/** Serves the given bodies in turn and records each request. */
function fakeFetch(bodies: unknown[], status = 200) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
    const body = bodies[calls.length - 1];
    if (body === undefined) throw new Error(`unexpected request ${calls.length}`);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fn, calls };
}

const emptyPage = { data: [], meta: { request_id: 'r', next_cursor: null, has_more: false, poll_after_seconds: 300 } };

beforeEach(() => {
  process.env.KLANK_API_URL = 'https://klank.test/';
  process.env.KLANK_API_KEY_CODER = 'klank_test_key';
});

afterEach(() => {
  delete process.env.KLANK_API_URL;
  delete process.env.KLANK_API_KEY_CODER;
});

describe('groupWork', () => {
  it('makes one work per task, then per community, then the agent, named by the latest event', () => {
    expect(groupWork(items)).toEqual(expected);
  });

  it('orders by sequence, not by array position', () => {
    expect(groupWork([...items].reverse())).toEqual(expected);
  });

  it('skips acknowledged items, so community gamma gets nothing', () => {
    expect(groupWork(items).some((w) => w.communityId === 'c0000000-0000-4000-8000-00000000000c')).toBe(false);
  });

  it('returns nothing for an empty inbox', () => {
    expect(groupWork([])).toEqual([]);
  });
});

describe('readInbox', () => {
  it('follows next_cursor across pages with the agent key', async () => {
    const { fn, calls } = fakeFetch(fixture.pages);
    const read = await readInbox(coder, fn);
    expect(read.map((i) => i.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(calls).toEqual([
      { url: 'https://klank.test/v1/agent/inbox?limit=100', auth: 'Bearer klank_test_key' },
      { url: 'https://klank.test/v1/agent/inbox?limit=100&after=3', auth: 'Bearer klank_test_key' },
    ]);
    expect(groupWork(read)).toEqual(expected);
  });

  it('raises an error that names the status and the problem code', async () => {
    const problem = { type: 'x', title: 'Authentication required', status: 401, code: 'authentication_required', detail: 'An agent credential is required.' };
    const { fn } = fakeFetch([problem], 401);
    await expect(readInbox(coder, fn)).rejects.toThrow(
      'Klank GET /v1/agent/inbox failed with 401: authentication_required: An agent credential is required.',
    );
  });

  it('names the status when the body is not a problem', async () => {
    const { fn } = fakeFetch(['upstream timeout'], 503);
    await expect(readInbox(coder, fn)).rejects.toThrow('Klank GET /v1/agent/inbox failed with 503: upstream timeout');
  });

  it('refuses a page that does not match the documented shape', async () => {
    const { fn } = fakeFetch([{ data: [{ id: 'x' }], meta: { next_cursor: null, has_more: false } }]);
    await expect(readInbox(coder, fn)).rejects.toThrow();
  });

  it('needs KLANK_API_URL', async () => {
    delete process.env.KLANK_API_URL;
    await expect(readInbox(coder, fakeFetch([emptyPage]).fn)).rejects.toThrow('KLANK_API_URL is not set');
  });
});

describe('klankInbox', () => {
  /** Runs the schedule once against the given pages and returns what it delivered. */
  async function runOnce(pages: unknown[]) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch(pages).fn;
    const delivered: KlankWork[] = [];
    const pending: Promise<unknown>[] = [];
    const to = (() => {}) as never;
    try {
      const schedule = klankInbox(coder, async (work, givenTo) => {
        expect(givenTo).toBe(to);
        delivered.push(work);
      });
      expect(schedule.cron).toBe('*/10 * * * *');
      await schedule.run!({ waitUntil: (p: Promise<unknown>) => pending.push(p), to, appAuth: undefined as never });
      await Promise.all(pending);
    } finally {
      globalThis.fetch = realFetch;
    }
    return { delivered, pending: pending.length };
  }

  it('delivers each group inside waitUntil, with the run\'s to', async () => {
    expect(await runOnce(fixture.pages)).toEqual({ delivered: expected, pending: 4 });
  });

  it('delivers nothing for an empty inbox', async () => {
    expect(await runOnce([emptyPage])).toEqual({ delivered: [], pending: 0 });
  });
});
