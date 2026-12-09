import { defineAgent } from 'eve';
import { agentModel, costUsd } from './models';
import type { KlankAgentSpec } from './spec';

const DAY_MS = 24 * 60 * 60 * 1000;

export function klankAgent(spec: KlankAgentSpec) {
  return defineAgent({
    ...agentModel(spec),
    modelContextWindowTokens: spec.limits.contextWindowTokens,
    limits: {
      sessionUsage: ({ window }) => costUsd(spec.model, window) >= spec.limits.costUsdPerSession,
      sessionTimeoutMs: spec.limits.idleDays * DAY_MS,
    },
  });
}
