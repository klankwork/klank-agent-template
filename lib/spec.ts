/** Lowercase kebab-case, 2 to 30 characters. Names the folder, route, gateway slug, and env suffix. */
export type AgentName = string & { readonly __brand: 'AgentName' };

/**
 * How the agent reaches its model. By default it calls its gateway slug, `vmc/klank-<name>`. A direct
 * model is called with its provider's own key, and the cost cap prices its tokens from `usdPerMTok`,
 * because only the gateway reports a cost.
 */
export type ModelRoute =
  | { readonly via: 'gateway' }
  | {
      readonly via: 'meta';
      readonly id: string;
      readonly reasoning: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
      readonly usdPerMTok: { readonly input: number; readonly cachedInput: number; readonly output: number };
    };

export type KlankAgentSpec = {
  readonly name: AgentName;
  readonly model: ModelRoute;
  readonly limits: {
    /** Gateway-reported model cost a session may spend before it asks a person to continue. */
    readonly costUsdPerSession: number;
    /** Idle days before a session ends. The next message to it starts a new one. */
    readonly idleDays: number;
    /** The real model's window behind the virtual slug. eve can't read it from a `vmc/` slug. */
    readonly contextWindowTokens: number;
  };
};

const NAME = /^[a-z][a-z0-9-]{0,28}[a-z0-9]$/;

const DEFAULT_LIMITS: KlankAgentSpec['limits'] = { costUsdPerSession: 20, idleDays: 7, contextWindowTokens: 200_000 };

/** Parses the literal at module load, so a bad name fails `eve build`, not a live request. */
export function defineKlankAgent(input: {
  name: string;
  model?: ModelRoute;
  limits?: Partial<KlankAgentSpec['limits']>;
}): KlankAgentSpec {
  if (!NAME.test(input.name) || input.name.includes('--')) {
    throw new Error(`agent name "${input.name}" must be lowercase kebab-case, 2 to 30 characters`);
  }
  return { name: input.name as AgentName, model: input.model ?? { via: 'gateway' }, limits: { ...DEFAULT_LIMITS, ...input.limits } };
}

/** Code never names a real model. Point the slug at one with `vercel ai-gateway virtual-models`. */
export function modelSlug(spec: KlankAgentSpec): string {
  return `vmc/klank-${spec.name}`;
}

export type AgentSecret =
  | 'API_TOKEN'
  | 'KLANK_API_KEY'
  | 'KLANK_WEBHOOK_SECRET'
  | 'TELEGRAM_BOT_TOKEN'
  | 'TELEGRAM_WEBHOOK_SECRET'
  | 'TELEGRAM_OWNER_ID';

/** All agents share one Vercel project, so each secret's name carries the agent's. */
export function secretName(spec: KlankAgentSpec, secret: AgentSecret): string {
  return `${secret}_${spec.name.toUpperCase().replaceAll('-', '_')}`;
}

export function optionalSecret(spec: KlankAgentSpec, secret: AgentSecret): string | null {
  return process.env[secretName(spec, secret)]?.trim() || null;
}

export function secret(spec: KlankAgentSpec, name: AgentSecret): string {
  const value = optionalSecret(spec, name);
  if (!value) throw new Error(`${secretName(spec, name)} is not set`);
  return value;
}
