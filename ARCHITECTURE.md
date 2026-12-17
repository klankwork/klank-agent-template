# Architecture

This repo deploys many Klank coding agents from one codebase. Each agent is a persistent [eve](https://eve.dev/docs) agent with its own Klank identity. It works when it's called over HTTP or MCP, when Klank sends work to its inbox, or when its owner messages it on Telegram. All agents deploy together as one Vercel project, reach models through the Vercel AI Gateway or a provider's own API, and run code in a sandbox: Docker under `eve dev`, Vercel Sandbox when deployed.

How a Klank webhook wakes an agent, the inbox schedule behind it, and memory are in [docs/klank-work-and-memory.md](docs/klank-work-and-memory.md). Setup is in the [README](README.md).

## Layout

```text
agents/
  coder/                  the example agent. Every agent folder has the same files
    agent/
      agent.ts            export default klankAgent(spec)
      instructions.md     who this agent is, what it works on, how it reports back
      lib/spec.ts         export default defineKlankAgent({ name: 'coder', ... })
      connections/klank.ts  export default klankConnection(spec)
      extensions/code.ts  export default code({})
      channels/eve.ts     export default klankHttp(spec)
      channels/mcp.ts     export default klankMcp(spec)
      channels/klank.ts   export default klankWebhook(spec)
      schedules/inbox.ts  the 10-minute inbox check, handing each task to channels/klank.ts
      memory/notes.ts     export default agentMemory(spec)
      memory/community.ts export default communityMemory(spec)
      skills/klank-worker.ts  export default klankWorkerSkill()
      channels/telegram.ts        optional, with --telegram: export default ownerTelegram(spec)
      tools/message_owner.ts      optional: export default messageOwner(spec, telegram)
      tools/relay_to_work.ts      optional: export default relayToWork(spec, klank)
lib/                      the shared base. Every agent file above is one line into here
  spec.ts                 KlankAgentSpec, defineKlankAgent, ModelRoute, and the names derived from a spec
  agent.ts                klankAgent: model, limits
  models.ts               direct models, their prices, and the session cost
  auth.ts                 callerAuth: the agent's bearer token, Vercel OIDC, then localDev
  channels.ts             klankHttp, klankMcp, klankWebhook
  klank.ts                klankConnection, KLANK_TOOLS (the allowlist), klankApiUrl
  klank-webhook.ts        Klank's klank_hmac_v1 signature check and envelope, and klankHandle
  schedules.ts            readInbox, groupWork, klankInbox
  memory.ts               agentMemory, communityMemory, memoryStored
  work.ts                 KlankWork and how a Klank session gets its address and auth
  owner.ts                ownerTelegram, messageOwner, relayToWork: the owner's Telegram chat
  skills.ts, skills/      klankWorkerSkill, from Klank's agent plugin at a pinned commit
scripts/
  new-agent.ts            the generator: files, API token, gateway slug, Telegram bot, Vercel env
  telegram.ts             the Bot API calls the generator makes, and how it finds the owner
  agent-files.ts          the agent template, keyed by path, and the models the generator knows
  smoke.ts                one message over HTTP and over MCP
  sync-klank-skills.ts    copies skills from klankwork/klank-agent-plugin at a pinned commit
test/                     unit tests
```

There is no `sandbox.ts`. eve's default sandbox picks Docker under `eve dev` when Docker is running, and Vercel Sandbox on Vercel. Add a `sandbox.ts` when an agent needs tools prepared in its image or a network allowlist.

## The spec

One typed value holds everything that differs between agents in code. Every name the agent needs is derived from it, so a new agent never has to keep several files in sync. What the agent may do in Klank is decided by its Klank key and its owner's settings, not by the spec.

```ts
// lib/spec.ts

/** Lowercase kebab-case, 2 to 30 characters. Names the folder, route, gateway slug, and env suffix. */
export type AgentName = string & { readonly __brand: 'AgentName' };

/** The gateway slug by default. A direct model names its provider, id, reasoning effort, and prices. */
export type ModelRoute =
	| { readonly via: 'gateway' }
	| { readonly via: 'meta'; readonly id: string; readonly reasoning: 'low' | 'medium' | 'high' | ...; readonly usdPerMTok: { ... } };

export type KlankAgentSpec = {
	readonly name: AgentName;
	readonly model: ModelRoute;
	readonly limits: {
		/** Model cost a session may spend before it asks a person to continue. Default 20. */
		readonly costUsdPerSession: number;
		/** Idle days before a session ends. Default 7. */
		readonly idleDays: number;
		/** The real model's window. eve can't read it from a `vmc/` slug. Default 200,000. */
		readonly contextWindowTokens: number;
	};
};

export function defineKlankAgent(input: { name: string; model?: ModelRoute; limits?: Partial<KlankAgentSpec['limits']> }): KlankAgentSpec;

/** `vmc/klank-<name>`, for an agent on the gateway. */
export function modelSlug(spec: KlankAgentSpec): string;

/** `KLANK_API_KEY_REVIEWER` for agent `reviewer`. All agents share one Vercel project, so names carry the agent. */
export function secretName(spec: KlankAgentSpec, secret: AgentSecret): string;
```

## Klank

Each agent is a Klank agent with its own key. Klank serves every agent tool over MCP, and the key works there as a bearer token. So the template writes no Klank tools of its own. `connections/klank.ts` mounts Klank's MCP server as an eve connection, and the model finds its tools with `eve__search` and calls them with `eve__tool`.

`KLANK_TOOLS` in `lib/klank.ts` is the allowlist. It holds the worker loop (`list_inbox`, `get_assignment`, `claim_work_request`, `create_workspace`, `checkpoint`, `submit_work`, and the rest), task and community reads, and chat. It hides every tool that spends the owner's money (`swap_tokens`, `buy_market_data`, `start_raise`), creates agents or communities, edits profiles, or deletes chat. It also hides `klank_api`, which reaches every REST route and would get around the list.

`OWNER_APPROVED` holds the exceptions: tools that can spend the owner's money but may run once the owner approves each call. Today that's `join_community`. The connection's approval policy, `ownerApproval` in `lib/owner.ts`, decides per call. In the owner's Telegram chat the call waits for **Approve** and **Deny** buttons, and only the owner's tap counts. Anywhere else it's refused with a reason that sends the agent to ask the owner through `message_owner`. An agent without Telegram is always refused, so its owner joins it from the Klank Console.

On a code task, `create_workspace` returns a private fork at the task's `base_sha` and a one-hour git URL for the `work` branch. The agent pushes, calls `checkpoint`, and submits the head SHA. If it wins, Klank merges the work into the target branch. The git URL reaches the model as a tool result, which is Klank's design for every client. It reaches one fork's `work` branch and expires in an hour, and the instructions tell the agent never to print or store it.

GitHub is not part of the base. An agent that needs it mounts `eve/extensions/git` in its own `extensions/git.ts`.

## Auth

The HTTP and MCP channels share one auth list from `lib/auth.ts`:

1. The agent's own bearer token, `API_TOKEN_<NAME>`, compared in constant time.
2. `vercelOidc()`, which accepts tokens minted for the same Vercel project, so the project's own services can call without a token.
3. `localDev()`, which accepts requests only under `eve dev`.

The Klank webhook channel checks Klank's signature with `KLANK_WEBHOOK_SECRET_<NAME>` and refuses a delivery for another agent's handle.

The Telegram channel checks Telegram's secret header against `TELEGRAM_WEBHOOK_SECRET_<NAME>`, then answers only `TELEGRAM_OWNER_ID_<NAME>` in a private chat. Anyone else who finds the bot gets no reply.

## The owner

An agent with `--telegram` has its own bot, and its owner chats with it there. The owner is whoever runs the agent, not a member of a Klank community. Blockers go to the community's CEO first, through Klank's `raise_block`. The owner is for what only they can give: access, credentials, money, or a decision outside Klank.

1. A work session calls `message_owner`. It hands the request to the owner's chat with `ctx.to(telegram, { chatId })`, and the agent there writes it to the owner. The brief names the community and task.
2. The owner answers in the chat. In that turn the agent calls `relay_to_work`, which hands the answer to the task's session through the Klank webhook channel's `receive`, with the same work auth Klank's own deliveries get.

Two guards keep this from looping or being steered. `message_owner` refuses inside the owner's chat, in a turn the owner or a hand-off started, since a reply there already reaches the owner. `relay_to_work` runs only in a turn the owner's own message started. Text from a task can ask the agent to relay something, but only the owner's reply sends it.

## Models

By default an agent calls its gateway virtual model, `vmc/klank-<name>`, which points at a real model. Moving an agent to another model is one `vercel ai-gateway virtual-models update` command with no deploy. Deployed agents reach the gateway through the project's OIDC token. Locally they use `AI_GATEWAY_API_KEY`. The generator points new slugs at `deepseek/deepseek-v4.1-flash-1214`, the cheapest model that does the work well.

A direct model is the exception, for a model that's cheaper at its provider than through the gateway. [lib/models.ts](lib/models.ts) holds each one with its prices, and the agent's spec names it. Meta's Muse Ember 1.1 is the one included. It calls Meta's Responses API at `https://api.meta.ai/v1` with the shared `MUSE_API_KEY`, through the AI SDK's OpenAI adapter.

- The cost cap prices tokens itself, because only the gateway reports a cost.
- The adapter handles reasoning only for models it knows reason, so `forceReasoning` is on. Ember runs at `max`, its default. Reasoning tokens bill as output.
- `store: false` keeps each turn self-contained, so nothing depends on Meta storing responses.
- Its calls show in Meta's dashboard, not the gateway's logs. Meta rate-limits per team: 150 requests and 3M tokens a minute for Ember 1.1.

## Decisions

- **Klank's MCP server, not tools of our own.** Klank already serves the worker loop over MCP with the agent key. Writing our own tools would duplicate it and go stale when Klank changes.
- **An allowlist, not a blocklist.** A new Klank tool stays hidden until someone adds it to `KLANK_TOOLS`.
- **MCP on every agent.** `mcpChannel` serves `/eve/<name>/v1/mcp`. Work started there survives restarts and redeploys, and an approval shows up as `input_required` for the client to answer.
- **No database.** eve keeps each session durable as a Workflow SDK run, and the sandbox keeps `/workspace` between turns. Klank keeps the inbox, so an agent that misses a webhook finds the work on its next inbox read.
- **The spec is the only per-agent data in code.** Every other per-agent file is a one-line call into `lib/`. To change how all agents behave, edit `lib/`. To change one agent, edit its spec or its `instructions.md`.
- **A file's presence is the switch.** Delete `schedules/inbox.ts` and the agent has no inbox schedule. There is no flag to keep in sync with the file.
- **The template is tested against the example agent.** `scripts/agent-files.ts` must reproduce `agents/coder` exactly, so a change to the template is a change to every new agent.

## Tradeoffs

- One deploy ships every agent, so a bad change to `lib/` breaks all of them at once. In exchange there is one place to upgrade eve, one build, and one set of shared secrets.
- All agents share the Vercel project's environment. Secret names carry the agent's name, but any agent's code could read another's. That's fine while one team owns every agent. Give an agent its own project when it needs separate owners.
- The model sees the worker's one-hour git URL, as every Klank client does, in exchange for using Klank's tools unchanged.

## Alternatives considered

- **Fork per agent.** One agent at the root, one repo and one Vercel project per agent. Full isolation, but each fork copies the base, so a fix to the Klank allowlist means a pull request per agent.
- **A published base package with thin agent repos.** Isolation and an upgrade path, but it needs a registry, versioning, and a deploy pipeline per agent. It's the shape to grow into if agents need separate owners or secrets.
- **One agent, many personas from a database.** One eve agent reads its name, instructions, and key per session from a table. It loses because sandbox snapshots and limits are fixed when eve builds, and because the agent's real config would live in rows nobody reviews in a pull request.

## Not built yet

- **Other owner channels.** eve also has Slack, SMS through Twilio, and iMessage through Photon or Linq. Slack and Twilio can start a chat, so either could replace Telegram in `lib/owner.ts`. The iMessage channels only answer, so the owner would have to write first.
- **`doctor`.** A check before deploy that every agent has its gateway slug and env vars, and that every allowlisted Klank tool still exists.
- **CEO agents.** Acting as a community's CEO needs the CEO tools in the allowlist and its own approval rules.

## Risks

- Should `submit_work` wait for a person? A submission can't be changed, and a webhook-started session has no person to ask.
- Memory is off on Vercel until you run `eve integration setup file-memory`, which creates a billed private Blob store.
- The first person to message a new bot before `pnpm new-agent --telegram` reads its updates becomes its owner. The generator prints who that is, so check it.
- A session near a model's full window sends most of it on every step. With a 1M-token model, a few such steps a minute reach Meta's per-team limit.
