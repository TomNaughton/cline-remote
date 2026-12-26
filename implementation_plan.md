# Cline Remote — Implementation Plan (Master)

**Goal:** a self-hosted, Dockerized web application that lets a user **see and control Cline sessions running on another machine** from any browser, built on Cline's public `@cline/core` **Hub** runtime.

**Status:** implemented — steps 1–11 complete, released as **0.1.0**. This file is the index/overview; each implementation step has its own detailed plan under [`plans/`](./plans/), and the verification evidence is recorded in [`VERIFICATION.md`](./VERIFICATION.md).

---

## 1. Architecture

```
 Browser (anywhere)                Docker host (machine A)                     Cline machine (machine B)
┌──────────────────┐   HTTPS/WSS   ┌───────────────────────────┐   WSS (out)   ┌──────────────────────────┐
│ React SPA        │ ◄───────────► │ cline-remote server       │ ◄──────────── │ cline-remote-agent       │
│ (served by       │  cookie auth  │ Fastify + ws + SQLite     │  Bearer pair  │  ClineCore (hub mode)    │
│  the server)     │               │ /ws/browser   /ws/agent   │  token        │  ensureDetachedHubServer │
└──────────────────┘               └───────────────────────────┘               └───────────┬──────────────┘
                                                                                            │ ws://127.0.0.1:P/hub
                                                                                 ┌──────────▼──────────────┐
                                                                                 │ Cline Hub daemon (Cline)│
                                                                                 │ sessions, tools, creds  │
                                                                                 └─────────────────────────┘
```

### Why this design (verified against `cline/cline` main)

- Cline now ships a **Hub daemon**: a local WebSocket RPC service (`ws://127.0.0.1:<port>/hub`, bearer-token auth, `/health`) that owns sessions, tool execution, provider credentials and checkpoints, driven by `ClineCore.create({ backendMode: "hub", capabilities: { requestToolApproval }, hub: {...} })`.
- Cline's own `apps/cline-hub` proves the pattern: `ensureDetachedHubServer(workspaceRoot)` → `ClineCore` (hub mode) → `HubUIClient` → browser UI over WS with `approval_request` / `approval_response`, streamed `assistant_delta` / `reasoning_delta` / `tool_event` / `turn_done`. We mirror that, but the browser talks to our Docker server, which relays to an agent that talks to the hub on the Cline machine.
- The agent **dials out** to the server → works behind NAT/firewalls; the Hub keeps binding `127.0.0.1`.
- No fork of Cline: only the published `@cline/core@0.2.3` (Node ≥22, Apache‑2.0) public API. Tool approval routing works because our agent is the hub client that *creates* the session and therefore owns the `requestToolApproval` capability.
- **VS Code extension (`claude-dev` 4.1.30) is out of scope for v1** — it does not use the Hub (own in-process controller), so controlling it needs a separate companion extension (future phase).

### Scope

**v1 (in):** machine pairing + online status, session list/history, create session, streaming chat (text, reasoning, tool cards), tool approve/deny with timeout, abort/stop/delete session, provider/model catalog for the composer, audit log, multi-browser fan-out, reconnect/replay, Docker + compose, agent CLI + agent Docker target, unit + integration tests, dev fake agent.
**Deferred:** provider settings editing/OAuth from web, MCP management, schedules/cron, chat connectors, checkpoints/diffs UI, file browser, push notifications, multi-user accounts/roles, VS Code extension bridge.

### Adopted defaults (change only if requested)

- TypeScript + **Node 24**, npm workspaces, **Fastify 5** + `ws`, **`node:sqlite`** (built-in, no native module), **React 19 + Vite + Tailwind v4**, Vitest 4, Biome 2 (same tooling family Cline uses).
- **Single admin password** for the web UI + **one revocable pairing token per machine** (no user accounts/roles in v1).

---

## 2. Wire contract (summary — full definitions in `plans/02-protocol-package.md`)

- `PROTOCOL_VERSION = "1"` on both handshakes.
- **Agent ↔ Server**: `hello` / `welcome`, `heartbeat` / `ping` / `pong`, `rpc` / `rpc.reply`, `session.event` (with per-session `seq`), `approval.requested` / `approval.resolved`, `approval.response`, `status`, `bye`.
- **Browser ↔ Server**: `welcome`, `machines`, `subscribe` / `unsubscribe` (with `since`), `command` / `reply`, `session.event`, `approval.requested` / `approval.resolved`, `approval.respond`, `notify`, `error`.
- **Normalized chat events** (single UI vocabulary): `assistant.delta`, `reasoning.delta`, `tool.started`, `tool.updated`, `tool.completed`, `media`, `notice`, `turn.done`, `turn.error`, `session.status`, `session.ended`.
- **RPC registry** (allow-listed, zod-validated): `hub.status`, `sessions.list|get|messages|create|send|abort|stop|delete|updateMetadata`, `providers.catalog|models`, `approvals.pending`. `sessions.send` is a **dispatch** (fire-and-forget; completion arrives as `turn.done`).

---

## 3. Repository layout

```
cline-remote/
├─ implementation_plan.md          ← this file
├─ plans/                          ← per-step implementation plans (see §5)
├─ package.json                    npm workspaces: packages/*, apps/*
├─ tsconfig.base.json  biome.json  vitest.config.ts
├─ .gitignore  .dockerignore  .env.example
├─ Dockerfile  docker-compose.yml  README.md
├─ packages/
│  ├─ protocol/                    @cline-remote/protocol — zod frames, domain types, RPC registry
│  └─ agent/                       cline-remote-agent — hub runtime, approvals, WS client, CLI
├─ apps/
│  ├─ server/                      @cline-remote/server — Fastify relay, auth, DB, static SPA host
│  └─ web/                         @cline-remote/web — React 19 SPA (Vite + Tailwind)
└─ scripts/
   ├─ fake-agent.ts                dev harness (scripted agent, no Cline/API key needed)
   └─ smoke.ts                     programmatic end-to-end smoke (fake agent + real server)
```

---

## 4. Dependencies

| Where | Packages |
|---|---|
| root (dev) | `typescript ^5.9`, `vitest ^4`, `@biomejs/biome ^2`, `@types/node ^24`, `tsx ^4` |
| `@cline-remote/protocol` | `zod ^4` |
| `@cline-remote/server` | `fastify ^5`, `@fastify/websocket ^11`, `@fastify/static ^8`, `@fastify/cookie ^11`, `ws ^8`, `pino`; SQLite via built-in `node:sqlite` |
| `cline-remote-agent` | `@cline/core ^0.2.3`, `ws ^8`, `zod ^4`; CLI parsing via `node:util#parseArgs` |
| `@cline-remote/web` | `react ^19`, `react-dom ^19`, `zustand ^5`, `react-markdown ^10`, `remark-gfm ^4`, `rehype-highlight ^7`, `clsx`; dev: `vite ^7`, `@vitejs/plugin-react ^5`, `tailwindcss ^4`, `@tailwindcss/vite ^4` |
| Docker | `node:24-bookworm-slim`, non-root `node` user, `NODE_OPTIONS=--disable-warning=ExperimentalWarning` |

**Verified integration constraints**

- `spawnDetachedHubServer` uses `process.execPath` → a plain Node agent can spawn the hub (no Bun needed).
- Cline provider credentials must exist in the Cline data dir (`~/.cline/data`, overridable via `CLINE_DATA_DIR`) — same prerequisite as `cline hub dashboard`. The agent must set `CLINE_DATA_DIR` *before* spawning the hub.
- `ensureDetachedHubServer` may attach to a hub already owned by the user's CLI → sessions are shared with the user's CLI history; sessions created in a terminal keep prompting for approvals in the terminal (hub routes approvals to the owning client). Documented in README.
- `node:sqlite` fallback if problems arise: swap `db/database.ts` internals to `better-sqlite3` (repository interfaces unchanged).

---

## 5. Step plan files (implementation order)

| # | Plan file | Covers | Depends on |
|---|---|---|---|
| 1 | [`plans/01-scaffold.md`](./plans/01-scaffold.md) | Monorepo scaffold, workspaces, TS/vitest/biome config, git init | — |
| 2 | [`plans/02-protocol-package.md`](./plans/02-protocol-package.md) | `@cline-remote/protocol`: frames, domain types, RPC registry, parsers + tests | 1 |
| 3 | [`plans/03-server-core.md`](./plans/03-server-core.md) | Server config, logging, SQLite schema/repos, auth (password, cookie, pairing token, rate limit), health, static SPA host | 2 |
| 4 | [`plans/04-agent-channel.md`](./plans/04-agent-channel.md) | `/ws/agent`, machine registry, agent connection RPC, pairing routes, fake agent (basic) | 3 |
| 5 | [`plans/05-browser-relay.md`](./plans/05-browser-relay.md) | `/ws/browser`, subscriptions, command allow-list relay, event buffer/replay, approval lifecycle, smoke test | 4 |
| 6 | [`plans/06-agent-core.md`](./plans/06-agent-core.md) | Agent building blocks: config, `AgentRuntime` interface, event normalizer, transcript mapper, session-input builder, approval broker + tests | 2 |
| 7 | [`plans/07-agent-hub-runtime.md`](./plans/07-agent-hub-runtime.md) | Real Cline integration: `ClineHubRuntime` (`ClineCore` hub mode), WS client, `runAgent`, CLI/bin | 5, 6 |
| 8 | [`plans/08-web-foundation.md`](./plans/08-web-foundation.md) | Web scaffold (Vite/React/Tailwind), HTTP client, `BrowserSocket`, zustand store, `chat-reducer`, Login + AppShell | 5 |
| 9 | [`plans/09-web-features.md`](./plans/09-web-features.md) | Machines sidebar + pairing dialog, session list, composer, chat view (markdown/tool cards/reasoning), approval modal/queue, banners | 8 |
| 10 | [`plans/10-docker-and-docs.md`](./plans/10-docker-and-docs.md) | Dockerfile (`server` + `agent` targets), compose, healthcheck, README, env reference, security notes | 7, 9 |
| 11 | [`plans/11-verification.md`](./plans/11-verification.md) | Real-Cline verification matrix, troubleshooting, final quality gate | 10 |

**Grouping rationale:** step 1 (scaffold) is small but kept separate because every later file assumes its exact layout; steps 6 and 7 (agent) and 8 and 9 (web) were each split because they are large; Docker + docs are grouped in file 10; real-Cline verification + release gate are grouped in file 11.

---

## 6. Testing strategy

- **Unit (vitest, colocated `*.test.ts`)**: protocol schema round-trips and RPC validation; event normalizer table tests; approval broker (fake timers); agent WS client (backoff, heartbeat, RPC correlation); server auth primitives; relay (allow-list, fan-out, replay, approvals); DB repos (`:memory:`); web `chat-reducer`.
- **Integration**: `apps/server/test/integration.test.ts` — real Fastify server on an ephemeral port, real `ws` clients for agent (with `FakeRuntime`) and browser (cookie from `/api/auth/login`): login → pair → connect → create → stream → approve → done; plus reject, abort, reconnect+replay, token revocation, duplicate-agent handling.
- **Smoke**: `npm run smoke` (`scripts/smoke.ts`) — no LLM calls, CI-safe.
- **Manual/E2E**: real Cline on this machine (step 11 matrix); `docker build` + `docker compose up` + `/healthz`.

**Commands (run at each milestone)**

```
npm run typecheck
npm run test
npm run build
npm run smoke
docker build -t cline-remote . ; docker compose up -d ; curl http://localhost:8080/healthz
```

---

## 7. Definition of done (whole project)

1. `docker compose up -d` on machine A serves the SPA on `:8080`; login works with `CLINE_REMOTE_ADMIN_PASSWORD`.
2. On machine B: `npx cline-remote-agent --server https://… --token <pairing token> --workspace <repo>` (or the `agent` Docker target) connects outbound and shows **online** in the UI.
3. From the browser: create a session, watch streamed text/reasoning/tool cards, approve one tool call and reject another, abort a turn, stop/delete a session, reload mid-turn and re-hydrate, revoke the machine token and see it disconnect.
4. `npm run typecheck && npm run test && npm run build && npm run lint && npm run smoke` all green; Docker image runs non-root with a `/data` volume.
5. README covers quickstart, pairing, TLS/reverse-proxy guidance, security model, and limitations.

