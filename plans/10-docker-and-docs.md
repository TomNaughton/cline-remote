# Step 10 — Docker packaging and documentation

Maps to master plan §5 step 10 · Depends on: 07, 09 · Unblocks: 11.

## Goal

Package the server as a small, non-root Docker image serving the SPA on `:8080` with a `/data` volume, provide an `agent` image target from the same Dockerfile (for users who prefer a container on the Cline machine), a `docker-compose.yml` for one-command startup, and a README that takes a new user from `docker compose up` to a paired, controlled Cline machine.

## Files

```
Dockerfile            multi-stage: deps → build → runtime "server" (default) and "agent" target
docker-compose.yml    server service + named volume + env pass-through
.dockerignore         (from step 01; verify it excludes node_modules, dist, .git, data, plans, *.md except README)
.env.example          all env vars with comments
README.md             quickstart, pairing, architecture, security, troubleshooting, limitations
```

## `Dockerfile` (structure)

```dockerfile
# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS base
ENV NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/agent/package.json   packages/agent/
COPY apps/server/package.json      apps/server/
COPY apps/web/package.json         apps/web/
RUN npm ci

FROM deps AS build
COPY . .
RUN npm run build          # protocol → server → agent → web

FROM base AS prod-deps                  # server runtime deps only (no @cline/core, no vite/react)
COPY package.json package-lock.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/server/package.json      apps/server/
RUN npm ci --omit=dev --workspace @cline-remote/server --workspace @cline-remote/protocol --include-workspace-root=false

FROM base AS server
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 CLINE_REMOTE_DATA_DIR=/data CLINE_REMOTE_WEB_DIST=/app/apps/web/dist
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=build /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY package.json ./
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/server/dist/index.js"]

FROM base AS agent
ENV NODE_ENV=production CLINE_DATA_DIR=/home/node/.cline
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=build /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build /app/packages/agent/dist ./packages/agent/dist
COPY --from=build /app/packages/agent/package.json ./packages/agent/package.json
COPY package.json ./
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/app/packages/agent/dist/cli.js"]
```

Build/verify commands:

```powershell
docker build -t cline-remote .                              # default target = server
docker build -t cline-remote-agent --target agent .
docker run --rm -p 8080:8080 -e CLINE_REMOTE_ADMIN_PASSWORD=change-me cline-remote
docker image ls --format "{{.Repository}} {{.Size}}" | Select-String cline-remote
```

Notes / gotchas:
- `npm ci --omit=dev` with workspaces requires the workspace `package.json` files copied first (done above); verify the resulting tree has no `vite`/`@vitejs`/`fastify` in the agent image and no `@cline/core` in the server image.
- Agent image mounts: `-v ${HOME}/.cline:/home/node/.cline` (credentials + hub data) and `-v <repo>:/workspace`; run with `--workspace /workspace` and `CLINE_DATA_DIR=/home/node/.cline/data` (Cline's data dir is `~/.cline/data`, NOT `~/.cline`). The hub daemon spawns inside the container via the same Node process (`process.execPath`), so no Bun/CLI binary is needed.
- Keep `USER node`; `/data` must be writable by uid 1000 (compose volume inherits from the image).
- Healthcheck only in the `server` target.

## `docker-compose.yml` (structure)

```yaml
services:
  server:
    build:
      context: .
      target: server
    image: cline-remote:latest
    ports: ["8080:8080"]
    environment:
      CLINE_REMOTE_ADMIN_PASSWORD: ${CLINE_REMOTE_ADMIN_PASSWORD:?set in .env}
      CLINE_REMOTE_PUBLIC_URL: ${CLINE_REMOTE_PUBLIC_URL:-}
      CLINE_REMOTE_SESSION_SECRET: ${CLINE_REMOTE_SESSION_SECRET:-}
      CLINE_REMOTE_APPROVAL_TIMEOUT_MS: ${CLINE_REMOTE_APPROVAL_TIMEOUT_MS:-600000}
      CLINE_REMOTE_TRUST_PROXY: ${CLINE_REMOTE_TRUST_PROXY:-}
      CLINE_REMOTE_LOG_LEVEL: ${CLINE_REMOTE_LOG_LEVEL:-info}
    volumes: ["cline-remote-data:/data"]
    restart: unless-stopped
    healthcheck: {test: ["CMD-SHELL", "node -e \"fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""], interval: 30s, timeout: 5s, retries: 3}
volumes:
  cline-remote-data:
```

(If the inline healthcheck in compose duplicates the Dockerfile one, omit it in compose — pick one; the Dockerfile `HEALTHCHECK` is the source of truth.)

## `.env.example` (env reference kept in sync with `config.ts`)

| Variable | Default | Used by | Notes |
|---|---|---|---|
| `CLINE_REMOTE_ADMIN_PASSWORD` | — (required in prod; generated + logged in dev) | server | web UI login |
| `CLINE_REMOTE_SESSION_SECRET` | auto, persisted in `meta` table | server | signs `cr_session` cookie |
| `CLINE_REMOTE_DATA_DIR` | `/data` (image) / `./data` (dev) | server | SQLite + secret storage |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | server | bind |
| `CLINE_REMOTE_PUBLIC_URL` | — | server | shown in pairing commands; switches cookie `Secure` when `https://` |
| `CLINE_REMOTE_COOKIE_SECURE` | derived | server | force `Secure` cookie |
| `CLINE_REMOTE_TLS_CERT` / `CLINE_REMOTE_TLS_KEY` | — | server | direct TLS (paths inside container) |
| `CLINE_REMOTE_TRUST_PROXY` | — | server | `1` when behind a reverse proxy (affects client IP + secure cookies) |
| `CLINE_REMOTE_APPROVAL_TIMEOUT_MS` | `600000` | server | approval expiry (must be ≥ agent's timeout) |
| `CLINE_REMOTE_LOG_LEVEL` | `info` | server, agent | `debug|info|warn|error` |
| `CLINE_REMOTE_WEB_DIST` | resolved `apps/web/dist` | server | SPA directory |
| `CLINE_REMOTE_SERVER` / `CLINE_REMOTE_TOKEN` | — | agent | same as `--server` / `--token` |
| `CLINE_REMOTE_NAME` / `CLINE_REMOTE_WORKSPACE` | hostname / cwd | agent | same as `--name` / `--workspace` |
| `CLINE_DATA_DIR` | `~/.cline` | agent → hub | **must point at the dir holding Cline credentials** |
| `CLINE_HUB_PORT` | core default | hub (spawned by agent) | only if the user already customised it |

## `README.md` outline

1. **What it is** — one-paragraph pitch + the architecture diagram from the master plan.
2. **Quickstart (single host, 2 minutes)**: `cp .env.example .env` (set password) → `docker compose up -d --build` → open `http://localhost:8080` → login → "Add machine" → copy the `npx …` command → run it on the Cline machine → machine turns green → "New session".
3. **Requirements on the Cline machine**: Node ≥ 22 `npx` **or** Docker; Cline provider credentials present (`cline auth` or existing `~/.cline`); a git workspace path.
4. **How pairing works**: token shown once, stored hashed, rotate/revoke from the UI; revoking disconnects immediately.
5. **Exposing it safely**: TLS is mandatory off-localhost — either reverse proxy (Caddy/Traefik/nginx sample snippet with WebSocket upgrade headers) or `CLINE_REMOTE_TLS_*`; `CLINE_REMOTE_TRUST_PROXY=1` behind the proxy; do not expose the agent token endpoint (`/ws/agent`) without TLS.
6. **Security model**: single admin password, signed HttpOnly cookie, rate-limited login; per-machine bearer tokens; approvals require an authenticated browser, are first-decision-wins and expire after 10 minutes (timeout → reject); agent refuses to run tools without a connected approver; audit log of auth/pairing/approval/command events; the server never stores provider API keys (they stay in `~/.cline` on the Cline machine).
7. **Agent options** (`--help` output verbatim) + Docker agent example + systemd/Windows Task Scheduler one-liners.
8. **Environment reference** (the table above).
9. **Architecture & protocol** (short): hub → agent → relay → browser; link to `implementation_plan.md` and `plans/`.
10. **Troubleshooting**: hub won't start (`cline hub status`, stale lock → `cline doctor fix`), no provider configured, port in use, `ExperimentalWarning`, clock skew, TLS errors, agent exit codes (2/3/4/5).
11. **Limitations / roadmap**: VS Code extension not covered (no hub usage); sessions created in a terminal ask for approval in the terminal (hub routes approvals to the owning client); single admin user; no provider-settings editing, MCP, schedules, checkpoints UI yet.
12. **Development**: repo layout, `npm install`, `npm run dev:server|dev:web|dev:agent`, `npm test`, `npm run smoke`, `npm run build`.

## Definition of done

- `docker build -t cline-remote .` and `docker build -t cline-remote-agent --target agent .` succeed; server image runs as `node` (verify `docker run --rm cline-remote id -u` → 1000) and reports `healthy` in `docker ps` within ~40 s.
- `docker compose up -d` + `curl http://localhost:8080/healthz` → `{"ok":true,…}`; UI loads and logs in; `/data` persists machines + audit across `docker compose restart`.
- Server image contains no `vite`/`react`/`@cline/core`; agent image contains no `fastify`.
- README quickstart verified by following it verbatim on a clean shell.

