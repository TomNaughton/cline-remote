# Plan 32 — Plugins & plugin slash commands

## Problem

Cline plugins package tools, hooks, rules, events, MCP servers and slash commands. The CLI installs
them (`cline plugin install <npm|git|local>`), the Hub reports their lifecycle
(`plugins.list | status | reload` → `PluginStatusRecord[]`) and reloads them without restarting
(`cline hub plugins --reload <name>`). Core exposes plugin slash commands via
`cline.pluginCommands.list({ workspacePath, sessionId? })` → `{ status: "ready" | "error",
commands: [{ name, description? }], error? }` and `run({ …, prompt })` → `{ reply?,
submitPrompt? }`. The web app shows none of this: plugin commands never appear in the `/` palette,
failed plugins are invisible, and `StartSessionResult.pluginIssues` (plugins a session asked for
but can't have) is dropped on the floor.

## Groundwork verified in `@cline/core@0.2.3`

- `PluginCommandsApi` (`PluginCommandTarget { workspacePath, sessionId? }`): `list`, `run`;
  `PluginCommandResult { reply?, submitPrompt? }` — `submitPrompt` is a prompt the command wants
  submitted as the next user turn; `reply` is a direct answer.
- `StartSessionResult.pluginIssues?: SessionPluginIssue[]` — should be shown to the user.
- Hub commands: `plugins.list`, `plugins.status`, `plugins.reload { name? }` (via `NodeHubClient`,
  shared hub client plan 18); plugin status record lifecycle: `loading` → ready/error etc.
- Plugin install (`cline plugin install`) is deliberately **not** exposed from the web in this
  plan (installing third-party code from a web UI is a bigger trust step; keep it in the CLI).

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`:
  - `PluginStatusViewSchema { name, status: "loading" | "ready" | "error" | "disabled" | string,
    error?: string, path?: string }` (map loosely from `PluginStatusRecord`);
  - `PluginCommandViewSchema { name, description? }`;
  - `SessionSummarySchema` unchanged.
- `rpc.ts`:
  - `plugins.list {}` → `{ plugins: PluginStatusView[] }`;
  - `plugins.reload { name?: string }` → `{ plugins: PluginStatusView[] }`;
  - `plugins.commands { workspaceRoot, sessionId?: string }` → `{ status: "ready" | "error",
    commands: PluginCommandView[], error?: string }`;
  - `plugins.runCommand { workspaceRoot, sessionId?: string, prompt: string }` → `{ reply?:
    string, submitPrompt?: string }`.
- `sessions.create` result: add optional `pluginIssues: Array<{ plugin: string; reason: string }>`
  (pass-through of `StartSessionResult.pluginIssues`).

### Agent (`packages/agent`)

- `plugins.ts` (new): `plugins.list`/`plugins.reload` through `nodeHub.command("plugins.list" |
  "plugins.reload", …)` mapping `PluginStatusRecord` → view.
- `hub-runtime.ts`:
  - `pluginCommands(workspaceRoot, sessionId?)` → `cline.pluginCommands.list(...)`;
  - `runPluginCommand(...)` → `cline.pluginCommands.run(...)`;
  - `startSession`: include `pluginIssues` (mapped from `startResult.pluginIssues`) in the
    `sessions.create` result.

### Web (`apps/web`)

- `Composer.tsx` `/` palette: after skills/workflows, append plugin commands from
  `plugins.commands` (cached per machine + workspace like `workspaceCommands`; kind badge
  `plugin`). On picking one and sending:
  - call `plugins.runCommand` with the prompt;
  - `reply` → show as a system notice / toast in the chat;
  - `submitPrompt` → immediately `send()` that prompt as the next turn (single level; the runtime
    owns the command semantics);
  - neither → nothing sent (already handled).
- `lib/store.ts`: `pluginCommandsState` cache + `loadPluginCommands(machineId, workspaceRoot)`,
  `runPluginCommand(...)`; on `sessions.create` result, toast `pluginIssues` (warning level:
  "Plugin X is unavailable: …").
- Customisation panel (plan 26) → **Plugins** tab gets a status list: name, status badge,
  error text, **Reload** button (all or per name) — the plan 26 snapshot rows remain for
  enable/disable; this adds the lifecycle view. (If plan 26 is not implemented yet, add a small
  `PluginsDialog` instead; keep the same store actions.)

## Tests

- `packages/agent/src/plugins.test.ts`: status mapping; `runPluginCommand` result mapping.
- `packages/agent/src/hub-runtime.test.ts`: `sessions.create` passes `pluginIssues` through.
- `apps/web/src/lib/mention.test.ts` (or a new `palette.test.ts`): merged slash palette ordering
  and filtering with plugin commands.
- Manual: install a sample plugin on the machine via CLI, see its command in `/`, run it and see
  the reply/submitted prompt; reload after editing the plugin.

## Trade-offs / notes

- Installation remains CLI-only in this plan (documented in README); status/reload/commands are
  read-mostly and safe to expose remotely.
- `submitPrompt` is executed as a normal turn, so slash-command resolution and mode switches apply
  as usual.
- Failed plugins are already isolated by the hub (one broken plugin doesn't stop sessions); the
  UI surfaces their error instead of hiding it.
