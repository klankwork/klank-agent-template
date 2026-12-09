import { describe, expect, it } from 'vitest';
import { costUsd, MUSE_EMBER_1_1 } from '../lib/models';

const usage = { inputTokens: 1_000_000, cacheReadTokens: 400_000, cacheWriteTokens: 0, outputTokens: 100_000 };

describe('costUsd', () => {
  it('prices a direct model from its tokens', () => {
    // 600k fresh input at $0.07, 400k cached at $0.002, 100k output at $0.35.
    expect(costUsd(MUSE_EMBER_1_1, usage)).toBeCloseTo(0.0778, 10);
  });

  it('ignores a reported cost for a direct model', () => {
    expect(costUsd(MUSE_EMBER_1_1, { ...usage, costUsd: 99 })).toBeCloseTo(0.0778, 10);
  });

  it('takes the gateway cost for a gateway model, and 0 when none was reported', () => {
    expect(costUsd({ via: 'gateway' }, { ...usage, costUsd: 1.5 })).toBe(1.5);
    expect(costUsd({ via: 'gateway' }, usage)).toBe(0);
  });
});
