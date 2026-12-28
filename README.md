# Cline Remote

Check on Cline from your phone, tablet or laptop. **Cline Remote** is an independent, self-hosted web app built on [`@cline/core`](https://www.npmjs.com/package/@cline/core). Your projects and tools stay on the machines where you run Cline.

- **Follow a VS Code session** as the extension saves updates. Choose **Take over in Hub** to continue the conversation from your browser. Use one client at a time to avoid conflicting writes.
- **Start a task in the browser** and review tool requests there. Turn off **Auto-approve tools** before sending your first message. It's on by default for new sessions. Terminal sessions still ask for approval in the original terminal.
- **Switch between machines** in one dashboard. Pick a workspace on each machine, search sessions and compare changes against checkpoints.

[Windows x64 installer](https://github.com/TomNaughton/cline-remote/releases/latest) · [Docker quickstart](#docker-quickstart) · [Phone and remote access](#exposing-it-safely) · [Troubleshooting](#troubleshooting) · [Report an issue](https://github.com/TomNaughton/cline-remote/issues)

## Quickstart

Try it on the computer where you already use Cline. You'll need a configured Cline provider and a project folder you trust. Both setups below start locally. To connect from a phone or another computer, [configure HTTPS](#exposing-it-safely) first.

### Windows x64

1. Download `ClineRemote-Setup-x64.exe` from the [latest release](https://github.com/TomNaughton/cline-remote/releases/latest). The installer is unsigned. To verify the download, run `Get-FileHash .\ClineRemote-Setup-x64.exe -Algorithm SHA256` in PowerShell and compare the hash with `SHA256SUMS.txt` from the same release.
2. Run the installer and open **Cline Remote**. In **General**, select **Website** and **Relay**. Set an admin password. Leave the **Remote pairing** fields blank so the relay pairs automatically.
3. Select **Save and start**. When the tray shows **Website · Running** and **Relay · Connected**, open [the local dashboard](http://127.0.0.1:8080), sign in as `admin` and [try your first session](#try-your-first-session).

The installer includes Node.js and the agent. See the [Windows guide](desktop/README.md) for startup settings or to connect another PC to an existing website.

### Docker quickstart

Run the web server in Docker and the agent on the host so it can use your Cline profile and project paths. You'll need Git, Docker with Compose v2, Node.js 22 or newer and npm. Run these commands from the same terminal.

**1. Clone the repository and create the configuration.** Skip the copy if you already have a `.env` file.

```sh
git clone https://github.com/TomNaughton/cline-remote.git
cd cline-remote
cp .env.example .env
```

In `.env`, replace the example value of `CLINE_REMOTE_ADMIN_PASSWORD` with a long random password. The server creates the `admin` account on first boot. For local access only, change `"8080:8080"` in `docker-compose.yml` to `"127.0.0.1:8080:8080"` before starting the server.

**2. Start the server and build the agent.**

```sh
docker compose up -d --build
npm ci
npm run build:protocol
npm run build --workspace cline-remote-agent
```

Open [the health endpoint](http://127.0.0.1:8080/healthz) and look for `"ok":true`. Then open [the dashboard](http://127.0.0.1:8080) and sign in as `admin` with the password you set in `.env`.

**3. Pair this computer.** Under **Machines**, select **+ Add**, enter a name and select **Generate pairing token**. Save the **Pairing token** securely. It's shown only once. Copy **Run with Node.js 22+** from the dialog. It already includes your token and server address.

Replace `/path/to/project` with the full path to your project on this computer and run the command from the `cline-remote` directory. Here's an example with the token abbreviated.

```sh
node packages/agent/dist/cli.js --server http://127.0.0.1:8080 --token crp_... --workspace "/path/to/project"
```

Keep the terminal open. When the machine appears online, it's ready for a session. To reconnect later, run the same command with the saved token. See [Keep the agent running](#keep-the-agent-running) for background startup or [Docker agent](#docker-agent) to run the agent in a container.

### Try your first session

1. Select the connected machine and **+ New session**. Choose a trusted **Workspace**, then open **Options** to check your provider and model.
2. Clear **Auto-approve tools** before sending a message. To make this the default for future sessions in this browser, turn it off in **Settings → Defaults** too.
3. Try *“Use a tool to list the top-level files in this workspace and explain what the project does. Leave the files unchanged.”* Review the tool request and choose **Approve** or **Reject**.

If the workspace or provider is missing, check the [Cline requirements](#requirements-on-the-cline-machine). For existing VS Code and terminal sessions, see [session limitations](#limitations--roadmap).

**Trying Cline Remote?** [Share feedback or report a bug](https://github.com/TomNaughton/cline-remote/issues/new). Include your OS, setup method and where you started the session (browser, VS Code or terminal). Remove pairing tokens, credentials and private project details from screenshots and logs.

---

## Requirements on the Cline machine

- **Runtime** — The Windows installer and Docker agent include Node.js. To build the agent from source, use Node.js 22 or newer and npm.
- **Provider** — The agent uses Cline's data directory (`~/.cline/data` by default). Use a profile with a configured provider or run `cline auth` as the same user. Set `CLINE_DATA_DIR` if your profile is elsewhere.
- **Workspace** — Choose an existing folder on the machine running the agent. Cline needs to trust the folder before it can run tools. See [Choosing a session workspace](#choosing-a-session-workspace).
- **Network** — The agent opens an outbound WebSocket to the server at `/ws/agent`. For a separate server, use its HTTPS address and set `CLINE_REMOTE_PUBLIC_URL` as described in [Exposing it safely](#exposing-it-safely).

The agent connects to an existing Cline Hub or launches one on demand. The Hub shares session history with the CLI and keeps running when the agent exits.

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

- **Multi-user accounts & roles.** The first boot with `CLINE_REMOTE_ADMIN_PASSWORD` set creates an `admin` account with that password (scrypt hash: `N=16384, r=8, p=1`, 16-byte salt, 64-byte key). `CLINE_REMOTE_ADMIN_PASSWORD` is required in production (the server refuses to start without it when `NODE_ENV=production`, which the Docker image sets); in dev an ephemeral password is generated and logged once. After the first boot, account changes live in the SQLite `users` table, so the env var is only a bootstrap secret and the `admin` account can be renamed/password-reset from the UI.
  - **Why:** one shared password gave every browser the same principal; accounts give each action an actor and let you hand out limited access.
  - **Roles:** `admin` — everything (machines, users, audit, sessions, settings); `operator` — sessions, sends, approvals, workspace picker and machine settings (no pairing-token/rotate/revoke, no user management, no audit); `viewer` — read-only (can browse sessions/transcripts and see pending approvals, but sends, approval answers, mutations and machine/user/settings changes are rejected with `forbidden`).
  - **Migration / compatibility:** on upgrade, if the `users` table is empty the existing `CLINE_REMOTE_ADMIN_PASSWORD` becomes the `admin` account, so current deployments keep working. The legacy password-only `POST /api/auth/login { password }` body is accepted for one release (deprecation warning logged) and will be removed — send `{ username, password }` instead. Existing session cookies from before the upgrade are invalidated (users sign in again).
  - **Limitations:** sessions and machines are shared across users (no per-user visibility in v1); any operator/admin can answer an approval, first wins (same as the previous multi-browser behaviour); password resets are admin-driven (no email/self-service).
- **Rate-limited login.** Failed logins are limited per client IP **and username** (10 failures per 5 minutes); the 11th attempt gets `429` with `Retry-After` until the oldest failure leaves the window. Successful login resets the counter. Behind a reverse proxy set `CLINE_REMOTE_TRUST_PROXY=1` so the limiter sees real client IPs.
- **Signed session cookie.** `cr_session` is `base64url(payload).HMAC-SHA256`, `HttpOnly`, `SameSite=Lax`, `Path=/`, 7-day TTL. The signed payload carries `{ sub: userId, username, role, iat, exp }`; the user row is re-read from the database on every request and WebSocket upgrade, so disabling/deleting an account takes effect immediately (401) and role changes apply without re-login. The signing secret comes from `CLINE_REMOTE_SESSION_SECRET` or is generated on first boot and persisted in the SQLite `meta` table (so sessions survive restarts). `Secure` is set when `CLINE_REMOTE_PUBLIC_URL` is `https://…` or `CLINE_REMOTE_COOKIE_SECURE=1`.
- **Per-machine bearer tokens.** Pairing tokens are random 256-bit values shown once and stored only as SHA-256 hashes. Rotate or revoke them from the UI (admin only); revocation disconnects the agent immediately.
- **Approvals require an authenticated browser.** Tool calls that need approval are broadcast only to subscribed, authenticated browser sockets. First decision wins (`approval.approved` / `approval.rejected` are audited with the deciding user as actor); viewers see pending approvals read-only; a request with no decision expires after `CLINE_REMOTE_APPROVAL_TIMEOUT_MS` (default 10 minutes) and is sent to the agent as a rejection. If the agent disconnects, all pending approvals are cancelled and Cline's tool call is rejected; with no connected approver the agent refuses to run tools.
- **Audit log.** SQLite records `auth.login`, `auth.login_failed`, `auth.logout`, `auth.forbidden`, `user.created`, `user.updated`, `user.disabled`, `user.deleted`, `machine.token_created`, `machine.token_rotated`, `machine.revoked`, `machine.replaced`, `machine.disconnected`, `machine.timeout`, `approval.requested`, `approval.approved`, `approval.rejected`, `approval.expired` and `rpc.timeout`. Every event carries `actor` (the username, or `anonymous`/`system`/`agent`). View per-machine audit from the UI; the global log is admin-only.
- **No provider secrets on the server.** Provider API keys and OAuth tokens stay in `~/.cline` on the Cline machine. The server's database holds machines (name, token hash, timestamps), users (username, scrypt password hash, role, disabled flag), the audit log, and the cookie-signing secret. Provider credentials configured from the web are write-only: the browser never receives stored values (`providers.detail` returns field metadata plus the `configured` flag), and a key is only relayed to the machine inside the authenticated WSS/HTTPS channel when saved.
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

### Worktree sessions

For a new session the workspace picker also offers **New worktree from “<workspace>”…** (CLI
`--worktree` equivalent). The agent creates a detached git worktree under
`~/.cline/worktrees/<slug>` (from the repository at the selected workspace), runs the session
there, and leaves the main checkout untouched. An optional name field next to the picker chip
sets the worktree slug (default: a timestamp slug); the **×** cancels the worktree flag.

The session summary shows a **worktree** badge (hover for the full path and origin workspace),
and its context menu adds **Copy worktree path** plus **Remove worktree…** for idle, non-active
sessions (`workspace.removeWorktree`; refuses paths outside `~/.cline/worktrees` and refuses
worktrees with uncommitted changes unless **Force remove** is ticked). Deleting a session does
not delete its worktree.

A fresh worktree path is not automatically trusted by Cline: if the hub rejects the workspace,
the error names the worktree path — add it to `~/.cline/data/settings/trusted-workspaces.json`.
`git` must be on `PATH` on the agent machine.

### Searching sessions

The **Sessions** sidebar has a filter box above the list. Local filtering is instant and matches
the visible row fields (title, session id, workspace folder name, provider/model, status);
every whitespace-separated word must match. From two characters the sidebar also asks the
selected machine's hub for ranked transcript-content hits (`sessions.search`, debounced 250 ms)
and shows the matching snippet with `<mark>` highlights under the session title — including
sessions older than the loaded page, which appear as minimal rows. Escape or the **×** button
clears the filter; workspace grouping and collapsible headers keep working on the results.

Content search is best effort: a hub without a session index (or an unreachable one) degrades to
the local filter with a single **"Content search is unavailable on this hub."** toast. Search is
scoped to the selected machine and is not persisted.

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

**Plugin slash commands** (contributed by plugins installed on the machine) also appear in the same palette with a `plugin` badge. Running one goes through the machine's hub (`plugins.runCommand`): a direct reply is shown as a toast, and a prompt the command wants submitted continues as the next turn. Plugin lifecycle status and reloads live in the **Plugins** tab of the Customise dialog (`plugins.list` / `plugins.reload`, no hub restart). **Installing plugins is CLI-only** (`cline plugin install <npm|git|local>`) — the web app never downloads third-party code; failed plugins are shown with their error instead of being hidden.

### Providers and the Cline account

**Machine menu → Providers & account** (also reachable from the **Customise** dialog) opens the provider configuration panel for that machine:

- **Provider list** — name, configured badge, current model and reasoning defaults from `providers.json`. Unconfigured providers can be added from the **Add provider…** picker; configured ones show **Edit** and **Models**.
- **Edit** — dynamic form for the provider's fields (API key, base URL, AWS region, …). Secret inputs are write-only: they show a `•••• (set)` placeholder once configured and a blank input keeps the stored value. Only changed fields are sent (`providers.saveSettings`), then the composer catalog refreshes so new models/providers appear immediately.
- **Models** — edit the provider's model list (one id per line; `providers.updateModels`). **Load recommended** fetches the Cline recommended-models feed (`providers.recommended`) and lets you add individual models or all of them. The new list appears in the composer picker after saving.
- **Cline account** — read-only status from `account.current`: signed-in email, active organization, or “Not signed in”. Sign-in and OAuth provider flows (Cline account, Claude Code, Codex) stay CLI-side: run `cline auth` on the machine and refresh the account section.

Credentials stay in `~/.cline/data/settings/providers.json` on the Cline machine. The relay server never stores them, and the browser never receives stored secret values: keys are write-only and only travel to the machine inside the authenticated WSS/HTTPS channel (the same trust model as tool approvals). Every secret field is omitted from `providers.detail`; only metadata plus the provider's `configured` flag cross the wire.

### Context usage and compaction

The composer footer shows a slim **context meter** (`12.4k / 200k · 6 %`) for the active session:

- it uses the input-token count reported by the runtime's last provider request (`usage.updated`)
  and the session model's input budget (from the provider model list: explicit `maxInputTokens`,
  else 90 % of the context window, mirroring Cline core's `resolveEffectiveMaxInputTokens`);
- when the provider catalog has no context window, the meter falls back to a 128k budget and
  labels itself `estimated`;
- colors: neutral below 70 %, amber at 70 %+, red at 90 %+; the tooltip lists tokens, budget,
  aggregate cache tokens and the session's aggregate cost (including subagents/teammates);
- the meter refreshes when a session is opened and after each completed turn
  (`sessions.context`), and is hidden until a request reports usage.

The composer's **Compaction** select (in the session options) chooses **Off / Basic / Agentic**
for the session. The value is persisted in session metadata (`sessions.setCompaction`) and
applied on the next message by rebuilding the session runtime with the new `config.compaction` —
the same one-time rebuild cost as switching Act/Plan mode or flipping auto-approve. New sessions
use the **Compaction** default from **Settings** (Agentic unless changed). Auto-compaction is
driven by Cline core's 90 % budget trigger; when core compacts the transcript, the chat shows a
**Context compacted — N messages summarized** divider (hydrated sessions show the persisted
compaction summary as the same divider).

There is **no manual `/compact` command yet**: `@cline/core@0.2.3` exposes the compaction
configuration and the compaction state sidecar (`session.compaction.get/update`) but no manual
trigger that a hub client can invoke, so `/compact` is deferred (auto-compaction still applies
per the selected strategy).

### Settings

The **Settings** button in the header opens the app's settings pane (saved per device in `localStorage`):

- **Defaults** — what new sessions start with: **Auto-approve tools** (on by default; tools run
  without browser approval), **Allow subagents** (off by default), **Enable agent teams**
  (experimental, off by default and unavailable while auto-approve is on), **Default mode**
  (Act/Plan) and **Compaction** (Off/Basic/Agentic). Every session can still override these in
  the composer.
- **Composer** — **Send with Enter** (desktop): Enter sends and Shift+Enter adds a newline; turn
  it off to require Ctrl/⌘+Enter instead.
- **Notifications** — device Web Push and "notify when a turn finishes" controls (operator+).
- **Reset to defaults** restores the built-in defaults.

The **Notifications** button in the header opens the same pane on its **Notifications** tab.

### Context menus (right-click)

Most surfaces have a right-click menu (and a `⋯` trigger or keyboard path, so nothing depends on a mouse):

| Surface                                 | Options                                                                                                                                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session row                             | **Rename…**, **Abort turn**, **Stop session**, **Take over in Hub** (mirrored non-web sessions), **Copy session ID**, **Copy workspace path**, **Delete session** (arms the inline confirm). Running/offline actions are disabled with the reason as tooltip. |
| Workspace group header                  | **New session in this workspace** (pre-selects the workspace in the composer), **Collapse/Expand group**, **Copy workspace path**                                                                                                                             |
| Machine card                            | **Customise**, **MCP servers**, **Providers & account**, **Chat connectors**, **Schedules**, **Rotate token**, **View audit**, **Copy machine ID**, **Revoke** — the same menu as the card's `⋯` button                                                       |
| Tool call card                          | **Copy input**, **Copy output** (pretty JSON), **Copy error** — for the fields the call has                                                                                                                                                                   |
| Messages                                | Assistant: **Copy message**, **Copy thinking** · user: **Copy text** · error: **Copy error** · thinking block: **Copy thinking**                                                                                                                              |
| Transcript background                   | **Copy conversation as Markdown**, **Jump to latest** (when scrolled up)                                                                                                                                                                                      |
| Notifications, folder picker, audit log | **Copy notification**, **Copy folder path**, **Copy audit entry**                                                                                                                                                                                             |

Rules that apply everywhere:

- The **browser's native menu is kept** on editable fields, links, and whenever text is selected, so
  cut/copy/paste and "copy selection" behave as usual.
- **Touch and keyboard:** session rows and machine cards have a `⋯` button that opens the same menu
  (touch targets are enlarged); on a desktop keyboard the `Context Menu` key or `Shift+F10` opens
  the menu anchored to the focused row/card. Menus are dismissed with Escape, an outside click, or
  scrolling, and focus returns to the trigger.
- Menus clamp to the viewport (flipping above the pointer near the bottom edge) and support
  ArrowUp/Down/Home/End.

---

## Environment reference

Kept in sync with `apps/server/src/config.ts` and `.env.example`. `docker-compose.yml` passes the server variables listed in `.env.example` marked _(compose)_; everything else applies when running the server/agent directly.

| Variable                                         | Default                                         | Used by                | Notes                                                                                                                                                                                                   |
| ------------------------------------------------ | ----------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLINE_REMOTE_ADMIN_PASSWORD`                    | — (required in prod; generated + logged in dev) | server                 | Bootstrap secret: on first boot creates the `admin` account (scrypt). Further accounts are managed in the UI. _(compose, required)_                                                                     |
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

The server hosts the dashboard and relays messages between browsers and paired agents. Each agent connects out to the server and talks to Cline Hub over loopback. The server and agent can run on the same computer or on separate machines.

```text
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

| Endpoint                                                                                                                             | Auth                          | Purpose                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /` (+ static assets)                                                                                                            | none                          | React SPA (built by Vite, served by `@fastify/static`)                                                                                                |
| `GET /healthz`                                                                                                                       | none                          | `{"ok":true,"version":"…","machinesOnline":N,"uptimeSec":N}`                                                                                          |
| `POST /api/auth/login`, `/api/auth/logout`, `GET /api/auth/me`, `GET /api/auth/mode`                                                 | password / cookie / none      | Session management (`cr_session` cookie); `mode` reports single-user bootstrap so the login form can prefill `admin`                                  |
| `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id`, `DELETE /api/users/:id`, `GET /api/audit`                               | cookie, **admin only**        | Account management (last-admin protections) and the global audit log                                                                                  |
| `GET /api/machines`                                                                                                                  | cookie (any role)             | Machine list                                                                                                                                          |
| `POST /api/machines/pairing-token`, `POST /api/machines/:id/rotate-token`, `DELETE /api/machines/:id`, `GET /api/machines/:id/audit` | cookie, **admin only**        | Machine pairing + per-machine audit                                                                                                                   |
| `GET /api/push/key`, `GET /api/push/status` / `POST /api/push/subscribe`, `/api/push/unsubscribe`                                    | cookie (any role / operator+) | Web Push subscription (device settings are operator+ only)                                                                                            |
| `WS /ws/agent`                                                                                                                       | `Authorization: Bearer crp_…` | Agent channel: `hello`/`welcome`, heartbeat, `rpc`/`rpc.reply`, `session.event` (per-session `seq`), approvals, `bye`                                 |
| `WS /ws/browser`                                                                                                                     | cookie                        | Browser channel: `welcome`, `machines`, `subscribe`/`unsubscribe` (with `since`), `command`/`reply`, `session.event`, `approval.*`, `notify`, `error` |

- **Wire protocol version:** `PROTOCOL_VERSION = "1"` on both handshakes; mismatches are rejected (`protocol_mismatch`, close `4400`).
- **Normalized chat events** (one UI vocabulary): `assistant.delta`, `reasoning.delta`, `tool.started`, `tool.updated`, `tool.completed`, `media`, `notice`, `turn.done`, `turn.error`, `session.status`, `session.ended`, `message.upsert`.
- **RPC registry** (allow-listed, zod-validated): `hub.status`, `sessions.list|get|search|messages|create|send|takeOver|abort|stop|delete|updateMetadata`, `providers.catalog|models|detail|saveSettings|add|updateModels|recommended`, `account.current`, `approvals.pending`. `sessions.send` is a dispatch — completion arrives as `turn.done`. `sessions.send` accepts optional `providerId`/`modelId`/`reasonLevel` overrides applied to the session before the turn runs. `sessions.takeOver` adopts a session another client drives into the Hub without sending a prompt (refused while that client is mid-turn). `sessions.search` asks the hub's session index for ranked transcript-content hits and degrades to `rpc_failed` ("Session search unavailable on this hub.") when the hub has no index. `providers.detail` never returns secret values (API keys are write-only through `providers.saveSettings`); `account.current` strips tokens and reports email/organization only.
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
No provider is configured in the Cline data dir used by the hub. Open the machine menu → **Providers & account** to add an API-key provider from the browser (or run `cline auth` on the Cline machine for OAuth providers, then restart the agent).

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
- **Compaction settings are per-session and there is no manual `/compact` yet.** The composer's **Compaction** select (Off / Basic / Agentic) persists `metadata.compaction` and rebuilds the session runtime before the next turn. Manual compaction is deferred because `@cline/core@0.2.3` has no hub-callable manual trigger; auto-compaction follows the selected strategy (Off disables it). When the model metadata reports no context window, the context meter falls back to a 128k budget and shows `estimated`.
- **Auto-approve tools is per-session and applies from the next message.** The composer checkbox starts checked for new sessions (the default can be changed in **Settings**), so tools run without browser approval unless you untick it. Flipping it mid-session rebuilds the session runtime under the same session id (seeded from the live transcript) once before the turn — the same one-time rebuild cost as switching Act/Plan mode. Sessions adopted from another client (e.g. the VS Code extension) keep their recorded policy and require browser approval when no policy is recorded. **Allow subagents** is off by default for new sessions (opt in per session or in **Settings**); agent teams stay off unless enabled and are unavailable while auto-approve is on.
- **Custom workspaces and the folder picker are exposed to the logged-in admin.** Custom paths are validated as absolute existing directories, but any readable directory on the agent machine can be chosen; the folder picker lists directory names (never file names or contents) on that machine. Both are part of the same trust domain as running the agent itself — keep the web UI password strong.
- **`/deep-planning` persists the expanded planning preamble** in the session transcript, so after a reload the user message shows the preamble instead of the typed `/deep-planning` token. `@` mentions cannot resolve paths containing spaces (Cline's mention parser matches `@\S+`).
- **Session search is best effort and per machine.** The sidebar filters loaded sessions locally right away; transcript-content hits come from the selected machine's hub index (`sessions.search`). Older hubs without an index fall back to the local filter with a single toast, and cross-machine search is not attempted (the machine selector is the scope). Sessions outside the loaded page found by content appear as minimal rows.
- **Multi-user accounts are shared-scope in v1.** Roles (`admin`/`operator`/`viewer`) gate capabilities, but sessions and machines are visible to every signed-in user; there is no per-user machine visibility or ownership. Password resets are admin-driven (no email/self-service). The legacy password-only login body is supported for one release and then removed.
- **Deferred features:** provider settings editing/OAuth from the web, MCP server management, schedules/cron, chat connectors, file browser, push notifications.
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
