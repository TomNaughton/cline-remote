# Verification record — cline-remote 0.1.0 (step 11)

This file records the execution of [`plans/11-verification.md`](./plans/11-verification.md): the
quality gate, the real-Cline verification matrix, the defects that only surfaced against the real
hub and the fixes that landed for them.

## Environment

| Item                                                | Value                                                                                         |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Host (server A **and** Cline machine B in this run) | Windows, Node **v24.12.0**, npm 11.6.2                                                        |
| Docker                                              | Docker **29.1.2**, Compose v2.40.3 (Desktop)                                                  |
| Cline runtime                                       | `@cline/core@0.2.3`, existing `~/.cline/data` with provider settings (`openrouter`, `ollama`) |
| Cline CLI (`cline`)                                 | **not installed** on this host — the hub daemon was spawned by the agent (see finding 3)      |
| Workspace                                           | repo root (already in `~/.cline/data/settings/trusted-workspaces.json`)                       |
| Real model used for live turns                      | `openrouter` / `deepseek/deepseek-v4.1-flash-1214` (~$0.0009 per turn)                        |

## Quality gate (all green)

| Command                                                     | Result                                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `npm run typecheck`                                         | pass — protocol, server, agent, web (`tsc --noEmit`)                          |
| `npm run lint`                                              | pass — `biome check .`, 117 files, 0 errors                                   |
| `npm test`                                                  | pass — **32 files / 363 tests** (unit + integration)                          |
| `npm run build`                                             | pass — protocol → server → agent (tsc) + web SPA (`vite build`)               |
| `npm run smoke`                                             | pass — `SMOKE OK` (real Fastify + fake agent + fake browser, no LLM)          |
| `docker build -t cline-remote:0.1.0 .`                      | pass                                                                          |
| `docker build -t cline-remote-agent:0.1.0 --target agent .` | pass                                                                          |
| `docker compose up -d --build` → `GET /healthz`             | `200 {"ok":true,"version":"0.1.0","machinesOnline":0,"uptimeSec":98}`         |
| container identity                                          | `docker exec … id -u` → `1000` (`node`), Node `v24.24.0`, container `healthy` |
| `docker compose down`                                       | pass (container + network removed)                                            |

`package-lock.json` is now in sync with the workspace `package.json` files (see finding 2), so a
clean clone `npm ci` matches the Docker build.

## Real-Cline verification matrix

Executed on the host above with the built server (`PORT=8099`, temp data dir), the **real agent
CLI** (`node packages/agent/dist/cli.js`), the **real local Cline Hub daemon** and the **real
`openrouter` provider**. "Harness" = a scripted browser/WS client driving the same protocol the SPA
uses (login → pairing token → `/ws/browser` → `subscribe` → `command` → `approval.respond`).

| #   | Scenario                                                | Outcome                         | Evidence                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Agent starts with valid token, fresh hub                | **PASS**                        | Harness: `machine online` + `hub.status {healthy:true, coreVersion:"0.2.3"}`. Cold hub spawn on Windows took ~15–40 s (the agent waits up to 45 s, finding 3).                                                                          |
| 2   | Agent starts with a bad/revoked token                   | **PASS**                        | Harness: bogus `crp_…` token → WS close `4403` → agent **exit code 4**, no reconnect loop (verified in 3 runs).                                                                                                                         |
| 3   | Machine without Cline credentials                       | **not exercised**               | Requires an empty `CLINE_DATA_DIR`; code path: `providers.catalog` returns `configured:false` entries → composer disables Send; `sessions.create` fails with `rpc_failed`. Covered by unit tests of the catalog mapping/UI gating.      |
| 4   | Create session (Act, real provider)                     | **PASS**                        | Harness: `sessions.create` → `session.status` → `reasoning.delta` (8) / `assistant.delta` (14) → `tool.started/completed` → `turn.done {finishReason:"completed", iterations:2, usage:…}`.                                              |
| 5   | Approval → **Approve**                                  | **PASS**                        | Harness: `approval.requested {toolName:"read_files"}` → `approval.respond approved:true` → `tool.completed status:"completed"` → turn continued to `turn.done`. Audit: `approval.requested`, `approval.approved`.                       |
| 6   | Approval → **Reject** with reason                       | **PASS**                        | Harness: `approval.requested {toolName:"run_commands"}` → rejected → `tool.completed status:"failed"` → turn ended gracefully (`finishReason:"completed"`). Audit: `approval.rejected`.                                                 |
| 7   | Approval with no browser open (10 min expiry)           | **not exercised live** (10 min) | Covered by server relay tests (`approval-store.test.ts`, `relay.test.ts`) + agent broker tests (fake timers): expiry auto-rejects with `timeout`.                                                                                       |
| 8   | Two browsers, one approves                              | **not exercised live**          | Covered by relay tests (fan-out `approval.resolved` to all subscribed browsers; first decision wins) and integration tests.                                                                                                             |
| 9   | Plan mode session (no writes)                           | **not exercised live**          | `mode` is a session-runtime config (`config.mode` → plan/act prompt + tool set). Switching modes rebuilds the session runtime seeded with the live transcript (`hub-runtime.test.ts`); no write tool was approved in any run.           |
| 10  | `send` follow-up in same session                        | **PASS**                        | Harness: `sessions.send` → `accepted:true` → `assistant.delta "OK"` → `turn.done`; transcript grew 3 → 5 messages (`sessions.messages`).                                                                                                |
| 11  | Abort mid-turn; Stop; Delete                            | **PASS**                        | Harness: `sessions.abort` mid-stream → `turn.done {finishReason:"aborted"}`; `sessions.stop` → `{ok:true}`; `sessions.delete` → `{deleted:true}` and gone from `sessions.list`. Audit: `sessions.abort/stop/delete`.                    |
| 12  | Reload browser mid-turn (rehydrate + replay)            | **PASS (protocol path)**        | Harness: fresh `/ws/browser` with `subscribe {sessionId, since:{…lastSeq-1}}` received the missed event (`replayedSeq === lastSeq`); transcript rehydration via `sessions.messages` verified.                                           |
| 13  | Agent restart                                           | **PASS**                        | Harness: kill agent → `machines offline` → restart → `machines online`; hub reattached from the discovery record (`attached to the running local Cline hub`), sessions still listed, no orphaned approvals.                             |
| 14  | Server restart (`docker compose restart`)               | **not exercised live**          | Cookie signing secret is persisted in the SQLite `meta` table (`session-secret.test.ts`), machines live in SQLite, agent reconnect backoff/keyframes covered by `connection.test.ts` + `run-agent.test.ts`.                             |
| 15  | Revoke token in UI/API                                  | **PASS**                        | Harness: `DELETE /api/machines/:id` → agent exits **4**, audit contains `machine.revoked`, `machine.disconnected` (+ `approval.*`, `sessions.*`).                                                                                       |
| 16  | Session created from the terminal while agent connected | **not exercised**               | `cline` CLI is not installed on this host. Documented behaviour unchanged (hub routes approvals to the owning client; transcript visible remotely).                                                                                     |
| 17  | Hub killed while agent runs                             | **PASS**                        | Harness: kill hub daemon pid → agent's 15 s health probe → `status {hubHealthy:false}` → UI `machines` frame shows `hubHealthy:false`; restarted daemon → `hub.status` live probe healthy and `hubHealthy:true` restored (finding 5).   |
| 18  | Workspace not trusted                                   | **not exercised**               | Repo was already in `trusted-workspaces.json`. Note: `CLINE_TRUST_WORKSPACE` does **not** exist in `@cline/core@0.2.3` (finding 6); trust is the shared list in `~/.cline/data/settings/trusted-workspaces.json`.                       |
| 19  | TLS via reverse proxy                                   | **not exercised live**          | `CLINE_REMOTE_PUBLIC_URL=https://…` → `Secure` cookie + `wss://` pairing commands covered by `config.test.ts`; nginx/Caddy snippets in the README.                                                                                      |
| 20  | Docker-only agent path                                  | **partially verified**          | `cline-remote-agent:0.1.0` image builds and contains the fixed agent (`/app/packages/agent/dist`), `CLINE_DATA_DIR=/home/node/.cline/data`; not executed against the hub in this run (the equivalent `npx`/node path in rows 1–17 was). |

Rows marked _not exercised_ are documented as manual checks / known limitations in the README;
the protocol and server behaviour behind them is covered by the 363 automated tests.

## Defects found during verification and fixed

1. **`CLINE_DATA_DIR` is the Cline _data_ dir (`~/.cline/data`), not `~/.cline`.**
   `@cline/shared/storage` resolves provider settings at `$CLINE_DATA_DIR/settings/providers.json`
   and defaults to `<home>/.cline/data`. The docs, `.env.example`, Dockerfile agent target and the
   pairing dialog's Docker command pointed at `~/.cline`, which would hide all credentials in the
   container. Fixed in `README.md`, `.env.example`, `Dockerfile`,
   `apps/server/src/routes/machine-routes.ts` (also dropped the bogus `:ro` mount),
   `packages/agent/src/cli.ts` help, `implementation_plan.md`, `plans/10-docker-and-docs.md`,
   `plans/11-verification.md`.

2. **`package-lock.json` was out of sync with the workspace `package.json` files.**
   `@types/ws` (devDependency of `apps/server`) was missing from the lock, so `npm ci` in the Docker
   `prod-deps`/`agent-deps` stages failed (`EUSAGE … Missing: @types/ws@8.18.2 from lock file`) and a
   clean clone would have failed too. Regenerated the lock: only the 5 workspace version bumps to
   `0.1.0` plus 177 previously-missing package entries; **no dependency version changed**.
   **Follow-up (caught by a user on a fresh clone):** the scaffold lock also carried an invalid
   empty entry `"node_modules/@smithy/core": {}` (plus 442 entries without `resolved`/`integrity`).
   `npm ci` skips packages with empty entries, so `@cline/core` failed at runtime with
   `Cannot find module '@smithy/core/event-streams'` on a clean `npm ci` (and in the Docker agent
   image). `npm install --package-lock-only` would not repair it (the entry was simply dropped), so
   the lock was regenerated **from scratch in a clean room without `node_modules`**: 683 packages,
   0 invalid, `@smithy/core@3.43.3` resolved with integrity. The only differences vs. the previous
   lock are `@smithy/core` (empty → 3.43.3) and nested `semver`/`lru-cache` re-hoisting — no
   dependency upgrades. Verified with clean-room `npm ci` (agent workspace, `--omit=dev`: 321
   packages, `import('@cline/core')` OK) and a full repo `npm ci` (602 packages) + quality gate.

3. **`@cline/core@0.2.3` cannot spawn a detached hub from the npm package.**
   `ensureDetachedHubServer` launches `node <@cline/core>/dist/entry.js`, but the published tarball
   only ships `dist/hub/daemon/entry.js` (`@cline/core/hub/daemon-entry`) — the child exits with
   `MODULE_NOT_FOUND`, the ensure call times out after 15 s and the agent exits **5** (hub
   unavailable). Fix in `packages/agent/src/hub-runtime.ts`: a `LocalHubDaemonLauncher` seam that
   detects the missing built-in entrypoint, reuses a running hub when its discovery record answers
   `probeHubServer`, otherwise spawns the shipped daemon entrypoint (`--cwd <workspace>`,
   `CLINE_RUN_AS_HUB_DAEMON=1`, detached) and waits (up to 45 s) for the discovery record +
   authenticated `/status` probe. Regression tests: "spawns the shipped hub daemon entrypoint…",
   "reuses a running hub without spawning…".

4. **Sessions were created with Cline's default auto-approve, so no approval was ever requested.**
   `@cline/core` defaults `autoApproveTools` to `true`
   (`toolPolicies: {"*":{autoApprove: autoApproveTools !== false}}`); `buildSessionStartInput` only
   installed a deny policy when the caller passed `autoApproveTools: false`, so every tool
   (`read_files`, `run_commands`, …) executed without hitting our `requestToolApproval` capability.
   Fix in `packages/agent/src/session-input.ts`: the start input always sets
   `toolPolicies: {"*":{autoApprove}}` with `autoApprove = params.autoApproveTools === true`
   (default **false**) and records the effective value in metadata. Regression assertions in
   `session-input.test.ts`.

5. **The UI's hub-unhealthy banner could never appear live.** The server and SPA already handle
   agent `status` frames (`hubHealthy`), but the agent never sent one. Added
   `AgentRuntime.healthCheck?()`, implemented it in `ClineHubRuntime` with `probeHubServer`, and
   added a 15 s poll in `runAgent` that emits `status {hubHealthy}` on transitions; `hub.status` RPC
   now returns live health too. **Second half found while re-testing row 17:** a restarted hub
   daemon issues a _new_ auth token for the same URL, so the old token stays rejected forever.
   `ClineHubRuntime.healthCheck()` now re-reads the discovery records, adopts the new token and
   re-attaches `ClineCore` + `HubUIClient` (`reattach()`), so the agent recovers without a restart.
   Tests: `hub-runtime.test.ts` ("probes the hub endpoint for live health", "re-attaches with the
   restarted hub's new auth token"), `run-agent.test.ts` ("reports hub health transitions as status
   frames…").

6. **`CLINE_TRUST_WORKSPACE=1` does not exist in `@cline/core@0.2.3`.** Workspace trust is the shared
   list `~/.cline/data/settings/trusted-workspaces.json` (`isWorkspaceTrusted`/`trustWorkspace`).
   Corrected the note in `plans/11-verification.md` and documented the real override in the README
   troubleshooting section.

7. **Live updates stopped after an agent (or server) restart — the UI only updated after a page
   refresh** (reported from a real browser session). The agent numbers `session.event` frames with
   an in-memory per-session counter that restarts at 1 when the agent process restarts, while the
   server's relay dropped any frame with `seq <= buffer.lastSeq(session)` as "stale". After an agent
   restart every new event for an existing session was therefore silently dropped; the browser only
   caught up by re-hydrating the transcript on reload. The same class of bug existed for an open tab
   when the **server** restarted (relay seq namespace started over while the client kept its old
   `since`/dedupe cursors). Fixed by making the **relay own the browser-visible sequence**:
   - `apps/server/src/relay/relay.ts`: agent `seq` is used only for dedupe within the current agent
     connection epoch (`handleAgentConnected` / `handleAgentClosed` clear it); the relay assigns a
     monotonically increasing per-session `seq` (`buffer.lastSeq + 1`) for the buffer, broadcasts and
     replay cursors. New `Relay.epoch` (UUID) is sent in the browser `welcome` frame
     (`protocol`: optional `welcome.epoch`; `agent-ws`: new `onAgentConnected` hook wired in
     `server.ts`).
   - `apps/web`: `BrowserSocket` and the store drop their per-session seq cursors when `welcome`
     reports a new epoch (`lib/epoch.ts` helper + test), so a restarted server cannot make fresh
     events look already-seen.
   - `apps/web/src/lib/store.ts`: after `sessions.create` the new session subscribes with
     `since: {sessionId: 0}`, replaying the relay buffer so events that arrived before the
     `sessions.create` reply (e.g. the opening "Thinking" chunk) are not lost.
     Regression tests: `relay.test.ts` ("keeps the browser-visible sequence monotonic across an agent
     restart", "exposes a unique epoch per relay instance"), `agent-channel.test.ts`
     ("invokes onAgentConnected with the machine id after hello"), `browser-ws.test.ts` (welcome
     carries `epoch`), protocol fixture `welcomeWithEpoch`, web `epoch.test.ts`. Verified live in
     Chrome against the real hub: follow-up turns streamed without a refresh after an **agent
   restart** (`FOLLOWUP-OK`, usage, `idle`) and after a **server restart with the page left open**
     (`AFTER-SERVER-RESTART` delta → usage → `idle`).

Incidental observations (no code change): the hub emits a session-level `ended` event _after_ a
Incidental observations (no code change): the hub emits a session-level `ended` event _after_ a
turn's `turn.done` (mapped to a second `turn.done` by the normalizer); the chat reducer tolerates a
`turn.done` while idle. Session checkpoints (`git stash`) are created in the workspace when the repo
is trusted — expected Cline behaviour.

## Troubleshooting quick reference

| Symptom                                    | Likely cause                                                                              | Fix                                                                                                                                                                                                                                               |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent exit 5 / "hub unavailable"           | hub can't spawn, stale lock, or a cold start exceeding the wait                           | `cline hub status`; `cline doctor fix`; check `CLINE_DATA_DIR` points at `~/.cline/data`; re-run (the agent waits 45 s and spawns `dist/hub/daemon/entry.js` directly)                                                                            |
| UI "No provider configured"                | Cline machine has no credentials in its data dir                                          | run `cline auth` there, or start the agent with `--data-dir <dir>` pointing at an existing `…/data` dir                                                                                                                                           |
| Machine stays offline                      | wrong/revoked token, or `http://` server URL against an HTTPS endpoint                    | use the exact command from the pairing dialog; read agent stderr (exit 4 = token)                                                                                                                                                                 |
| Approvals never appear                     | browser not subscribed to that machine; or a client created the session with auto-approve | reselect the machine; check the audit log for `approval.requested`; the web UI's "Auto-approve tools" toggle is on by default, so uncheck it to have sessions ask (the agent only auto-approves when `autoApproveTools: true` is sent explicitly) |
| Hub-unhealthy banner stuck                 | agent offline                                                                             | the banner updates from the agent's 15 s hub-health probe; check the agent log for `hub health changed`                                                                                                                                           |
| `ExperimentalWarning: SQLite`              | `node:sqlite`                                                                             | `NODE_OPTIONS=--disable-warning=ExperimentalWarning` (already set in the image)                                                                                                                                                                   |
| Session rejected / "workspace not trusted" | workspace missing from Cline's trust list                                                 | add the path to `~/.cline/data/settings/trusted-workspaces.json` (shared with the CLI/desktop)                                                                                                                                                    |
| Session missing after hub restart          | hub sessions are live-daemon state                                                        | expected; transcripts stay in `~/.cline/data/sessions`                                                                                                                                                                                            |

## Release checklist

- [x] Verification matrix rows 1–20 pass or are documented (rows 3, 7, 8, 9, 14, 16, 18, 19 manual /
      automated-test coverage; row 20 built + path verified).
- [x] Quality gate green; lockfile in sync (`npm ci` exercised in every Docker stage).
- [x] `implementation_plan.md` and `plans/*` updated with the deviations made during implementation.
- [x] README quickstart re-walked (compose up → `/healthz` → login/pair/agent commands reflect the fixed `CLINE_DATA_DIR`).
- [x] Versions: all workspaces `0.1.0`; Docker tags `cline-remote:0.1.0`, `cline-remote-agent:0.1.0`
      (`cline-remote-agent` stays `private` for now — npm publish optional).
- [x] Known limitations listed in the README (VS Code extension unsupported; terminal-owned session
      approvals stay in the terminal; single admin user; deferred provider-settings/MCP/schedules/checkpoint UI).
- [x] Git history clean; final commit `feat: cline-remote 0.1.0`.
