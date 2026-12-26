# syntax=docker/dockerfile:1.7
#
# Multi-stage build for cline-remote.
#
#   default target "server" — Fastify relay + built SPA on :8080, non-root, /data volume
#   target "agent"          — cline-remote-agent for the machine that runs Cline
#
#   docker build -t cline-remote .
#   docker build -t cline-remote-agent --target agent .
#
# The server image contains only the server/protocol runtime dependencies (no vite, react or
# @cline/core); the agent image contains only the agent/protocol runtime dependencies (no
# fastify, vite or react).

FROM node:24-bookworm-slim AS base
ENV NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app

# ── deps: full workspace install (dev + prod) used to build everything ──────────
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/agent/package.json packages/agent/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund

# ── build: compile protocol → server → agent, bundle the web SPA ────────────────
FROM deps AS build
COPY . .
RUN npm run build

# ── prod-deps: runtime dependencies of the server only ──────────────────────────
FROM base AS prod-deps
COPY package.json package-lock.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/server/package.json apps/server/
RUN npm ci --omit=dev --no-audit --no-fund \
      --workspace @cline-remote/server --workspace @cline-remote/protocol \
      --include-workspace-root=false

# ── agent-deps: runtime dependencies of the agent only ──────────────────────────
FROM base AS agent-deps
COPY package.json package-lock.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/agent/package.json packages/agent/
RUN npm ci --omit=dev --no-audit --no-fund \
      --workspace cline-remote-agent --workspace @cline-remote/protocol \
      --include-workspace-root=false

# ── agent target ────────────────────────────────────────────────────────────────
# `docker build -t cline-remote-agent --target agent .`
FROM base AS agent
ENV NODE_ENV=production \
    CLINE_DATA_DIR=/home/node/.cline/data
COPY --from=agent-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=build /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build /app/packages/agent/dist ./packages/agent/dist
COPY --from=build /app/packages/agent/package.json ./packages/agent/package.json
COPY package.json ./
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/app/packages/agent/dist/cli.js"]

# ── server (default target) ─────────────────────────────────────────────────────
# Keep this stage LAST: without `--target`, Docker builds the final stage, and
# `docker build -t cline-remote .` must produce the server image.
FROM base AS server
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    CLINE_REMOTE_DATA_DIR=/data \
    CLINE_REMOTE_WEB_DIST=/app/apps/web/dist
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
