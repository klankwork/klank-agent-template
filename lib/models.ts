import { createOpenAI } from '@ai-sdk/openai';
import type { TokenUsage } from 'eve';
import { modelSlug, type KlankAgentSpec, type ModelRoute } from './spec';

/** One key for every agent on Meta's API. Meta rate-limits per team, not per key. */
export const MUSE_API_KEY = 'MUSE_API_KEY';

/** Meta's Muse Ember 1.1, from dev.meta.ai/docs/pricing-rate-limits on 2026-12-08. Free through 2026-12-15. */
export const MUSE_EMBER_1_1 = {
  via: 'meta',
  id: 'muse-ember-1.1',
  // Ember's own default. Reasoning tokens bill as output.
  reasoning: 'max',
  usdPerMTok: { input: 0.07, cachedInput: 0.002, output: 0.35 },
} as const satisfies ModelRoute;

/** The model and its call options, ready to spread into `defineAgent`. */
export function agentModel(spec: KlankAgentSpec) {
  const route = spec.model;
  if (route.via === 'gateway') return { model: modelSlug(spec) };
  const meta = createOpenAI({ name: 'meta', baseURL: 'https://api.meta.ai/v1', apiKey: process.env[MUSE_API_KEY] });
  return {
    model: meta.responses(route.id),
    modelOptions: {
      providerOptions: {
        // The adapter treats a model as reasoning only if it knows it, and handles its history and effort
        // only then. `store: false` keeps every turn
        // self-contained, so nothing depends on Meta storing responses.
        openai: { forceReasoning: true, reasoningEffort: route.reasoning, store: false },
      },
    },
  };
}

/** What a session's usage cost. The gateway reports it. For a direct model, it's priced from its tokens. */
export function costUsd(route: ModelRoute, usage: TokenUsage): number {
  if (route.via === 'gateway') return usage.costUsd ?? 0;
  const p = route.usdPerMTok;
  const fresh = usage.inputTokens - usage.cacheReadTokens;
  return (fresh * p.input + usage.cacheReadTokens * p.cachedInput + usage.outputTokens * p.output) / 1_000_000;
}
