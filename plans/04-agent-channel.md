# Step 04 — Agent channel (`/ws/agent`, machine registry, pairing routes)

Maps to master plan §5 step 4 · Depends on: 03 · Unblocks: 05, 07.

## Goal

Let an agent connect outbound to the server with a pairing token, register as a machine, stay alive via heartbeat, and answer RPCs. At the end of this step a **fake agent** can pair, connect, and serve `hub.status` / `sessions.list` over RPC, observable via HTTP.

## Files

```
apps/server/src/
├─ ws/agent-ws.ts              /ws/agent upgrade + frame loop
├─ machines/machine-registry.ts
├─ machines/agent-connection.ts
└─ routes/machine-routes.ts    pairing token + machine list/revoke
scripts/fake-agent.ts          (new; minimal here, extended in step 05)
apps/server/test/agent-channel.test.ts
```

## Handshake sequence (`ws/agent`)

1. Upgrade request must carry `Authorization: Bearer <pairing token>` (header) **or** `?token=` query (convenience for `npx`). Header wins. Missing/invalid → HTTP 401 *before* upgrade.
2. Look up `machines.findByTokenHash(hashToken(token))`. Unknown or `revoked_at != null` → destroy socket, close code `4403` (`WS_CLOSE.revoked`).
3. First frame must be `hello` within 10 s (else close `4400`); parse with `parseAgentFrame`; `isProtocolCompatible(hello.protocolVersion)` false → close `4400` (`protocol_mismatch`).
4. Upsert agent info (`updateAgentInfo`), attach `AgentConnection` in `MachineRegistry`, send `welcome { protocolVersion, machineId, serverTime }`.
5. If an older connection exists for the same machine → close old socket `4409` (`machine_replaced`), fail its pending RPCs with `machine_replaced`, audit `machine.replaced`. Newest wins (agent restarts are common).
6. Loop: `heartbeat` → `touch(lastSeenAt)`, reply `pong`; `rpc.reply` → resolve pending; `session.event` / `approval.*` → handed to relay hooks (wired in step 05; here logged + dropped); `pong` → clear liveness timer; `status` → update registry + `updateAgentInfo`.
7. Server liveness: `ping` every 20 s; no frame for 60 s → terminate, mark offline, audit `machine.timeout`.
8. On close: detach from registry, fail pending RPCs, audit `machine.disconnected`.

## `machines/agent-connection.ts`

```ts
export class AgentConnection {
  constructor(readonly machineId: string, socket: WebSocket, logger: Logger, now?: () => number);
  get isOpen(): boolean;
  request<T>(method: AgentRpcMethod, params: unknown, opts?: { timeoutMs?: number }): Promise<T>; // default AGENT_RPC[method].timeoutMs ?? 15s
  dispatch(method: AgentRpcMethod, params: unknown): void;   // mode "dispatch": no awaited reply
  sendApprovalResponse(approvalId: string, approved: boolean, reason?: string): void;
  sendPing(ts: number): void;
  close(code: number, reason: string): void;
  onFrame(handler: (frame: AgentToServerFrame) => void): void;
  onClose(handler: (reason: string) => void): void;
}
```

- Request IDs `r_${randomUUID()}`; pending map `{resolve, reject, timer}`; timeout → reject `ProtocolError("rpc_timeout")` + audit `rpc.timeout`.
- Validate outgoing params (`validateRpcParams`) and incoming results (`validateRpcResult`) before resolving.
- `dispatch` validates params, sends `rpc` **without** a pending entry; the agent's `{accepted:true}` / `{ok:false}` reply with an unknown id is logged at debug and otherwise ignored.

## `machines/machine-registry.ts`

```ts
export class MachineRegistry {
  constructor(repo: MachinesRepo, logger: Logger);
  attach(conn: AgentConnection, machine: MachineRecord): void;   // closes any previous conn for that machine
  detach(machineId: string, reason: string): void;
  connectionFor(machineId: string): AgentConnection;             // throws ProtocolError("machine_offline")
  isOnline(machineId: string): boolean;
  listViews(): MachineView[];                                    // DB rows + online + workspaces + hubHealthy
  getView(machineId: string): MachineView | undefined;
  onChange(cb: (views: MachineView[]) => void): () => void;      // fired on attach/detach/info change
}
```

`listViews()` merges `MachinesRepo.list()` with live connection state (`online`, `connectedAt`) and the last `hello`/`status` hub health.

## `routes/machine-routes.ts` (all behind `requireAuth`)

| Method | Path | Body | Response / behaviour |
|---|---|---|---|
| GET | `/api/machines` | — | `{ machines: MachineView[] }` from `registry.listViews()` |
| POST | `/api/machines/pairing-token` | `{ name: string (1..80) }` | `{ machineId, name, token, connectCommand, connectDockerCommand }`; token returned **once**; `connectCommand` = `npx cline-remote-agent --server ${publicUrl ?? "http://localhost:"+port} --token ${token} --workspace /path/to/repo`; audit `machine.token_created` |
| POST | `/api/machines/:id/rotate-token` | — | `{ token, connectCommand }`; old token invalid, live socket closed `4403`; audit `machine.token_rotated` |
| DELETE | `/api/machines/:id` | — | `{ ok: true }`; revoke token, close socket `4403`, keep row for audit; audit `machine.revoked` |
| GET | `/api/machines/:id/audit` | — | `{ entries: AuditEntry[] }` (limit 100) |

Unknown id → 404 `not_found`. Duplicate names allowed (ids differ); name trimmed, 1..80 chars.

## `scripts/fake-agent.ts` (this step's slice)

Node script run via `tsx` (`npm run dev:agent`). Args `--server`, `--token`, `--name` (default `fake-agent`), `--workspace` (default cwd); env fallbacks `CLINE_REMOTE_SERVER` / `CLINE_REMOTE_TOKEN`. Behaviour: connect with `Authorization: Bearer`; send `hello` (`agentVersion: "fake-agent"`, `hub: { healthy: true, coreVersion: "0.2.3" }`); heartbeat every 15 s; answer `hub.status` → `{healthy:true, hubUrl:"fake://local"}`, `sessions.list` → 2 canned `SessionSummary` rows, `sessions.get`, `approvals.pending` → `[]`; unknown method → `{ok:false,{code:"unknown_method",message}}`; log every frame at info. (Step 05 adds scripted streaming + approval requests.)

## Tests (`apps/server/test/agent-channel.test.ts`)

- Valid token → `welcome` with `machineId`; `GET /api/machines` shows `online: true`.
- Invalid token → 401 before upgrade; revoked-after-connect → close `4403`.
- Bad `protocolVersion` → close `4400`.
- Duplicate connection for same machine → old socket closed `4409`; new connection serves RPC.
- `registry.connectionFor(id).request("hub.status", {})` round-trips; a silent agent yields `ProtocolError("rpc_timeout")` (pass `{timeoutMs: 50}`).
- Heartbeat updates `lastSeenAt`; silence beyond the liveness window marks offline (fake timers).
- `POST /api/machines/pairing-token`: 401 without cookie, 200 with cookie; token string never appears in `GET /api/machines`.

## Definition of done

- `npm run test` green; `apps/server/test/helpers.ts#startTestServer()` exists (ephemeral port, temp `:memory:` DB, returns `{ url, close, db, registry }`) and is reused by later tests.
- Manual smoke: start server (`CLINE_REMOTE_ADMIN_PASSWORD=secret`), login via `curl -c c.txt`, create a token, run `npm run dev:agent -- --server http://localhost:8080 --token <t>`, `curl -b c.txt :8080/api/machines` shows the fake machine `online: true`; killing the agent flips it offline.

