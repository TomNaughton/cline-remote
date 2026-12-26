# Step 05 — Browser relay (`/ws/browser`, subscriptions, replay, approvals, smoke)

Maps to master plan §5 step 5 · Depends on: 04 · Unblocks: 07 (agent end-to-end), 08–09 (web UI).

## Goal

Authenticated browsers connect over WebSocket, subscribe to machines/sessions, send allow-listed RPC commands that the server forwards to the right agent, receive streamed `session.event`s, and answer tool-approval requests. Includes an event replay buffer and `scripts/smoke.ts` (real server + fake agent + fake browser) so the whole path is verified without Cline or an LLM.

## Files

```
apps/server/src/
├─ ws/browser-ws.ts        /ws/browser
├─ relay/relay.ts
├─ relay/event-buffer.ts
├─ relay/approval-store.ts  (pending approvals + expiry)
└─ test helpers extended
apps/server/src/relay/*.test.ts
apps/server/test/integration.test.ts
scripts/fake-agent.ts        (extended: scripted streaming + approvals)
scripts/smoke.ts             (new)
```

## Browser socket (`ws/browser`)

1. Auth: read `cr_session` cookie from the upgrade `request.headers.cookie`; verify with `verifySessionCookie(value, config.sessionSecret)`; failure → HTTP 401 before upgrade.
2. On connect: create `BrowserClient { id, user, socket, subscriptions: Set<subKey>, alive }`; send `welcome { protocolVersion, user:{name}, epoch }` (see step 11 finding 7 — the relay owns the browser-visible per-session `seq` and its `epoch` lets clients reset cursors after a server restart) then `machines` (current `registry.listViews()`); subscribe to `registry.onChange` → push `machines` on every change.
3. Frame loop with `parseBrowserFrame` (invalid → `error {code:"invalid_frame"}` and keep the socket; 2 invalid frames in a row → close).
4. Liveness: ping every 25 s, drop after 70 s silence.
5. On close: remove client from relay; nothing else (pending approvals are *not* auto-rejected here — see approval policy below).

### Subscriptions

- `subscribe { machineId, sessionId?, since? }` adds `sub:<machineId>` and/or `sub:<machineId>:<sessionId>`; `unsubscribe` removes (omitting `sessionId` removes all subs for the machine).
- `sub:<machineId>` receives all `session.event`s for that machine plus `approval.*` for it.
- `sub:<machineId>:<sessionId>` receives only that session's events/approvals.
- On subscribe, if `since` contains `{[sessionId]: lastSeq}`, replay buffered events with `seq > lastSeq` in order (as normal `session.event` frames). Replayed frames keep their original `seq`.
- On subscribe to a machine/session, also send all still-pending `approval.requested` frames for the matching scope (so a browser that reconnects mid-approval sees it).

### Commands

`command { id, machineId, method, params }` →
1. `method` must be in `BROWSER_ALLOWED_METHODS` (already enforced by schema) → else `reply {ok:false, error:{code:"unknown_method"}}`.
2. `validateRpcParams(method, params)` → invalid → `reply {ok:false, code:"invalid_params"}`.
3. `registry.connectionFor(machineId)` → offline → `reply {ok:false, code:"machine_offline"}`.
4. `mode === "request"` → `await conn.request(method, params)` → `reply {ok:true,result}` or `{ok:false,error}` (copy `code` from `ProtocolError`).
5. `mode === "dispatch"` → `conn.dispatch(method, params)` and immediately `reply {ok:true, result:{accepted:true}}`. Failures later surface to browsers of that machine as `notify {level:"error"}` and are audited.
6. Every non-read command (`sessions.create|send|abort|stop|delete|updateMetadata`) appends an audit entry with `actor: "admin"`, machine id, session id when known.

## `relay/event-buffer.ts`

```ts
export class EventBuffer {
  constructor(maxPerSession = 500, maxSessions = 100);
  push(machineId: string, sessionId: string, seq: number, event: ChatEvent, at: number): void; // updates lastSeq; evicts oldest events beyond cap, LRU sessions beyond maxSessions
  since(machineId: string, sessionId: string, lastSeq: number): Array<{ seq: number; event: ChatEvent }>;
  lastSeq(machineId: string, sessionId: string): number;   // 0 when unknown
}
```

## `relay/approval-store.ts`

```ts
export interface PendingApproval { approvalId: string; machineId: string; sessionId: string; request: ApprovalRequestView;
                                   requestedAt: number; expiresAt: number; timer: NodeJS.Timeout; }
export class ApprovalStore {
  constructor(now?: () => number);
  add(p: Omit<PendingApproval, "timer">, onExpire: (p: PendingApproval) => void): PendingApproval;
  get(approvalId: string): PendingApproval | undefined;
  resolve(approvalId: string): PendingApproval | undefined;    // clears timer + removes
  pendingFor(machineId: string, sessionId?: string): PendingApproval[];
  resolveAllForMachine(machineId: string): PendingApproval[];  // on agent disconnect
}
```

## `relay/relay.ts`

```ts
export class Relay {
  constructor(deps: { registry: MachineRegistry; buffer: EventBuffer; approvals: ApprovalStore; audit: AuditRepo;
                      logger: Logger; approvalTimeoutMs: number; now?: () => number });
  addBrowser(client: BrowserClient): void;     // subscribes to registry.onChange
  removeBrowser(client: BrowserClient): void;
  handleBrowserFrame(client: BrowserClient, frame: BrowserToServerFrame): Promise<void>;
  handleAgentFrame(machineId: string, frame: AgentToServerFrame): void;
  handleAgentClosed(machineId: string, reason: string): void;
  broadcast(frame: ServerToBrowserFrame, filter?: (c: BrowserClient) => boolean): void;
}
```

**Event path:** agent `session.event {sessionId, seq, event}` → `buffer.push(...)` → `broadcast({t:"session.event", machineId, sessionId, seq, event}, c => c.subscribed(machineId, sessionId))`. Duplicate/stale `seq` (≤ current `lastSeq`) is dropped with a debug log.

**Approval path (first-decision-wins, default 10-minute timeout):**

1. Agent `approval.requested {approvalId, sessionId, request}` → `ApprovalStore.add({..., expiresAt: now + approvalTimeoutMs}, onExpire)`; `broadcast({t:"approval.requested", machineId, approvalId, sessionId, request:{...request, approvalId, sessionId}, requestedAt, expiresAt})` to browsers subscribed to that machine; audit `approval.requested`.
2. `onExpire` → send `approval.response {approved:false, reason:"Approval request timed out."}` to the agent (if online), remove, broadcast `approval.resolved {approved:false, reason:"expired"}`, audit `approval.expired`.
3. Browser `approval.respond {machineId, approvalId, approved, reason}` → pending lookup; missing → `error {code:"approval_not_found"}` (or `approval_expired` if it existed and timed out); machine mismatch → `approval_not_found`; else resolve → send `approval.response` to agent → broadcast `approval.resolved {approved, reason, resolvedBy: client.id}`, audit `approval.approved` / `approval.rejected`.
4. Agent `approval.resolved` (agent-side timeout/cancel) → if still pending, resolve locally and broadcast the same frame.
5. Agent disconnect → `resolveAllForMachine` → broadcast `approval.resolved {approved:false, reason:"Agent disconnected."}`, audit.

Policy: **no connected browser at request time is NOT a reason to reject immediately** (unlike cline-hub) — the request stays pending until timeout so a user can open the UI and approve. Pending approvals also survive browser disconnects (page reload). Pending approvals for a machine/session are re-sent to browsers on `subscribe`.

## Fake agent extension (`scripts/fake-agent.ts`)

Scripted scenario driven by the RPCs it receives:
- `sessions.create` → returns `{sessionId:"fake-<n>"}`, then emits `session.status running`, two `assistant.delta`s, a `reasoning.delta`, `tool.started (read_file)`, then `approval.requested` (waits up to 30 s for `approval.response`); on approve → `tool.completed {status:"completed"}`, another `assistant.delta`, `turn.done {finishReason:"completed", iterations:2, usage:{inputTokens:1200,outputTokens:300,totalCost:0.002}}`; on reject → `tool.completed {status:"failed", error:"Rejected by user."}` + `turn.done {finishReason:"cancelled"}`.
- `sessions.send` → delta stream without a tool call, then `turn.done`.
- `sessions.abort` → `session.status idle` + `turn.done {finishReason:"aborted"}`.
- `--script approve|reject|slow` varies behaviour; monotonic `seq` per session starting at 1.

## `scripts/smoke.ts`

Programmatic E2E (no browser): `buildServer(...)` on port 0 → `fetch` login → create pairing token → connect fake-agent WS (`hello`/`welcome`) → connect browser WS with cookie → `subscribe` → `command sessions.create` → assert streamed `session.event`s arrive in order → assert `approval.requested` → `approval.respond {approved:true}` → assert `tool.completed` + `turn.done` → `command sessions.send` (immediate `{accepted:true}`) → assert `turn.done` → close. Prints `SMOKE OK`, exit 0; assertion failure prints the offending frame and exits 1.

## Tests

- `event-buffer.test.ts`: push/since/ordering, cap eviction, LRU session eviction.
- `approval-store.test.ts` (fake timers): add/expire/resolve/`resolveAllForMachine`; timer cleared on resolve.
- `relay.test.ts`: allow-list, `machine_offline`, dispatch vs request replies, fan-out only to subscribers, replay with `since`, approval first-wins, expiry broadcast, agent-disconnect rejection, browser-disconnect keeps approval.
- `browser-ws.test.ts`: 401 without cookie; `welcome` + `machines` on connect; `machines` pushed on agent connect; ping/pong liveness.
- `test/integration.test.ts`: the smoke flow as vitest plus reject path, abort path, reconnect + replay (`since`), token revocation mid-session, duplicate-agent replacement; asserts `audit_log` rows.

## Definition of done

- `npm run smoke` prints `SMOKE OK`, exit 0.
- `npm run test` green (relay + integration + earlier suites).
- Manual: a WS client (or the step-08 UI) receives `machines`, streams scripted events, and completes an approval round-trip against the fake agent.

