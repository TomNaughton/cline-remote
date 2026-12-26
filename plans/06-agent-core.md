# Step 06 — Agent core (runtime interface, normalizer, transcript, approvals)

Maps to master plan §5 step 6 · Depends on: 02 · Unblocks: 07.

## Goal

Build every agent module that does **not** talk to Cline itself, behind a narrow `AgentRuntime` interface so they are fully unit-testable with a fake runtime: config resolution, event normalization (`CoreSessionEvent`/`AgentEvent` → `ChatEvent`), transcript mapping, session-start input builder, approval broker, logger.

## Files

```
packages/agent/src/
├─ config.ts        resolveAgentConfig
├─ logger.ts
├─ runtime.ts       AgentRuntime interface + NormalizedSessionEvent
├─ event-normalizer.ts
├─ transcript.ts
├─ session-input.ts
├─ approval-broker.ts
└─ *.test.ts (+ test/fake-runtime.ts, test/fixtures.ts)
```

## `runtime.ts` — the seam

```ts
export interface NormalizedSessionEvent { sessionId: string; event: ChatEvent }
export interface AgentRuntimeInfo { hubUrl?: string; coreVersion?: string; clineVersion?: string; healthy: boolean; workspaces: string[] }

export interface AgentRuntime {
  readonly info: AgentRuntimeInfo;
  connect(): Promise<void>;
  subscribe(listener: (e: NormalizedSessionEvent) => void): () => void;
  dispose(): Promise<void>;
  // RPC backing methods (1:1 with AGENT_RPC, except hub.status/approvals.pending handled by the agent shell)
  listSessions(limit?: number): Promise<SessionSummary[]>;
  getSession(sessionId: string): Promise<SessionSummary | undefined>;
  readMessages(sessionId: string): Promise<ChatMessage[]>;
  startSession(params: StartSessionParams, ctx: { notify: (text: string) => void }): Promise<{ sessionId: string }>;
  sendMessage(params: SendParams): Promise<void>;
  abort(sessionId: string): Promise<void>;
  stopSession(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<boolean>;
  updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void>;
  providerCatalog(): Promise<{ providers: ProviderCatalogItem[]; lastUsed?: { providerId?: string; modelId?: string } }>;
  providerModels(providerId: string): Promise<ProviderModelView[]>;
  setApprovalHandler(handler: (req: ToolApprovalRequest) => Promise<ToolApprovalResult>): void;
}
```

`ToolApprovalRequest`/`ToolApprovalResult` are imported **as types** from `@cline/shared` (transitive dep of `@cline/core`; add it explicitly to `packages/agent/package.json` if TS cannot resolve it).

## `config.ts`

```ts
export interface AgentConfig {
  server: string;          // --server / CLINE_REMOTE_SERVER, required, http(s):// or ws(s):// → normalized to ws(s)
  token: string;           // --token / CLINE_REMOTE_TOKEN, required
  name?: string;           // --name / CLINE_REMOTE_NAME / os.hostname()
  workspaceRoot: string;   // --workspace / CLINE_REMOTE_WORKSPACE / process.cwd(), resolved absolute
  dataDir?: string;        // --data-dir / CLINE_DATA_DIR (sets process.env.CLINE_DATA_DIR before hub spawn)
  hubOverride?: { url: string; authToken: string };  // --hub-url + --hub-token (attach mode)
  spawnHub: boolean;       // default true; --no-spawn-hub → require existing hub
  approvalTimeoutMs: number; // --approval-timeout-ms / default 600_000
  reconnect: { minMs: 1000; maxMs: 60_000 };  // fixed defaults (jitter ±20%)
  insecure: boolean;       // --insecure → rejectUnauthorized:false (dev only, logs a warning)
  logLevel: "debug" | "info" | "warn" | "error"; // --log-level / CLINE_REMOTE_LOG_LEVEL, default info
}
export function resolveAgentConfig(argv: string[], env: NodeJS.ProcessEnv, platform?: { hostname(): string; cwd(): string }): AgentConfig;
```

Validation: `server` must parse as URL with protocol `http:`, `https:`, `ws:` or `wss:`; `token` must start with `crp_`; missing required → throw `AgentConfigError` with a usage hint (exit code 2). `--workspace` directory must exist unless `--hub-url` is given.

## `event-normalizer.ts`

Pure functions, no I/O:

```ts
export function normalizeCoreSessionEvent(event: CoreSessionEvent): NormalizedSessionEvent | null;
export function normalizeAgentEvent(event: AgentEvent): ChatEvent[];   // 0..N events from one agent event
```

Mapping (mirrors `apps/cline-hub/src/server/agent-events.ts`):

| `CoreSessionEvent.type` | Result |
|---|---|
| `chunk` | `assistant.delta` with text extracted from `payload.chunk` (string, or `{text}`/content-block array joined) |
| `agent_event` | drop when `payload.teamRole === "teammate"`; else expand `normalizeAgentEvent(payload.event)` |
| `status` | `session.status { status }` |
| `ended` | `session.ended { reason: payload.reason }` |
| anything else | `null` |

| `AgentEvent` | Result |
|---|---|
| `content_start` + `contentType:"text"` + `text` | `assistant.delta { text }` |
| `content_start` + `contentType:"reasoning"` | `reasoning.delta { text: reasoning ?? text ?? "", redacted }` |
| `content_start` + `contentType:"tool"` | `tool.started { toolCallId, toolName, input }` |
| `content_update` + `contentType:"tool"` | `tool.updated { toolCallId, toolName, output: update }` |
| `content_end` + `contentType:"tool"` | `tool.completed { toolCallId, toolName, status: error ? "failed" : "completed", output, error }` |
| `content_end` + `contentType:"media"` + `media` | `media { media }` |
| `notice` | `notice { text: message }` |
| `done` | `turn.done { finishReason: reason, iterations, usage }` (map `usage.{inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalCost}`) |
| `error` | `turn.error { message: error.message, recoverable }` |
| other | `[]` |

## `transcript.ts`

```ts
export function mapHistoryToChatMessages(messages: MessageWithMetadata[]): ChatMessage[];
```

Converts Cline's persisted transcript (`role: "user" | "assistant"`, content blocks `text` / `thinking` / `tool_use` / `tool_result` at the block level, `meta.checkpoint`, `createdAt`) into `ChatMessage[]`:
- one `ChatMessage` per source message (`id` from message id, else `m_<index>`);
- `text` = concatenated text blocks; `reasoning` = concatenated thinking blocks (joined with `\n\n`);
- `toolEvents`: pair `tool_use` (`id`, `name`, `input`) with the following `tool_result` (`tool_use_id` → `output`, `is_error` → `state: "output-error"` + `error`), unmatched `tool_use` → `state: "input-available"`;
- roles other than user/assistant map to `"meta"`; empty messages are dropped;
- `createdAt` copied when present.

Golden-data tests use hand-written fixtures (no live Cline needed) covering: plain text, reasoning, tool use + result (success and error), unmatched tool use, and unknown blocks (ignored).

## `session-input.ts`

```ts
export interface SessionInputOptions { workspaceRoot: string; cwd?: string; teamName?: string }
export function buildSessionStartInput(params: StartSessionParams, opts: SessionInputOptions): ClineCoreStartInput;
```

Mirrors `apps/cline-hub/src/server/sessions.ts#buildSessionStartInput` (verified in `@cline/core@0.2.3`):

| Field | Value |
|---|---|
| `source` | `SessionSource.WEB` |
| `interactive` | `true` (required for approval capability routing) |
| `config.workspaceRoot` / `config.cwd` | `opts.workspaceRoot` / `params.workspaceRoot ?? opts.cwd ?? opts.workspaceRoot` |
| `config.providerId` / `config.modelId` | from params |
| `config.mode` | `params.mode` (`act` \| `plan`) |
| `config.systemPrompt` | `params.systemPrompt ?? ""` |
| `config.maxIterations` | `params.maxIterations` |
| reasoning | `reasonLevel === "none"` → `{ thinking: false }`; otherwise `{ thinking: true, reasoningEffort: reasonLevel }` (omitted when undefined) |
| `config.enableTools` | `true` |
| `config.enableSpawnAgent` | `true` |
| `config.enableAgentTeams` | `false` |
| `config.teamName` | `opts.teamName ?? "cline-remote"` |
| `config.missionLogIntervalSteps` / `Ms` | `3` / `120_000` |
| `config.checkpoint` | `{ enabled: true }` |
| `sessionMetadata` | `{ source: "web", mode, systemPrompt, maxIterations, reasonLevel, autoApproveTools }` |
| `toolPolicies` | `params.autoApproveTools === false` → `{ "*": { autoApprove: false } }`, else omitted (tools auto-approve only when the user opts in; **default is `undefined` = ask**) |

Note: the UI sends `autoApproveTools: false` by default. `toolPolicies` semantics come from `@cline/shared` `ToolPolicy`; if a wildcard policy is not accepted by the installed core version, fall back to building explicit per-tool entries from `AgentTool` names — cover with a unit test asserting the produced object for both `autoApproveTools: false` and `true`/undefined.

## `approval-broker.ts`

```ts
export class ApprovalBroker {
  constructor(private send: (frame: AgentToServerFrame) => void,
              private opts: { timeoutMs: number; isConnected: () => boolean; now?: () => number });
  request(req: ToolApprovalRequest): Promise<ToolApprovalResult>;
  resolve(approvalId: string, approved: boolean, reason?: string): boolean;  // called on approval.response
  cancelAll(reason: string): void;                                           // called on socket loss / shutdown
  pending(): ApprovalRequestView[];
}
```

- `request`: if `!isConnected()` → resolve `{approved:false, reason:"No remote approver connected."}` immediately (never allow an unseen tool execution). Otherwise create `approvalId = "approval_" + randomUUID()`, store `{sessionId, toolName, input, iteration, agentId, conversationId, policy, resolve, timer}`, send `approval.requested` (request minus approvalId/sessionId at top level), arm `timeoutMs` → on expiry remove and resolve `{approved:false, reason:"Approval request timed out."}` **and** send `approval.resolved {approved:false, reason:"timeout"}`.
- `resolve`: unknown id → `false`; else clear timer, delete, resolve `{approved, reason}`, return `true`.
- `cancelAll(reason)`: reject every pending with `{approved:false, reason}`.
- `pending()` returns the list for the `approvals.pending` RPC.

## `logger.ts`

`createAgentLogger(level)` → `{ debug, info, warn, error }` writing to **stderr** as `ISO LEVEL [cline-remote-agent] message {json?}`; never logs the pairing token or message contents at info level.

## Tests

- `config.test.ts`: argv + env precedence, scheme normalization (`http→ws`), missing token/server → `AgentConfigError`, `crp_` prefix check, `--data-dir` sets `process.env.CLINE_DATA_DIR` at runtime.
- `event-normalizer.test.ts`: table-driven over every `AgentEvent`/`CoreSessionEvent` row above, including `recoverable: true`, teammate drop, media, tool error, usage mapping, unknown types → `[]`/`null`.
- `transcript.test.ts`: golden fixtures described above.
- `session-input.test.ts`: defaults table above; `autoApproveTools: false` produces a non-empty `toolPolicies`; `undefined`/`true` produce none; reasoning levels.
- `approval-broker.test.ts` (fake timers): resolve approve/reject, timeout, `cancelAll`, disconnected fast-reject, `pending()` snapshot, unknown id.

## Definition of done

- `npm run test -w cline-remote-agent` green; no imports of `ClineCore`/`ws` in these modules (only `@cline/core` **types** and `@cline/shared` types where unavoidable).
- `FakeRuntime` in `test/fake-runtime.ts` implements `AgentRuntime` fully and is reused by step 07 tests and `scripts/smoke.ts`.

