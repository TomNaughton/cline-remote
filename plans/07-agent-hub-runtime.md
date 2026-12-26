# Step 07 — Real Cline integration (`ClineHubRuntime`, WS client, CLI)

Maps to master plan §5 step 7 · Depends on: 05, 06 · Unblocks: 10–11.

## Goal

Implement the real `AgentRuntime` on top of `@cline/core` — attach to (or spawn) the local Cline **Hub** daemon, create driven sessions with the `requestToolApproval` capability, normalize events — plus the outbound WebSocket client with reconnect, the `runAgent` composition root and the `cline-remote-agent` CLI/bin. After this step, a real Cline machine can be controlled from the browser UI (step 09) or the smoke harness.

## Files

```
packages/agent/src/
├─ hub-runtime.ts       ClineHubRuntime implements AgentRuntime   (the only file importing @cline/core runtime APIs)
├─ connection.ts        AgentConnectionClient (ws client, reconnect, heartbeat, rpc dispatch)
├─ index.ts             runAgent(config, deps?)
├─ cli.ts               #!/usr/bin/env node — parseArgs → runAgent
└─ hub-runtime.test.ts, connection.test.ts, run-agent.test.ts
```

Reference implementation to mirror: `cline/cline` → `apps/cline-hub/src/server/{hub.ts,sessions.ts,providers.ts,agent-events.ts}`.

## `hub-runtime.ts` — `ClineHubRuntime.create`

```ts
export interface ClineHubRuntimeOptions {
  workspaceRoot: string;
  dataDir?: string;                  // sets process.env.CLINE_DATA_DIR BEFORE ensureDetachedHubServer()
  hubOverride?: { url: string; authToken: string };
  spawnHub: boolean;                 // false → try discover existing hub only (ensureDetachedHubServer would spawn)
  displayName: string;
  logger: AgentLogger;
}
export class ClineHubRuntime implements AgentRuntime {
  static async create(opts: ClineHubRuntimeOptions): Promise<ClineHubRuntime>;
  ...
}
```

Sequence (order matters):

1. If `opts.dataDir` → `process.env.CLINE_DATA_DIR = opts.dataDir` (hub daemon is spawned as a child process and inherits env).
2. Resolve hub endpoint: `opts.hubOverride` → use as-is; else `await ensureDetachedHubServer(opts.workspaceRoot)` → `{ url, authToken }`. With `spawnHub: false`, first try discovery only (`resolveLocalHub`-style helper from `@cline/core/hub` discovery exports); if none found → throw `HubUnavailableError` (agent CLI then exits with a clear message: run `cline hub ensure`).
3. `this.cline = await ClineCore.create({ clientName: "cline-remote-agent", backendMode: "hub", capabilities: { requestToolApproval: (req) => this.approvalHandler(req) }, hub: { endpoint: url, authToken, clientType: "cline-remote-agent", displayName: opts.displayName, workspaceRoot: opts.workspaceRoot } })`.
4. `this.cline.subscribe((event) => { const n = normalizeCoreSessionEvent(event); if (n) this.emit(n); })`.
5. `this.uiClient = new HubUIClient({ address: url, authToken, clientType: "cline-remote-agent", displayName }); await this.uiClient.connect();` then `subscribeUI({ onNotify: p => emit notice, onClientRegistered, onClientDisconnected, onSessionCreated/onSessionUpdated → emit session.status-ish refreshes })` — bookkeeping only; the UI list refreshes on demand via `sessions.list`.
6. `this.providerSettings = new ProviderSettingsManager()` (from `@cline/core`) for `providers.catalog`, `providers.models` and "last used" defaults — same source `apps/cline-hub/src/server/providers.ts` uses.
7. `info = { hubUrl: url, coreVersion, clineVersion?, healthy: true, workspaces: [workspaceRoot] }` (`CORE_BUILD_VERSION` from `@cline/core`).

`dispose()`: `uiClient.close()`, `cline.dispose()`, do **not** stop the hub daemon (it is shared with the user's CLI/desktop).

### Method → Cline mapping

| `AgentRuntime` method | `@cline/core` call |
|---|---|
| `listSessions(limit)` | `uiClient.listSessions(limit ?? 50)` (or `cline.listHistory`) → map to `SessionSummary` (id, title from metadata/`title`, status, provider/model from metadata, workspaceRoot, updatedAt, usage) |
| `getSession(id)` | `cline.get(id)` → `SessionSummary` |
| `readMessages(id)` | `cline.listHistory`/session messages API → `mapHistoryToChatMessages` |
| `startSession(params, ctx)` | `cline.start(buildSessionStartInput(params, { workspaceRoot, teamName: "cline-remote" }))` → `{ sessionId }`; then `void cline.send({ sessionId, prompt, mode: params.mode })` (turn runs; events stream). Errors → reject start or emit `turn.error` + `notice` |
| `sendMessage({sessionId, prompt, mode, userImages})` | `await cline.send({ sessionId, prompt, mode, userImages })` (resolves at turn end; caller treats as dispatch) |
| `abort(id)` | `await cline.abort(id)` |
| `stopSession(id)` | `await cline.stop(id)` |
| `deleteSession(id)` | `await cline.delete(id)` → boolean |
| `updateSessionMetadata(id, metadata)` | `await cline.update(id, { metadata: { ...existing, ...metadata } })` |
| `providerCatalog()` / `providerModels(id)` / `lastUsed` | `providerSettings.getLastUsedProviderSettings()` + provider catalog loader (port of `providers.ts`) |
| `setApprovalHandler(fn)` | stored; invoked by the `capabilities.requestToolApproval` closure; wrapped so exceptions/absence resolve `{approved:false, reason:"No approver configured."}` |

Event normalization is delegated to step 06's `normalizeCoreSessionEvent`; `ClineHubRuntime` only adds `seq` numbering (per session, monotonic, starting at 1) when emitting so the agent connection can attach `seq` on `session.event` frames.

## `connection.ts` — `AgentConnectionClient`

```ts
export class AgentConnectionClient {
  constructor(cfg: { server: string; token: string; insecure: boolean; logger: AgentLogger;
                     heartbeatMs?: number /*20s*/; livenessMs?: number /*60s*/; backoff?: { minMs: number; maxMs: number } }, deps?);
  connect(): Promise<void>;                       // resolves after `welcome`
  get connected(): boolean;
  send(frame: AgentToServerFrame): boolean;       // false when socket not open
  onRpc(handler: (method: AgentRpcMethod, params: unknown) => Promise<unknown>): void;
  onFrame(handler: (frame: ServerToAgentFrame) => void): void;   // approval.response, ping, bye
  onDisconnect(handler: (reason: string) => void): void;
  start(): void;                                  // connect + auto-reconnect loop (never throws)
  stop(): Promise<void>;                          // send bye if open, close, no reconnect
}
```

Behaviour:
- URL normalization `http→ws`, `https→wss`; connect to `${origin}/ws/agent` with `Authorization: Bearer <token>` (header only for the real agent; `?token=` is only for manual testing).
- Handshake: on open send `hello` (from `runtime.info` + `os.hostname()`, `process.platform`, `process.arch`, package version); wait `welcome` up to 10 s; mismatch → stop with exit code 3.
- Heartbeat: `heartbeat {ts}` every 20 s; no inbound frame for 60 s → `terminate()` + reconnect.
- Reconnect: exponential backoff `minMs * 2^n` capped at `maxMs`, ±20% jitter, reset on successful `welcome`. Close codes `4403` (revoked) / `4400` (protocol mismatch) → **no reconnect**, log actionable error, exit (4 / 3).
- RPC dispatch: `rpc {id, method, params}` → `validateRpcParams` → runtime method (or shell handlers `hub.status`, `approvals.pending`) → `rpc.reply {id, ok:true, result}`; `ProtocolError` → `{ok:false, error:{code, message}}`; unknown method → `unknown_method`.
- `sessions.send` (dispatch mode): reply `{accepted:true}` immediately after starting the work; turn outcome arrives via `session.event`s; failure to start → `{ok:false,...}`.
- On disconnect: `broker.cancelAll("Agent disconnected from relay.")`.

## `index.ts` — `runAgent`

```ts
export interface RunAgentDeps { createRuntime?: (cfg: AgentConfig) => Promise<AgentRuntime>; signal?: AbortSignal; }
export async function runAgent(config: AgentConfig, deps?: RunAgentDeps): Promise<void>;
```

Composition (the only place that wires pieces):
1. `runtime = await (deps.createRuntime ?? ClineHubRuntime.create)(config)`.
2. `broker = new ApprovalBroker(send, { timeoutMs: config.approvalTimeoutMs, isConnected: () => conn.connected })`; `runtime.setApprovalHandler(req => broker.request(req))`; `runtime.subscribe(e => conn.send({t:"session.event", sessionId: e.sessionId, seq: nextSeq(e.sessionId), event: e.event}))`.
3. `conn = new AgentConnectionClient(...)`; `onRpc` → method table (shell: `hub.status` → `runtime.info`, `approvals.pending` → `broker.pending()`, plus every `runtime.*` mapping); `onFrame`: `approval.response` → `broker.resolve(...)`, `ping` → `pong`, `bye` → stop.
4. `await conn.start()`; on SIGINT/SIGTERM/`signal` → `conn.stop()` → `broker.cancelAll("Agent shutting down.")` → `runtime.dispose()`.

## `cli.ts` + `package.json`

- Shebang `#!/usr/bin/env node`; `parseArgs` from `node:util`.
- Flags: `--server`, `--token`, `--name`, `--workspace`, `--data-dir`, `--hub-url`, `--hub-token`, `--no-spawn-hub`, `--approval-timeout-ms`, `--insecure`, `--log-level`, `--help`, `--version`.
- Env fallbacks: `CLINE_REMOTE_SERVER`, `CLINE_REMOTE_TOKEN`, `CLINE_REMOTE_NAME`, `CLINE_REMOTE_WORKSPACE`, `CLINE_DATA_DIR`, `CLINE_REMOTE_LOG_LEVEL`.
- Exit codes: `0` clean, `1` unexpected, `2` bad config, `3` protocol mismatch, `4` token revoked, `5` hub unavailable.
- `package.json`: `bin` → `dist/cli.js`, `files: ["dist"]`, `engines.node >= 22`, `@cline/core` as a real dependency (so `npx cline-remote-agent` works standalone).

## Tests

- `hub-runtime.test.ts` (vi.mock of `ClineCore.create` / `ensureDetachedHubServer`): create sequence, `CLINE_DATA_DIR` set before hub spawn, capability handler wired, `dispose` does not stop the hub, `startSession` input, `readMessages` mapping.
- `connection.test.ts` (fake socket + fake timers): handshake, heartbeat/liveness, backoff sequence, rpc dispatch for a shell method and for `sessions.send`, unknown method, `4403`/`4400` → stop without reconnect, `1006`/`4409` → reconnect.
- `run-agent.test.ts`: `FakeRuntime` + in-process server from step 05 → RPC table end-to-end (`sessions.create` → events → approval → `turn.done`).

## Manual verification (real Cline)

1. Ensure Cline credentials exist on this machine (`cline auth …`, or point `--data-dir` at a dir that has them).
2. Start the server, then run `node packages/agent/dist/cli.js --server http://localhost:8080 --token crp_… --workspace C:\path\to\repo`.
3. Logs show hub spawn/attach + `welcome`; `cline hub status` shows the hub.
4. From a WS client (or the step-09 UI): `sessions.create` with a real provider/model → deltas stream, tool card appears, **the approval prompt arrives in the browser, not the terminal**; approve → tool runs; `abort` stops the turn; the session appears in `cline history`.

## Definition of done

- `npm run build -w cline-remote-agent` emits `dist/cli.js` (with shebang); `node packages/agent/dist/cli.js --help` works.
- Agent unit tests green; `npm run smoke` still green.
- Real-Cline manual verification (at least create → stream → approve → `turn.done`) passes.

