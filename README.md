# Cline Remote

A self-hosted, Dockerized web application that lets you **see and control Cline sessions running on another machine** from any browser. It is built on Cline's public [`@cline/core`](https://www.npmjs.com/package/@cline/core) **Hub** runtime — no fork of Cline.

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

- The **server** (Docker, machine A) serves the React SPA, authenticates browsers with a password + signed cookie, and relays WebSocket traffic between browsers (`/ws/browser`) and agents (`/ws/agent`).
- The **agent** runs on the machine where Cline lives (machine B). It **dials out** to the server (works behind NAT/firewalls), attaches to or spawns the local **Cline Hub daemon**, creates/drives sessions through `@cline/core` in hub mode, and routes tool-approval requests to the browser.
- The **Cline Hub** keeps binding `127.0.0.1`; it owns sessions, tool execution, provider credentials and checkpoints. Provider API keys never leave the Cline machine.

---

## Quickstart (single host, ~2 minutes)

**Prerequisites:** Docker Engine 24+ (or Docker Desktop) with Compose v2, and a machine that can run Cline (Node ≥ 22 `npx`, or Docker — see [Requirements on the Cline machine](#requirements-on-the-cline-machine)).

1. **Get the code and set a password.**

   ```bash
   git clone <this repo> cline-remote && cd cline-remote
   cp .env.example .env          # PowerShell: Copy-Item .env.example .env
   ```

   Edit `.env` and set `CLINE_REMOTE_ADMIN_PASSWORD` to a long random value (e.g. `openssl rand -base64 32`). This is the only password protecting the web UI.

2. **Start the server.**

   ```bash
   docker compose up -d --build
   curl http://localhost:8080/healthz
   # {"ok":true,"version":"0.1.0","machinesOnline":0,"uptimeSec":1}
   ```

3. **Open `http://localhost:8080`** in a browser and **Sign in** with the password from `.env`.

4. **Add the machine.** In the **Machines** section of the sidebar click **+ Add** (or **Add a machine** when the list is empty), give it a name (e.g. `workstation`), click **Generate pairing token**, and copy the command shown. The token (`crp_…`) is displayed **only once** — the server stores only its SHA-256 hash.

5. **Run the agent on the Cline machine** (machine B). The dialog shows both an `npx cline-remote-agent …` command and a Docker command; use whichever fits:

   ```bash
   # Node >= 22 on the Cline machine, from a build of this repo (the agent is not published to npm yet):
   npm ci && npm run build
   node packages/agent/dist/cli.js --server http://<server-host>:8080 --token crp_... --workspace /path/to/repo

   # ...or the Docker agent image (built from this repo):
   docker build -t cline-remote-agent --target agent .
   docker run --rm \
     -e CLINE_REMOTE_SERVER=http://<server-host>:8080 \
     -e CLINE_REMOTE_TOKEN=crp_... \
     -e CLINE_DATA_DIR=/home/node/.cline/data \
     -v "$HOME/.cline:/home/node/.cline" \
     -v /path/to/repo:/workspace \
     cline-remote-agent --workspace /workspace
   ```

   The machine card turns **green** (online) within a few seconds. If the server is not reachable as `http://localhost:8080` from machine B, set `CLINE_REMOTE_PUBLIC_URL` in `.env` so the dialog shows the right address (see [Exposing it safely](#exposing-it-safely)).

6. **Start a session.** Select the machine, click **+ New session**, pick provider/model (populated from the Cline machine's configured providers), type a prompt and send. Streamed text, reasoning, and tool cards appear live. When Cline asks to run a tool, an approval dialog opens — **Approve** or **Reject** (first decision wins; after 10 minutes a pending request expires and is treated as rejected). **Abort** stops the current turn, **Stop** ends the session, and the trash icon deletes it.

> **Note on `npx cline-remote-agent`:** the pairing dialog prints an `npx cline-remote-agent --server … --token … --workspace …` command. The `cline-remote-agent` package is currently `private` and not published to npm, so until it is published, either build it from this repo (above) or use the Docker agent image — the CLI flags are identical.

---

## Requirements on the Cline machine

- **Node ≥ 22** (for `node packages/agent/dist/cli.js` / `npx`) **or** Docker (for the `agent` image target). The agent spawns the Cline Hub daemon with the same Node binary (`process.execPath`) — no Bun or `cline` CLI binary is required.
- **Cline provider credentials** in the Cline data directory (`~/.cline/data` by default — the folder holding `settings/`, `sessions/`, `db/`; overridable via `CLINE_DATA_DIR`): run `cline auth` there, or use any machine where Cline (CLI or desktop) is already configured. The agent sets `CLINE_DATA_DIR` _before_ spawning the hub, so the hub uses the same credentials.
- **A workspace directory** — the repo/folder Cline should work in (a git repository is recommended so changes are reviewable). It must exist before the agent starts.
- Outbound network access to the server's `/ws/agent` endpoint (HTTPS/WSS if the server is exposed over TLS).

The agent attaches to a Cline Hub that is already running (e.g. started by your `cline` CLI) or spawns a detached one on demand. The hub daemon is shared with your CLI/desktop and is **not** stopped when the agent exits. See [Limitations](#limitations--roadmap) for what that implies for terminal sessions.

---

## How pairing works

1. **+ Add** in the Machines sidebar calls `POST /api/machines/pairing-token`, which creates a machine row and returns a fresh token: `crp_` + 32 random bytes (base64url). The plaintext is shown **once**; the database stores only `sha256(token)`.
2. The agent sends the token as `Authorization: Bearer crp_…` on the WebSocket upgrade to `/ws/agent`. The server hashes it, looks up the machine row, and rejects unknown or revoked tokens (close code `4403`).
3. A second agent connecting with the same token **replaces** the first one (the old socket is closed with `4409`, audited as `machine.replaced`). Agent restarts are therefore safe: just re-run the agent.
4. **Rotate token** (machine card menu → _Rotate token_) issues a new token, disconnects the current agent immediately, and shows the new connect command. Re-run the agent with the new token.
5. **Revoke** (machine card menu → _Revoke_) disables the machine: the connected agent is closed with `4403` and exits with code 4; the token can no longer connect. The machine row is kept for the audit trail.
6. **View audit** (machine card menu → _View audit_) shows the audit log for that machine: auth events, token creation/rotation/revocation, connect/disconnect/replace/timeout, approval requested/approved/rejected/expired, and RPC timeouts.

---

## Exposing it safely

**TLS is mandatory off localhost.** Both the session cookie and the agent bearer token would otherwise travel in plaintext. Pick one of:

### Option A — reverse proxy (recommended)

Terminate TLS at Caddy/Traefik/nginx in front of the server. Set in `.env`:

```dotenv
CLINE_REMOTE_PUBLIC_URL=https://cline.example.com
CLINE_REMOTE_TRUST_PROXY=1
```

`CLINE_REMOTE_PUBLIC_URL` makes the pairing dialog show `https://…` commands and marks the `cr_session` cookie `Secure`. `CLINE_REMOTE_TRUST_PROXY=1` makes Fastify trust `X-Forwarded-*` headers for client IP (login rate limiting) and secure cookies.

Caddy (automatic HTTPS — proxies WebSocket upgrades automatically):

```caddyfile
cline.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

nginx — the upgrade headers are required for `/ws/agent` and `/ws/browser`:

```nginx
server {
    listen 443 ssl;
    server_name cline.example.com;
    ssl_certificate     /etc/letsencrypt/live/cline.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/cline.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;   # long-lived WebSockets
    }
}
```

### Option B — direct TLS in the server

Mount certificate files into the container and point the server at them (see the commented lines in `docker-compose.yml`):

```dotenv
CLINE_REMOTE_TLS_CERT=/certs/fullchain.pem
CLINE_REMOTE_TLS_KEY=/certs/privkey.pem
CLINE_REMOTE_PUBLIC_URL=https://cline.example.com
```

`CLINE_REMOTE_TLS_CERT` and `CLINE_REMOTE_TLS_KEY` must be set together; the server then listens with HTTPS/WSS on `PORT`.

**Do not expose `/ws/agent` without TLS** — the pairing token is a bearer credential. Keep `/healthz` public if you need liveness probes; everything else behind `/api/*` and `/ws/browser` requires the session cookie.

---

## Security model

- **Single admin password.** `CLINE_REMOTE_ADMIN_PASSWORD` is required in production (the server refuses to start without it when `NODE_ENV=production`, which the Docker image sets). In dev an ephemeral password is generated and logged once. The password is compared in constant time.
- **Rate-limited login.** Failed logins are limited per client IP (10 failures per 5 minutes); the 11th attempt gets `429` with `Retry-After` until the oldest failure leaves the window. Successful login resets the counter. Behind a reverse proxy set `CLINE_REMOTE_TRUST_PROXY=1` so the limiter sees real client IPs.
- **Signed session cookie.** `cr_session` is `base64url(payload).HMAC-SHA256`, `HttpOnly`, `SameSite=Lax`, `Path=/`, 7-day TTL. The signing secret comes from `CLINE_REMOTE_SESSION_SECRET` or is generated on first boot and persisted in the SQLite `meta` table (so sessions survive restarts). `Secure` is set when `CLINE_REMOTE_PUBLIC_URL` is `https://…` or `CLINE_REMOTE_COOKIE_SECURE=1`.
- **Per-machine bearer tokens.** Pairing tokens are random 256-bit values shown once and stored only as SHA-256 hashes. Rotate or revoke them from the UI; revocation disconnects the agent immediately.
- **Approvals require an authenticated browser.** Tool calls that need approval are broadcast only to subscribed, authenticated browser sockets. First decision wins (`approval.approved` / `approval.rejected` are audited); a request with no decision expires after `CLINE_REMOTE_APPROVAL_TIMEOUT_MS` (default 10 minutes) and is sent to the agent as a rejection. If the agent disconnects, all pending approvals are cancelled and Cline's tool call is rejected; with no connected approver the agent refuses to run tools.
- **Audit log.** SQLite records `auth.login`, `auth.login_failed`, `auth.logout`, `machine.token_created`, `machine.token_rotated`, `machine.revoked`, `machine.replaced`, `machine.disconnected`, `machine.timeout`, `approval.requested`, `approval.approved`, `approval.rejected`, `approval.expired` and `rpc.timeout`. View it per machine from the UI.
- **No provider secrets on the server.** Provider API keys and OAuth tokens stay in `~/.cline` on the Cline machine. The server's database holds only machines (name, token hash, timestamps), the audit log, and the cookie-signing secret.
- **Hardening.** The server sends `Content-Security-Policy` (`default-src 'self'`, no inline scripts, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. Request bodies are capped at 1 MiB. The Docker image runs as the non-root `node` user (uid 1000) with only a `/data` volume.

---

## Agent options

`cline-remote-agent --help` (verbatim):

```text
cline-remote-agent — connect a Cline Hub on this machine to a cline-remote server

Usage:
  cline-remote-agent --server <url> --token <crp_...> [options]

Options:
  --server <url>              Relay URL, http(s):// or ws(s):// (env: CLINE_REMOTE_SERVER)
  --token <token>             Pairing token starting with crp_ (env: CLINE_REMOTE_TOKEN)
  --name <name>               Display name (env: CLINE_REMOTE_NAME, default: hostname)
  --workspace <dir>           Workspace root, repeatable to offer several (env: CLINE_REMOTE_WORKSPACE, default: cwd)
  --data-dir <dir>            Cline data dir, usually ~/.cline/data; sets CLINE_DATA_DIR (env: CLINE_DATA_DIR)
  --hub-url <url>             Attach to a specific Cline hub endpoint (requires --hub-token)
  --hub-token <token>         Auth token for --hub-url
  --no-spawn-hub              Do not spawn a hub; require an already running one
  --approval-timeout-ms <ms>  Tool approval timeout (default: 600000)
  --insecure                  Skip TLS certificate verification (development only)
  --log-level <level>         debug | info | warn | error (env: CLINE_REMOTE_LOG_LEVEL)
  --help                      Show this help
  --version                   Print the agent version

Exit codes:
  0 clean · 1 unexpected · 2 bad config · 3 protocol mismatch · 4 token revoked · 5 hub unavailable
```

Precedence is **CLI flag → environment variable → default**. `--approval-timeout-ms` should be ≤ the server's `CLINE_REMOTE_APPROVAL_TIMEOUT_MS` so the browser-side expiry fires first.

### Docker agent

```bash
docker build -t cline-remote-agent --target agent .

docker run --rm \
  -e CLINE_REMOTE_SERVER=https://cline.example.com \
  -e CLINE_REMOTE_TOKEN=crp_... \
  -e CLINE_REMOTE_NAME=workstation \
  -e CLINE_DATA_DIR=/home/node/.cline/data \
  -v "$HOME/.cline:/home/node/.cline" \
  -v /path/to/repo:/workspace \
  cline-remote-agent --workspace /workspace
```

- The image sets `CLINE_DATA_DIR=/home/node/.cline/data` and works in `/workspace`; `CLINE_DATA_DIR` is the Cline **data** dir (`~/.cline/data`, holding `settings/`, `sessions/`, `db/`), so mount `~/.cline` read-write at `/home/node/.cline` because the hub daemon stores sessions and checkpoints there.
- The hub daemon spawns inside the container with the same Node process (`process.execPath`) and binds `127.0.0.1` inside the container — no Bun or `cline` binary needed.
- The container runs as uid/gid 1000 (`node`). On Linux, if your host user is not uid 1000, either `sudo chown -R 1000:1000 ~/.cline` or add `--user "$(id -u):$(id -g)"` (the mounted paths must be writable by that user).
- Add `-e CLINE_HUB_PORT=<port>` only if you customised the Cline hub port.

### Keep the agent running

**systemd (Linux user service)** — `~/.config/systemd/user/cline-remote-agent.service`, then `systemctl --user enable --now cline-remote-agent`:

```ini
[Unit]
Description=Cline Remote Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/you/repos/my-project
Environment=CLINE_REMOTE_SERVER=https://cline.example.com
Environment=CLINE_REMOTE_TOKEN=crp_...
Environment=CLINE_REMOTE_NAME=workstation
Environment=CLINE_DATA_DIR=/home/you/.cline/data
ExecStart=/usr/bin/node /home/you/cline-remote/packages/agent/dist/cli.js --workspace /home/you/repos/my-project
Restart=on-failure
RestartSec=5
# Do not loop on bad config (2), protocol mismatch (3) or a revoked token (4).
RestartPreventExitStatus=2 3 4

[Install]
WantedBy=default.target
```

**Windows Task Scheduler** (PowerShell, run once; starts at logon/startup and restarts on failure):

```powershell
$action  = New-ScheduledTaskAction -Execute "node.exe" `
  -Argument "C:\cline-remote\packages\agent\dist\cli.js --server https://cline.example.com --token crp_... --workspace C:\src\my-project" `
  -WorkingDirectory "C:\src\my-project"
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName "ClineRemoteAgent" -Action $action -Trigger $trigger -Settings $settings -User "$env:USERNAME" -RunLevel Highest
```

(Adjust the `node.exe` path with `(Get-Command node).Source` if Node is installed via nvm/volta.)

---

## Sessions: workspaces, `@` mentions and `/` commands

### Choosing a session workspace

A PC connection is workspace-agnostic: the machine card in the **Machines** sidebar is just the
computer running `cline-remote-agent`, and each session records its own workspace. The **Sessions**
sidebar groups sessions by workspace under collapsible headers (folder name, session count, full
path on hover), so sessions in the same workspace stay together even when other workspaces appear
between them in the history.

The agent advertises the workspaces given with `--workspace` (repeatable; the first one is the
default). For a new session the composer shows a **Workspace** picker with those configured
workspaces, every workspace already used by a session on this machine, and a **Custom path…**
entry:

- pick a workspace from the list, or
- choose **Custom path…** and type an absolute directory on the agent machine — or pick it with the **Browse…** folder picker, which lists directories on the agent machine through the `workspace.dirs` RPC (directories only; Home / configured workspaces / Windows drive shortcuts included).

The agent validates the path when the session starts (absolute, existing directory) and the session's `workspaceRoot`/`cwd` become that directory. Active sessions show their recorded workspace read-only. As before, a workspace must be on Cline's shared trust list (`~/.cline/data/settings/trusted-workspaces.json`) for tools to run in it.

### `@` file references

Type `@` in the composer to search the session workspace's files (Cline's own file index — `rg --files --hidden` with a walk fallback). Enter/Tab (or click) inserts `@path/to/file`. On send, Cline core resolves every whitespace-delimited `@path` token that matches a workspace file and attaches the file contents to the turn — the same behavior as the VS Code extension's file mentions. Paths containing whitespace are excluded from suggestions because Cline parses mentions as `@\S+`.

### `/` commands

Type `/` at the start of the message to open the command palette:

| Command                 | What it does                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/deep-planning <task>` | Sends the turn in **Plan** mode with a deep-planning preamble: investigate the codebase, ask clarifying questions, write `implementation_plan.md` to the workspace root, break the work into ordered steps — no code edits until approved. |
| `/plan <task>`          | Sends this message in Plan mode.                                                                                                                                                                                                           |
| `/act <task>`           | Sends this message in Act mode.                                                                                                                                                                                                            |

Workspace **skills** and **workflows** (`.cline/skills`, `.clinerules/skills`, `.claude/skills`, `.agents/skills`, `~/.cline/skills`; workflows in `.cline/workflows`, `.clinerules/workflows`, `~/.cline/workflows`, …) are listed in the same palette as `/skill-name` / `/workflow-name` and pass through as typed — Cline's runtime expands them.

---

## Environment reference

Kept in sync with `apps/server/src/config.ts` and `.env.example`. `docker-compose.yml` passes the server variables listed in `.env.example` marked _(compose)_; everything else applies when running the server/agent directly.

| Variable                                         | Default                                         | Used by                | Notes                                                                                                                                                                                                   |
| ------------------------------------------------ | ----------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLINE_REMOTE_ADMIN_PASSWORD`                    | — (required in prod; generated + logged in dev) | server                 | Web UI login password. _(compose, required)_                                                                                                                                                            |
| `CLINE_REMOTE_SESSION_SECRET`                    | auto, persisted in the `meta` table             | server                 | Signs the `cr_session` cookie. _(compose)_                                                                                                                                                              |
| `CLINE_REMOTE_DATA_DIR`                          | `/data` (image) / `./data` (dev)                | server                 | SQLite database + persisted secret. In compose the container always uses `/data` (the named volume).                                                                                                    |
| `PORT` / `HOST`                                  | `8080` / `0.0.0.0`                              | server                 | Listen address; the image sets both.                                                                                                                                                                    |
| `CLINE_REMOTE_PUBLIC_URL`                        | —                                               | server                 | Shown in pairing commands; `https://` switches the cookie to `Secure`. _(compose)_                                                                                                                      |
| `CLINE_REMOTE_COOKIE_SECURE`                     | derived from `PUBLIC_URL`                       | server                 | `1`/`true` forces the `Secure` cookie flag. _(compose)_                                                                                                                                                 |
| `CLINE_REMOTE_TLS_CERT` / `CLINE_REMOTE_TLS_KEY` | —                                               | server                 | Direct TLS (PEM paths, inside the container if Dockerized). Must be set together. _(compose)_                                                                                                           |
| `CLINE_REMOTE_TRUST_PROXY`                       | —                                               | server                 | `1` behind a reverse proxy (client IP for rate limiting + secure cookies). _(compose)_                                                                                                                  |
| `CLINE_REMOTE_APPROVAL_TIMEOUT_MS`               | `600000`                                        | server                 | Approval expiry in ms; must be ≥ the agent's timeout. _(compose)_                                                                                                                                       |
| `CLINE_REMOTE_LOG_LEVEL`                         | `info`                                          | server, agent          | `debug` \| `info` \| `warn` \| `error`. _(compose)_                                                                                                                                                     |
| `CLINE_REMOTE_WEB_DIST`                          | resolved `apps/web/dist`                        | server                 | SPA directory; the image sets `/app/apps/web/dist`.                                                                                                                                                     |
| `CLINE_REMOTE_SERVER` / `CLINE_REMOTE_TOKEN`     | —                                               | agent                  | Same as `--server` / `--token`.                                                                                                                                                                         |
| `CLINE_REMOTE_NAME` / `CLINE_REMOTE_WORKSPACE`   | hostname / cwd                                  | agent                  | Same as `--name` / `--workspace`.                                                                                                                                                                       |
| `CLINE_DATA_DIR`                                 | `~/.cline/data`                                 | agent → hub            | **Must point at the Cline data dir holding `settings/`/`sessions/`/`db/`** (not `~/.cline` itself); the agent sets it before spawning the hub. The agent image defaults it to `/home/node/.cline/data`. |
| `CLINE_HUB_PORT`                                 | core default                                    | hub (spawned by agent) | Only set if you already customised the Cline hub port.                                                                                                                                                  |
| `NODE_OPTIONS`                                   | `--disable-warning=ExperimentalWarning`         | node                   | Silences the `node:sqlite` experimental warning; set in the Docker image and via `.npmrc` for npm scripts.                                                                                              |

---

## Architecture & protocol

Data flow: **Cline Hub → agent → relay server → browser**, and commands/approvals in reverse.

| Endpoint                                                                                                                                                  | Auth                          | Purpose                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /` (+ static assets)                                                                                                                                 | none                          | React SPA (built by Vite, served by `@fastify/static`)                                                                                                |
| `GET /healthz`                                                                                                                                            | none                          | `{"ok":true,"version":"…","machinesOnline":N,"uptimeSec":N}`                                                                                          |
| `POST /api/auth/login`, `/api/auth/logout`, `GET /api/auth/me`                                                                                            | password / cookie             | Session management (`cr_session` cookie)                                                                                                              |
| `GET /api/machines`, `POST /api/machines/pairing-token`, `POST /api/machines/:id/rotate-token`, `DELETE /api/machines/:id`, `GET /api/machines/:id/audit` | cookie                        | Machine pairing + audit                                                                                                                               |
| `WS /ws/agent`                                                                                                                                            | `Authorization: Bearer crp_…` | Agent channel: `hello`/`welcome`, heartbeat, `rpc`/`rpc.reply`, `session.event` (per-session `seq`), approvals, `bye`                                 |
| `WS /ws/browser`                                                                                                                                          | cookie                        | Browser channel: `welcome`, `machines`, `subscribe`/`unsubscribe` (with `since`), `command`/`reply`, `session.event`, `approval.*`, `notify`, `error` |

- **Wire protocol version:** `PROTOCOL_VERSION = "1"` on both handshakes; mismatches are rejected (`protocol_mismatch`, close `4400`).
- **Normalized chat events** (one UI vocabulary): `assistant.delta`, `reasoning.delta`, `tool.started`, `tool.updated`, `tool.completed`, `media`, `notice`, `turn.done`, `turn.error`, `session.status`, `session.ended`, `message.upsert`.
- **RPC registry** (allow-listed, zod-validated): `hub.status`, `sessions.list|get|messages|create|send|takeOver|abort|stop|delete|updateMetadata`, `providers.catalog|models`, `approvals.pending`. `sessions.send` is a dispatch — completion arrives as `turn.done`. `sessions.send` accepts optional `providerId`/`modelId`/`reasonLevel` overrides applied to the session before the turn runs. `sessions.takeOver` adopts a session another client drives into the Hub without sending a prompt (refused while that client is mid-turn).
- **Reconnect/replay:** the server buffers session events per session; a browser re-subscribing with `since: <lastSeq>` receives the missed events; multiple browsers can watch the same session simultaneously. `seq` on `session.event` is assigned by the server (monotonic per session for its process lifetime — restarting the agent never interrupts live streaming), and `welcome` carries the server `epoch` so clients reset their replay cursors after a server restart.

See [`implementation_plan.md`](./implementation_plan.md) for the master design and [`plans/`](./plans) for the per-step implementation plans.

---

## Troubleshooting

**The agent exits with code 5 (hub unavailable) or logs "Failed to start or find a local Cline Hub".**
The agent could not discover or spawn the Cline Hub. On the Cline machine:

- Run `cline hub status` / `cline hub ensure` and check that a hub starts; a stale lock file can be repaired with `cline doctor fix`.
- Make sure `CLINE_DATA_DIR` (or `--data-dir`) points at the Cline data dir that holds your credentials (`~/.cline/data` by default — the directory containing `settings/providers.json`), and that `cline auth` has been completed there.
- With `--no-spawn-hub`, an already running hub is required; or pass `--hub-url` + `--hub-token` to attach to a specific hub.
- Re-run with `--log-level debug` for the resolved hub endpoint and the spawn errors.
- The agent waits up to 45 s for a freshly spawned hub (cold starts on Windows can take 30 s+); if it still times out, re-run — a hub that did come up late is reused from its discovery record on the next start.
- `@cline/core@0.2.3`'s own `ensureDetachedHubServer` points at a `dist/entry.js` that is not published to npm, so the agent spawns the shipped daemon entrypoint (`@cline/core/hub/daemon-entry`) itself. The daemon is detached and is **not** stopped when the agent exits.

**A session fails with a workspace-trust error.**
Cline only runs tools in folders on its shared trust list (`~/.cline/data/settings/trusted-workspaces.json`, the same list the CLI/desktop use). Add the workspace path there (or trust it from Cline) and retry. There is no environment-variable override for trust in `@cline/core@0.2.3`.

**The machine shows a "Cline hub unhealthy" banner.**
The agent probes the hub every 15 s and reports health changes (`status` frames); the banner clears automatically when the hub answers again. If the hub died (e.g. `cline hub stop`), start it again (`cline hub ensure`) or re-run the agent, which re-attaches or respawns it.

**The composer shows "cline auth" / the provider list is empty.**
No provider is configured in the Cline data dir used by the hub. Run `cline auth` on the Cline machine (or configure Cline desktop/CLI), then restart the agent.

**`EADDRINUSE` / port already in use.**
Another process is using 8080. Change the host side of the port mapping in `docker-compose.yml` (`"8081:8080"`) — inside the container `PORT` stays 8080 — or set `PORT` when running the server directly.

**`ExperimentalWarning` about `node:sqlite`.**
Harmless. The Docker image and `.npmrc` set `NODE_OPTIONS=--disable-warning=ExperimentalWarning`; if you run `node` directly, set the same variable.

**Login says "Too many failed login attempts" (HTTP 429).**
The per-IP limiter blocks after 10 failed attempts in 5 minutes. Wait for `Retry-After` seconds, or restart the server (the limiter is in-memory). Behind a reverse proxy set `CLINE_REMOTE_TRUST_PROXY=1` so clients are not all counted under the proxy's IP.

**The UI shows "Disconnected — sign in again".**
The session cookie is missing, expired (7 days), or the signing secret changed (e.g. the `/data` volume was wiped). Sign in again.

**The machine shows offline although the agent is running.**
Check the agent log for reconnect messages; make sure the agent can reach the server's `/ws/agent` (proxy WebSocket upgrade headers, firewall, TLS), and that the token was not rotated or revoked (revoked tokens exit with code 4).

**TLS / certificate errors.**
Use `--insecure` on the agent only for local development with a self-signed certificate. When behind a proxy, set `CLINE_REMOTE_PUBLIC_URL=https://…` and `CLINE_REMOTE_TRUST_PROXY=1` so cookies are marked `Secure` and the UI connects over `wss://`. The agent accepts `http(s)://` or `ws(s)://` for `--server` and converts them automatically.

**Clock skew.**
Session cookies, approval expiry and TLS certificate validity all depend on wall clocks. Keep the server and the Cline machine synced via NTP; a badly skewed Cline machine can cause certificate verification failures on the agent.

**Permission denied writing `/data` or `~/.cline`.**
The containers run as uid 1000 (`node`). For the server, the named volume inherits ownership from the image (`/data` is owned by `node`). For the Docker agent, the mounted `~/.cline` and workspace must be writable by uid 1000 — see the notes in [Docker agent](#docker-agent).

**Agent exit codes**

| Code | Meaning                                                                     | What to do                                                                          |
| ---- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `0`  | Clean shutdown (SIGINT/SIGTERM, or relay sent `bye`)                        | —                                                                                   |
| `1`  | Unexpected error                                                            | Check the logged error message; re-run with `--log-level debug`                     |
| `2`  | Bad configuration (missing/invalid `--server`, `--token`, `--workspace`, …) | Fix the flags/env; `--help` lists them                                              |
| `3`  | Protocol mismatch (agent/server versions incompatible)                      | Update the agent and the server to the same version                                 |
| `4`  | Token revoked or invalid                                                    | Rotate the token in the UI and re-run the agent with the new one                    |
| `5`  | Hub unavailable                                                             | See the first item above (`cline hub status`, `cline doctor fix`, `CLINE_DATA_DIR`) |

---

## Limitations & roadmap

- **VS Code extension (`claude-dev`) sessions are mirrored live, and taken over on demand.** The extension runs its own in-process controller (it never publishes Hub events), so the agent watches the shared Cline store (`fs.watch` on the sessions dir with a ~150 ms debounce, 1.5 s polling as fallback) and synthesizes `session.status`/`message.upsert` events — cards appear as the extension persists them, and the composer shows the session's recorded provider/model and configured reasoning (from `globalState.json`/`providers.json`). The extension persists each assistant message atomically when a model round-trip finishes, so **mirrored thinking blocks appear per round-trip** (with a "Cline is thinking…" indicator in between) rather than token-by-token. **Take over in Hub** (or sending a prompt) adopts the session into the Hub (seeded from its persisted transcript) so turns, approvals, abort/stop, provider/model/reasoning switches and **token-level reasoning streaming** then run through the Hub — while the extension is still open, both processes can write the same session, so prefer one driver at a time. Token-level thinking from turns VS Code itself runs would need a companion extension bridge (roadmap).
- **Sessions created in a terminal keep prompting for approvals in that terminal.** The Hub routes approval requests to the client that owns the session. Sessions created from the web UI are owned by the agent, so their approvals arrive in the browser. The Hub daemon is shared with your CLI history, so terminal-created sessions appear in the session list.
- **Custom workspaces and the folder picker are exposed to the logged-in admin.** Custom paths are validated as absolute existing directories, but any readable directory on the agent machine can be chosen; the folder picker lists directory names (never file names or contents) on that machine. Both are part of the same trust domain as running the agent itself — keep the web UI password strong.
- **`/deep-planning` persists the expanded planning preamble** in the session transcript, so after a reload the user message shows the preamble instead of the typed `/deep-planning` token. `@` mentions cannot resolve paths containing spaces (Cline's mention parser matches `@\S+`).
- **Single admin user.** One password, no accounts, roles, or per-user permissions.
- **Deferred features:** provider settings editing/OAuth from the web, MCP server management, schedules/cron, chat connectors, checkpoints/diffs UI, file browser, push notifications.
- **`cline-remote-agent` is not published to npm yet** (the package is `private`); build it from this repo or use the Docker `agent` target.
- **Hub daemon spawned from the npm package.** `@cline/core@0.2.3`'s built-in detached-hub spawner points at a `dist/entry.js` that is not in the published tarball, so the agent spawns `@cline/core/hub/daemon-entry` itself (up to 45 s wait on cold start). The daemon is shared with your CLI/desktop and is **not** stopped when the agent exits.
- **SQLite via built-in `node:sqlite`** (Node ≥ 22). If that causes trouble, `apps/server/src/db/database.ts` can be swapped to `better-sqlite3` without changing the repository interfaces.

---

## Development

Repository layout:

```
cline-remote/
├─ implementation_plan.md      master design
├─ plans/                      per-step implementation plans
├─ packages/
│  ├─ protocol/                @cline-remote/protocol — zod frames, domain types, RPC registry
│  └─ agent/                   cline-remote-agent — hub runtime, approvals, WS client, CLI
├─ apps/
│  ├─ server/                  @cline-remote/server — Fastify relay, auth, SQLite, static SPA host
│  └─ web/                     @cline-remote/web — React 19 SPA (Vite + Tailwind v4)
├─ scripts/                    fake-agent.ts (dev harness), smoke.ts (end-to-end smoke)
├─ Dockerfile                  multi-stage: `server` (default) and `agent` targets
└─ docker-compose.yml          server service + named `/data` volume
```

Requirements: Node ≥ 22 (developed on Node 24), npm ≥ 10. No Bun/pnpm.

```bash
npm install              # install all workspaces
npm run typecheck        # tsc --noEmit across all workspaces
npm run lint             # biome check .
npm test                 # vitest (unit + integration, colocated *.test.ts)
npm run build            # protocol → server → agent → web
npm run smoke            # real server + fake agent + fake browser, no LLM calls; prints SMOKE OK

npm run dev:server       # builds protocol, then tsx watch apps/server/src/index.ts
                         # (in dev a random admin password is generated and logged once; data in ./data)
npm run dev:web          # Vite dev server on :5173, proxies /api and /ws to localhost:8080
npm run dev:agent        # scripted fake agent (no Cline install or API key needed)
```

The dev flow is: `npm run dev:server` in one terminal, `npm run dev:web` in another, open `http://localhost:5173`, log in with the password printed by the server, add a machine, and run `npm run dev:agent -- --server http://localhost:8080 --token crp_...` in a third. The fake agent is scripted (no Cline install or API key needed); `--script approve|reject|slow` controls how it answers tool-approval requests (`slow` is the default and waits for the browser).

Docker build/verify:

```bash
docker build -t cline-remote .                              # default target = server
docker build -t cline-remote-agent --target agent .         # agent image for the Cline machine
docker run --rm cline-remote id -u                          # 1000 (non-root `node` user)
docker run --rm -p 8080:8080 -e CLINE_REMOTE_ADMIN_PASSWORD=change-me cline-remote
docker compose up -d --build && curl http://localhost:8080/healthz
```

- The **server** image contains only the server/protocol runtime dependencies — no `vite`, `react` or `@cline/core`.
- The **agent** image contains only the agent/protocol runtime dependencies — no `fastify`, `vite` or `react`.
- Both images run as `node` (uid 1000). The server image declares `/data` as a volume and a `HEALTHCHECK` that probes `/healthz` (also used by `docker compose`).
- `.dockerignore` keeps `node_modules`, `dist`, `.git`, `data`, `plans`, `*.md` (except this README), and `.env*` (except `.env.example`) out of the build context.
