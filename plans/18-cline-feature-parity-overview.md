# Plan 18 — Cline feature parity: overview & roadmap

## Problem

A feature audit of Cline (docs.cline.bot full index + `@cline/core@0.2.3` typings +
`@cline/shared` `HubCommandName`) against cline-remote 0.1.x found gaps:

- **One broken/misleading control**: the composer's *Auto-approve tools* checkbox defaults to **on**
  (`Composer.tsx`) — the opposite of Cline's ask-by-default — and only rides on `sessions.create`;
  after creation the value is silently ignored (`sessions.send` has no such field).
- **Missing interaction features**: `ask_question` never reaches the browser (no `askQuestion`
  tool executor is provided, so the tool is not even registered), no image attachments UI
  (protocol/agent plumbing for `userImages` already exists), no steering/queueing while a turn is
  running, no `/compact` or context-usage meter, no checkpoints compare/restore UI (checkpoints are
  created), no session search/fork/export, no agent-teams toggle (`enableAgentTeams: false`
  hard-coded) and no subagent grouping.
- **Missing admin surfaces** although the Hub exposes the commands: customisation toggles
  (`settings.*` / `cline.settings`), MCP management (`mcp.*`), schedules (`schedule.*`), plugins
  (`plugins.*`, `pluginCommands`), connectors (`connector.*`), provider configuration/account
  (`providers.*`, `cline.account.get_current`), local models (`getLocalModelsStatus`,
  `startLocalModelPull`), worktree sessions.
- **No multi-user accounts** (single admin password, no roles).

Each gap gets its own plan below; this file is the index and records the shared infrastructure
they all rely on.

## Shared infrastructure (all plans assume this)

1. **Hub command channel in the agent.** Our agent already resolves the local hub endpoint +
   auth token (`resolveLocalHub` in `hub-runtime.ts`). Add a lazily-created `NodeHubClient`
   (`@cline/core/hub`, `new NodeHubClient({ url, authToken, clientType: "cline-remote-agent" })`,
   `command(name, payload?, sessionId?, options?)`) for Hub-only commands (`mcp.*`, `schedule.*`,
   `plugins.*`, `connector.*`, `providers.*`, `settings.*`, `session.search`, `session.fork`,
   `cline.account.get_current`). Use `ClineCore` methods where they exist: `cline.settings`
   (`list`/`toggle`), `cline.pendingPrompts`, `cline.pluginCommands`, `cline.restore`,
   `cline.compareCheckpoint`, `cline.getAccumulatedUsage`, `cline.readSessionCompactionState`,
   `cline.automation`.
2. **New-RPC recipe**: add the method to `AGENT_RPC` in `packages/protocol/src/rpc.ts` with zod
   `params`/`result` → implement on `AgentRuntime` (`packages/agent/src/runtime.ts`) →
   `ClineHubRuntime` (`hub-runtime.ts`) → store action (`apps/web/src/lib/store.ts`) → UI.
   The server relay needs **no change**: `BROWSER_ALLOWED_METHODS` is derived from `AGENT_RPC`.
   Mutating methods should be audited like the existing ones (relay audit list).
3. **Tests**: colocated vitest (`*.test.ts`) in protocol/agent/web; protocol schemas get fixture
   cases in `packages/protocol/src/test/fixtures.ts` + `rpc.test.ts`; agent logic gets
   `hub-runtime.test.ts` cases with the fake ClineCore harness; interactive UI is covered by pure
   helper tests + manual verification (same convention as plans 14–17).
4. **README** keeps the "Limitations & roadmap" list honest as each plan lands.

## Plans (implementation order; each is self-contained)

| # | Plan | Gap | Phase |
|---|---|---|---|
| 19 | [Auto-approve posture & tool-policy sync](./19-auto-approve-policy-sync.md) | Alteration: default off, mid-session changes | 1 |
| 20 | [`ask_question` → browser prompt](./20-ask-question.md) | Human-in-the-loop tool | 1 |
| 21 | [Composer image attachments](./21-image-attachments.md) | Vision input | 1 |
| 22 | [Session search](./22-session-search.md) | Find sessions by content | 1 |
| 23 | [Checkpoint compare & restore](./23-checkpoint-restore.md) | Checkpoints UI | 1 |
| 24 | [Steering & queued prompts](./24-steer-queue.md) | Message while turn runs | 1 |
| 25 | [Context usage & compaction](./25-context-compaction.md) | Context meter, `/compact` | 1 |
| 26 | [Customisation panel](./26-customisation-panel.md) | Skills/rules/workflows/tools/plugins/MCP toggles | 2 |
| 27 | [MCP server management](./27-mcp-management.md) | MCP CRUD + OAuth | 2 |
| 28 | [Schedules (cron) management](./28-schedules.md) | Scheduled agents | 2 |
| 29 | [Session fork, export & edit](./29-fork-export.md) | Fork, HTML export, prompt edit | 2 |
| 30 | [Agent teams & subagent controls](./30-teams-subagents.md) | Teams toggle, subagent grouping | 2 |
| 31 | [Advanced session options & per-mode models](./31-session-options.md) | systemPrompt/maxIterations UI, Plan/Act model prefs | 2 |
| 32 | [Plugins & plugin slash commands](./32-plugins.md) | Plugin status/reload + commands | 2 |
| 33 | [Web Push notifications](./33-web-push-notifications.md) | Approvals/completions off-tab | 3 |
| 34 | [Connectors management](./34-connectors.md) | Telegram/Slack/Discord/… | 3 |
| 35 | [Provider configuration & account](./35-provider-config.md) | Add/edit providers, account status | 3 |
| 36 | [Local models manager](./36-local-models.md) | Ollama / LM Studio | 3 |
| 37 | [Multi-user accounts & roles](./37-multi-user.md) | Users, roles, audit actors | 3 |
| 38 | [Worktree sessions](./38-worktrees.md) | `--worktree` equivalent | 3 |

## Explicitly out of scope (not web-app features)

- **ACP / headless JSON / stdin piping / CLI chaining / GitHub Actions** — CLI automation surfaces.
- **Cline Cloud Agents, Kanban, Cline API, SDK programmatic agents** — different products.
- **IDE extension integrations** (editor context menu, terminal/git selection context, Jupyter
  cell actions, multi-root workspaces, Generate Commit Message) — require an editor host.
- **Desktop-only**: voice input, web search toggle, Claude Code/Codex import, SSH remote.
- **Enterprise**: SSO, remote provider configuration, prompt storage, OpenTelemetry export.
- `/newtask`, `/smol`, `/newrule`, `/reportbug` — VS Code host commands (not in `@cline/core`);
  `/compact` is covered by plan 25, `/newrule`-style authoring by plan 26.
- `.clineignore` enforcement — machine-side hook configuration (documented in Cline docs).

## Trade-offs / notes

- Every new RPC is allow-listed and zod-validated like the existing 17; nothing new is exposed to
  the browser beyond what the admin password already grants (remote code execution on the Cline
  machine). Plans that widen that surface (providers, MCP, connectors, plugins) keep secrets on
  the Cline machine and never persist them on the relay server.
- Feature flags/older hubs: each plan degrades with a clear "not supported by this hub/version"
  error instead of a silent no-op.
