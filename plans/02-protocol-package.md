# Step 02 — `@cline-remote/protocol`

Maps to master plan §5 step 2 · Depends on: 01 · Unblocks: 03–09.

## Goal

Define the single source of truth for every wire type in the system — agent↔server frames, browser↔server frames, the normalized chat vocabulary, domain records, the RPC registry (method → params/result/mode) and error codes — as zod v4 schemas with inferred TypeScript types, plus safe parsers and unit tests. No I/O, no Node-only APIs (it is imported by the browser bundle too, so keep it runtime-agnostic).

## Files

| Path | Contents |
|---|---|
| `src/index.ts` | barrel re-export of every module |
| `src/version.ts` | `PROTOCOL_VERSION`, `isProtocolCompatible` |
| `src/errors.ts` | `ERROR_CODES`, `ProtocolError`, `closable` codes |
| `src/chat.ts` | `ChatEvent`, `ChatMessage`, `ToolEventView`, `Usage` + schemas |
| `src/domain.ts` | `MachineView`, `SessionSummary`, `ProviderCatalogItem`, `ProviderModelView`, `StartSessionParams`, `SendParams`, `ApprovalRequestView`, `HubStatus` |
| `src/rpc.ts` | `AGENT_RPC` registry, `AgentRpcMethod`, `BROWSER_ALLOWED_METHODS`, `validateRpcParams/Result` |
| `src/agent-frame.ts` | `AgentToServerFrame`, `ServerToAgentFrame` + `parseAgentFrame`, `parseServerFrame` |
| `src/browser-frame.ts` | `BrowserToServerFrame`, `ServerToBrowserFrame` + `parseBrowserFrame`, `parseServerToBrowserFrame` |
| tests | `version.test.ts`, `rpc.test.ts`, `agent-frame.test.ts`, `browser-frame.test.ts`, `chat.test.ts` |

## `src/version.ts`

```ts
export const PROTOCOL_VERSION = "1" as const;
export type ProtocolVersion = typeof PROTOCOL_VERSION;
/** Numeric compare like Cline's isHubProtocolCompatible; returns false on non-numeric input. */
export function isProtocolCompatible(peer: string | undefined): boolean; // peer === "1" in v1
```

## `src/errors.ts`

```ts
export const ERROR_CODES = {
  unauthorized: "unauthorized",
  protocol_mismatch: "protocol_mismatch",
  machine_offline: "machine_offline",
  machine_replaced: "machine_replaced",
  machine_unknown: "machine_unknown",
  rpc_timeout: "rpc_timeout",
  rpc_failed: "rpc_failed",
  unknown_method: "unknown_method",
  invalid_params: "invalid_params",
  invalid_frame: "invalid_frame",
  approval_not_found: "approval_not_found",
  approval_expired: "approval_expired",
  hub_unavailable: "hub_unavailable",
  not_found: "not_found",
  rate_limited: "rate_limited",
  internal: "internal",
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;
export class ProtocolError extends Error { constructor(readonly code: ErrorCode, message: string) }
export const WS_CLOSE = { unauthorized: 4401, protocol_mismatch: 4400, replaced: 4409, revoked: 4403 } as const;
```

## `src/chat.ts`

```ts
export const UsageSchema = z.object({
  inputTokens: z.number().optional(), outputTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(), cacheWriteTokens: z.number().optional(),
  totalCost: z.number().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assistant.delta"), text: z.string() }),
  z.object({ type: z.literal("reasoning.delta"), text: z.string(), redacted: z.boolean().optional() }),
  z.object({ type: z.literal("tool.started"), toolCallId: z.string(), toolName: z.string(), input: z.unknown().optional() }),
  z.object({ type: z.literal("tool.updated"), toolCallId: z.string(), toolName: z.string(), output: z.unknown().optional() }),
  z.object({ type: z.literal("tool.completed"), toolCallId: z.string(), toolName: z.string(),
             status: z.enum(["completed", "failed"]), output: z.unknown().optional(), error: z.string().optional() }),
  z.object({ type: z.literal("media"), media: z.unknown() }),
  z.object({ type: z.literal("notice"), text: z.string() }),
  z.object({ type: z.literal("turn.done"), finishReason: z.string().optional(), iterations: z.number().optional(), usage: UsageSchema.optional() }),
  z.object({ type: z.literal("turn.error"), message: z.string(), recoverable: z.boolean().optional() }),
  z.object({ type: z.literal("session.status"), status: z.string() }),
  z.object({ type: z.literal("session.ended"), reason: z.string().optional() }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;

export const ToolEventViewSchema = z.object({
  id: z.string(), toolCallId: z.string().optional(), name: z.string(),
  state: z.enum(["input-available", "output-available", "output-error"]),
  input: z.unknown().optional(), output: z.unknown().optional(), error: z.string().optional(),
});
export const ChatMessageSchema = z.object({
  id: z.string(), role: z.enum(["user", "assistant", "meta", "error"]), text: z.string(),
  reasoning: z.string().optional(), toolEvents: z.array(ToolEventViewSchema).optional(), createdAt: z.number().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
```

## `src/domain.ts`

```ts
export const MachineViewSchema = z.object({
  id: z.string(), name: z.string(), online: z.boolean(),
  hostname: z.string().optional(), platform: z.string().optional(),
  agentVersion: z.string().optional(), clineVersion: z.string().optional(),
  workspaces: z.array(z.string()), hubHealthy: z.boolean(),
  lastSeenAt: z.number().optional(), connectedAt: z.number().optional(),
});
export const SessionSummarySchema = z.object({
  sessionId: z.string(), title: z.string().optional(), status: z.string().optional(),
  providerId: z.string().optional(), modelId: z.string().optional(),
  workspaceRoot: z.string().optional(), createdAt: z.number().optional(), updatedAt: z.number().optional(),
  usage: UsageSchema.optional(), activeRunId: z.string().optional(),
});
export const ProviderModelViewSchema = z.object({ id: z.string(), name: z.string(), supportsReasoning: z.boolean().optional() });
export const ProviderCatalogItemSchema = z.object({
  id: z.string(), name: z.string(), models: z.array(ProviderModelViewSchema).optional(), configured: z.boolean().optional(),
});
export const ReasonLevelSchema = z.enum(["none", "low", "medium", "high"]);
export const StartSessionParamsSchema = z.object({
  prompt: z.string().min(1).max(200_000), mode: z.enum(["act", "plan"]),
  providerId: z.string().min(1), modelId: z.string().min(1),
  workspaceRoot: z.string().optional(), autoApproveTools: z.boolean().optional(),
  reasonLevel: ReasonLevelSchema.optional(), systemPrompt: z.string().optional(),
  maxIterations: z.number().int().positive().optional(),
});
export const SendParamsSchema = z.object({
  sessionId: z.string().min(1), prompt: z.string().min(1).max(200_000),
  mode: z.enum(["act", "plan"]), userImages: z.array(z.string()).optional(),
});
export const ApprovalRequestViewSchema = z.object({
  approvalId: z.string(), sessionId: z.string(), toolName: z.string(), input: z.unknown(),
  iteration: z.number(), agentId: z.string(), conversationId: z.string(),
  policy: z.record(z.string(), z.unknown()).optional(),
});
export const HubStatusSchema = z.object({
  healthy: z.boolean(), hubUrl: z.string().optional(), coreVersion: z.string().optional(),
  clineVersion: z.string().optional(), workspaceRoot: z.string().optional(), error: z.string().optional(),
});
```

All of these also export inferred types (`export type MachineView = z.infer<...>` etc.).

## `src/rpc.ts`

```ts
export type RpcMode = "request" | "dispatch"; // dispatch = fire-and-forget (long-running turn)
export interface AgentRpcSpec { params: ZodType; result: ZodType; mode: RpcMode; timeoutMs?: number }

export const AGENT_RPC = {
  "hub.status":              { params: z.object({}), result: HubStatusSchema, mode: "request", timeoutMs: 10_000 },
  "sessions.list":           { params: z.object({ limit: z.number().int().min(1).max(200).optional() }),
                               result: z.object({ sessions: z.array(SessionSummarySchema) }), mode: "request", timeoutMs: 15_000 },
  "sessions.get":            { params: z.object({ sessionId: z.string().min(1) }),
                               result: z.object({ session: SessionSummarySchema.optional() }), mode: "request", timeoutMs: 15_000 },
  "sessions.messages":       { params: z.object({ sessionId: z.string().min(1) }),
                               result: z.object({ messages: z.array(ChatMessageSchema) }), mode: "request", timeoutMs: 20_000 },
  "sessions.create":         { params: StartSessionParamsSchema,
                               result: z.object({ sessionId: z.string() }), mode: "request", timeoutMs: 60_000 },
  "sessions.send":           { params: SendParamsSchema, result: z.object({ accepted: z.literal(true) }), mode: "dispatch" },
  "sessions.abort":          { params: z.object({ sessionId: z.string().min(1) }), result: z.object({ ok: z.literal(true) }), mode: "request", timeoutMs: 15_000 },
  "sessions.stop":           { params: z.object({ sessionId: z.string().min(1) }), result: z.object({ ok: z.literal(true) }), mode: "request", timeoutMs: 15_000 },
  "sessions.delete":         { params: z.object({ sessionId: z.string().min(1) }), result: z.object({ deleted: z.boolean() }), mode: "request", timeoutMs: 15_000 },
  "sessions.updateMetadata": { params: z.object({ sessionId: z.string().min(1), metadata: z.record(z.string(), z.unknown()) }),
                               result: z.object({ ok: z.literal(true) }), mode: "request", timeoutMs: 15_000 },
  "providers.catalog":       { params: z.object({}), result: z.object({ providers: z.array(ProviderCatalogItemSchema),
                               lastUsed: z.object({ providerId: z.string().optional(), modelId: z.string().optional() }).optional() }),
                               mode: "request", timeoutMs: 30_000 },
  "providers.models":        { params: z.object({ providerId: z.string().min(1) }),
                               result: z.object({ models: z.array(ProviderModelViewSchema) }), mode: "request", timeoutMs: 30_000 },
  "approvals.pending":       { params: z.object({}), result: z.object({ approvals: z.array(ApprovalRequestViewSchema) }), mode: "request", timeoutMs: 10_000 },
} as const satisfies Record<string, AgentRpcSpec>;

export type AgentRpcMethod = keyof typeof AGENT_RPC;
export const BROWSER_ALLOWED_METHODS: readonly AgentRpcMethod[] = Object.keys(AGENT_RPC) as AgentRpcMethod[];
export function validateRpcParams(method: AgentRpcMethod, params: unknown): unknown; // safeParse or throw ProtocolError("invalid_params")
export function validateRpcResult(method: AgentRpcMethod, result: unknown): unknown;
```

## `src/agent-frame.ts`

```ts
export const AgentHelloSchema = z.object({
  t: z.literal("hello"), protocolVersion: z.string(), agentVersion: z.string(), name: z.string().min(1).max(80),
  hostname: z.string(), platform: z.string(), arch: z.string(), clineVersion: z.string().optional(),
  workspaces: z.array(z.string()), hub: z.object({ url: z.string().optional(), coreVersion: z.string().optional(), healthy: z.boolean() }),
});
export const AgentToServerFrameSchema = z.discriminatedUnion("t", [
  AgentHelloSchema,
  z.object({ t: z.literal("heartbeat"), ts: z.number() }),
  z.object({ t: z.literal("rpc.reply"), id: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({ t: z.literal("rpc.reply"), id: z.string(), ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
  z.object({ t: z.literal("session.event"), sessionId: z.string(), seq: z.number().int().nonnegative(), event: ChatEventSchema }),
  z.object({ t: z.literal("approval.requested"), approvalId: z.string(), sessionId: z.string(),
             request: ApprovalRequestViewSchema.omit({ approvalId: true, sessionId: true }) }),
  z.object({ t: z.literal("approval.resolved"), approvalId: z.string(), approved: z.boolean(), reason: z.string().optional() }),
  z.object({ t: z.literal("status"), hubHealthy: z.boolean(), clineVersion: z.string().optional() }),
  z.object({ t: z.literal("pong"), ts: z.number() }),
]);
export const ServerToAgentFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("welcome"), protocolVersion: z.string(), machineId: z.string(), serverTime: z.number() }),
  z.object({ t: z.literal("rpc"), id: z.string(), method: z.enum(Object.keys(AGENT_RPC) as [AgentRpcMethod, ...AgentRpcMethod[]]), params: z.unknown() }),
  z.object({ t: z.literal("approval.response"), approvalId: z.string(), approved: z.boolean(), reason: z.string().optional() }),
  z.object({ t: z.literal("ping"), ts: z.number() }),
  z.object({ t: z.literal("bye"), reason: z.string() }),
]);
export function parseAgentFrame(raw: unknown): AgentToServerFrame;     // throws ProtocolError("invalid_frame", ...)
export function parseServerFrame(raw: unknown): ServerToAgentFrame;
```

## `src/browser-frame.ts`

```ts
export const BrowserToServerFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("subscribe"), machineId: z.string(), sessionId: z.string().optional(), since: z.record(z.string(), z.number()).optional() }),
  z.object({ t: z.literal("unsubscribe"), machineId: z.string(), sessionId: z.string().optional() }),
  z.object({ t: z.literal("command"), id: z.string(), machineId: z.string(), method: z.enum(BROWSER_ALLOWED_METHODS), params: z.unknown() }),
  z.object({ t: z.literal("approval.respond"), machineId: z.string(), approvalId: z.string(), approved: z.boolean(), reason: z.string().max(2000).optional() }),
  z.object({ t: z.literal("ping"), ts: z.number() }),
]);
export const ServerToBrowserFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("welcome"), protocolVersion: z.string(), user: z.object({ name: z.string() }), epoch: z.string().optional() }),
  z.object({ t: z.literal("machines"), machines: z.array(MachineViewSchema) }),
  z.object({ t: z.literal("reply"), id: z.string(), ok: z.literal(true), result: z.unknown() }),
  z.object({ t: z.literal("reply"), id: z.string(), ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
  z.object({ t: z.literal("session.event"), machineId: z.string(), sessionId: z.string(), seq: z.number().int().nonnegative(), event: ChatEventSchema }),
  z.object({ t: z.literal("approval.requested"), machineId: z.string(), approvalId: z.string(), sessionId: z.string(),
             request: ApprovalRequestViewSchema, requestedAt: z.number(), expiresAt: z.number() }),
  z.object({ t: z.literal("approval.resolved"), machineId: z.string(), approvalId: z.string(), approved: z.boolean(),
             reason: z.string().optional(), resolvedBy: z.string().optional() }),
  z.object({ t: z.literal("notify"), level: z.enum(["info", "warn", "error"]), text: z.string() }),
  z.object({ t: z.literal("error"), code: z.string(), message: z.string() }),
  z.object({ t: z.literal("pong"), ts: z.number() }),
]);
export function parseBrowserFrame(raw: unknown): BrowserToServerFrame;
export function parseServerToBrowserFrame(raw: unknown): ServerToBrowserFrame;
```

Note: `approval.requested` on the browser side carries the full `ApprovalRequestView` (which *includes* `approvalId` and `sessionId`), while the agent-side frame carries it minus those two fields (they are top-level there). Keep the two shapes distinct in code and tests.

## Tests

- `version.test.ts`: `isProtocolCompatible("1") === true`; `"2"`, `undefined`, `"v1"` → false.
- `rpc.test.ts`: every registry entry validates its own fixture from a shared `fixtures.ts` (one sample params + result per method); unknown method rejected; `sessions.send` has `mode: "dispatch"` and no `timeoutMs`; `BROWSER_ALLOWED_METHODS` equals registry keys; invalid params throw `ProtocolError` with `code: "invalid_params"`.
- `chat.test.ts`: each `ChatEvent` variant round-trips; unknown event type rejected; partial `Usage` accepted.
- `agent-frame.test.ts` / `browser-frame.test.ts`: one valid fixture per frame variant round-trips; missing fields rejected; wrong discriminator rejected; `null`/non-object rejected.

## Definition of done

- `npm run test -w @cline-remote/protocol` and `npm run typecheck` green; `npm run build:protocol` emits `dist/` with `.d.ts`.
- No `node:*` imports in the package (it is bundled into the browser) — enforce by inspection/lint.
- Every consumer step (03–09) imports only from the package root `@cline-remote/protocol`.

