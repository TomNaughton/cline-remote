# Plan 27 — MCP server management

## Problem

MCP servers (local STDIO + remote HTTP/SSE, OAuth, enable/disable, inspect/install) are managed in
Cline via `cline mcp` and the IDE panel. Our web app has no MCP surface: servers configured on the
machine run inside sessions and their tool approvals reach the browser, but users cannot list,
add, edit, disable, delete, inspect or authorize servers remotely. The Hub exposes all of it:
`mcp.servers.list | upsert | set_disabled | delete | inspect | install`,
`mcp.settings.ensure`, `mcp.oauth.start | next | cancel`.

## Groundwork verified in `@cline/core@0.2.3`

- Hub commands + results: `McpServersResponse`, `McpServerInspection`, `McpServerConfigInput`;
  `mcp.servers.install` returns `{ name, status: "installed", transport, warnings }`.
- `createHubMcpApi(client)` from `@cline/core/hub` wraps them: `list()`, `upsert(input)`,
  `setDisabled(name, disabled)`, `delete(name)`, `ensureSettings()`, `inspect(name)`,
  `install(args)`, `authorize(name, { openUrl, signal })` (OAuth flow, browser URL surfaced via
  `openUrl`).
- OAuth primitives: `mcp.oauth.start { name, loginId }` → `{ loginId }`, `mcp.oauth.next
  { loginId }` → `HubMcpOAuthSnapshot`, `mcp.oauth.cancel { loginId, reason: "user" | "disconnected" }`.
- Settings file on the machine: `~/.cline/data/settings/cline_mcp_settings.json`
  (`CLINE_MCP_SETTINGS_PATH` override).

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`: `McpServerViewSchema { name, disabled, transport: { type: "stdio", command, args?,
  cwd?, envKeys?: string[] } | { type: "sse" | "streamableHttp", url, headerKeys?: string[] },
  autoApprove?: string[], status?: "ok" | "error" | "unknown", error?: string }` — **secrets
  (`env` values, header values) are never returned**, only key names.
- `rpc.ts`:
  - `mcp.list {}` → `{ servers: McpServerView[]; settingsPath?: string }`;
  - `mcp.upsert { server: McpServerInputSchema }` → `{ servers }`;
  - `mcp.setDisabled { name, disabled }` → `{ servers }`;
  - `mcp.delete { name }` → `{ servers }`;
  - `mcp.inspect { name }` → `{ inspection: z.unknown() }` (bounded JSON of `McpServerInspection`);
  - `mcp.install { args: string[] }` → `{ name, transport, warnings }`;
  - `mcp.oauthStart { name }` → `{ loginId, url? }`;
  - `mcp.oauthNext { loginId }` → `{ snapshot: z.unknown(), done: boolean }`;
  - `mcp.oauthCancel { loginId }` → `{ cancelled: boolean }`;

### Agent (`packages/agent`)

- New `mcp.ts` module wrapping `createHubMcpApi(nodeHub.client)` (shared hub client, plan 18);
  mapping layer `toMcpServerView(response)` strips env/header values into key lists.
- OAuth: `oauthStart` runs `authorize(name, { openUrl: async (url) => capturedUrl = url, signal })`
  in the background; returns `{ loginId, url }` once `openUrl` fires; `oauthNext` polls the
  snapshot state; `oauthCancel` aborts the AbortController. Timeout (5 min) auto-cancels as
  `"disconnected"`.
- Request-mode timeouts: `mcp.inspect`/`mcp.install` 60 s; others 30 s.

### Web (`apps/web`)

- `components/McpDialog.tsx` (new; opened from the Customisation panel's MCP tab or a sidebar
  menu entry):
  - server list rows: name, transport badge (stdio/HTTP/SSE), status dot, enable/disable switch,
    autoApprove count, **Inspect** (dialog with tools/resources listing), **Edit**, **Delete**
    (confirm);
  - **Add server** form: name; transport select; stdio → command + args (one per line) + env
    key/value pairs; remote → URL + transport (`streamableHttp` default, `sse` legacy) + headers;
    autoApprove list (tool names); on save `mcp.upsert`;
  - remote servers get an **Authorize OAuth** button when inspection indicates OAuth is required:
    opens the returned URL in a new tab, polls `mcp.oauthNext` every 2 s until `done`, shows
    success/failure, offers Cancel;
  - "Edit" re-opens the form pre-filled (secret values shown as empty inputs with a "unchanged"
    hint — leaving them blank keeps the stored value; `upsert` accepts the partial shape? if not,
    the form requires re-entry and says so).
- `lib/store.ts`: `mcpByMachine` cache + actions (`loadMcp`, `upsertMcp`, `setMcpDisabled`,
  `deleteMcp`, `inspectMcp`, `startMcpOAuth`, `pollMcpOAuth`).

## Tests

- `packages/agent/src/mcp-module.test.ts`: view mapping strips secrets into `envKeys`/`headerKeys`;
  OAuth flow with a fake `authorize` (openUrl captured, cancel path, timeout).
- `packages/protocol/src/rpc.test.ts`: schemas (reject missing transport fields).
- Manual: add a stdio server (e.g. `npx -y @modelcontextprotocol/server-filesystem .`), see it
  appear in a new session's tool calls and approvals; disable → absent from new sessions.

## Trade-offs / notes

- Secret round-trip: responses never carry env/header **values** — only key names. Editing a server
  requires re-entering secrets unless the hub accepts a merge (verify `McpServerConfigInput`
  semantics; if it replaces, the UI says "re-enter secrets").
- Adding an MCP server is remote code execution on the Cline machine (stdio servers spawn
  processes) — within the single-admin trust model, but call it out in the dialog copy.
- `mcp.servers.install` (registry installer) is exposed as the Add form's "Quick add" fallback;
  the raw `args` flow mirrors `cline mcp add`.
