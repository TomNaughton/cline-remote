# Step 03 — Server core (config, DB, auth, health, static host)

Maps to master plan §5 step 3 · Depends on: 02 · Unblocks: 04–05, 08.

## Goal

A bootable Fastify server that loads configuration from env, opens the SQLite database, exposes admin-password login with a signed cookie, `/healthz`, a placeholder SPA, and the shared building blocks (`Database`, repos, auth helpers) that steps 04–05 build on.

## Files

```
apps/server/src/
├─ index.ts            bootstrap: loadConfig → buildServer → listen → log URL + password hint
├─ server.ts           buildServer(config): plugins, routes, static, hooks, close
├─ config.ts           loadConfig(env) + ServerConfig type
├─ log.ts              createLogger(level) → pino instance with redaction
├─ db/database.ts      openDatabase(file) → Database
├─ db/machines-repo.ts
├─ db/audit-repo.ts
├─ auth/password.ts    verifyAdminPassword, generatePassword
├─ auth/session.ts     issueSessionCookie, verifySessionCookie, parseCookies, SESSION_COOKIE
├─ auth/token.ts       generatePairingToken, hashToken
├─ auth/login-rate-limit.ts
├─ routes/auth-routes.ts
├─ routes/health-routes.ts
└─ test/helpers.ts     (test-only) startTestServer() → { url, close, db }
```

## Config (`config.ts`)

```ts
export interface ServerConfig {
  port: number; host: string;                       // PORT=8080, HOST=0.0.0.0
  dataDir: string;                                  // CLINE_REMOTE_DATA_DIR=/data
  adminPassword: string;                            // CLINE_REMOTE_ADMIN_PASSWORD (required in prod)
  adminPasswordGenerated: boolean;
  sessionSecret: string;                            // CLINE_REMOTE_SESSION_SECRET or auto (persisted in meta)
  publicUrl?: string;                               // CLINE_REMOTE_PUBLIC_URL (for Secure cookie + displayed commands)
  cookieSecure: boolean;                            // true when publicUrl starts with https:// or CLINE_REMOTE_COOKIE_SECURE=1
  tls?: { certFile: string; keyFile: string };       // CLINE_REMOTE_TLS_CERT / CLINE_REMOTE_TLS_KEY
  trustProxy: boolean;                              // CLINE_REMOTE_TRUST_PROXY
  approvalTimeoutMs: number;                        // CLINE_REMOTE_APPROVAL_TIMEOUT_MS default 600_000
  logLevel: string;                                 // CLINE_REMOTE_LOG_LEVEL default "info"
  webDistDir: string;                               // CLINE_REMOTE_WEB_DIST or ../../web/dist resolved from module
}
```

Rules: `adminPassword` — if unset and `NODE_ENV !== "production"` generate a random 16-char password, log it once (`adminPasswordGenerated: true`); if unset in production → throw with a clear message. `sessionSecret` — if unset, use/store `meta.session_secret` (generated 32 bytes base64url) so cookies survive restarts. `port` must be 1–65535; invalid env → throw listing the offending var.

## Database (`db/database.ts`)

`node:sqlite` `DatabaseSync`; `openDatabase(file)` creates parent dirs, runs `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;` and idempotent DDL from master plan §2 schema (`machines`, `meta`, `audit_log`, plus the `idx_audit_ts` index). Exposes:

```ts
export class Database {
  constructor(readonly raw: DatabaseSync);
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  close(): void;
}
export function openDatabase(file: string): Database;   // file ":memory:" supported for tests
```

**`db/machines-repo.ts`** — `MachinesRepo(db)` with `create({name, tokenHash})`, `findByTokenHash(hash)`, `findById(id)`, `list()`, `updateAgentInfo(id, info)` (hostname/platform/arch/agentVersion/clineVersion/workspacesJson/hubUrl/hubHealthy/lastSeenAt), `touch(id, ts)`, `revoke(id)`, `rotateToken(id, tokenHash)`. All SQL parameterised; timestamps are `Date.now()` integers. Row↔`MachineRecord` mapping keeps `workspaces_json` parsed to `string[]`.

**`db/audit-repo.ts`** — `AuditRepo(db)` with `append({actor, machineId?, sessionId?, action, detail?})` and `list({limit=100, machineId?})`.

## Auth primitives

- `auth/password.ts`: `verifyAdminPassword(input, expected)` — compare SHA-256 digests with `crypto.timingSafeEqual` (length-independent); `generatePassword()`.
- `auth/session.ts`: cookie name `cr_session`; value = `base64url(JSON{sub,iat,exp}) + "." + base64url(HMAC-SHA256(secret, payload))`; `issueSessionCookie(user, secret, {secure, ttlMs=7d})` returns a `Set-Cookie` string (`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800` + `Secure` when configured); `verifySessionCookie(value, secret)` verifies signature (timing-safe) and expiry; `parseCookies(header)`.
- `auth/token.ts`: `generatePairingToken()` → `crp_` + 32 random bytes base64url (shown once); `hashToken(token)` → sha256 hex (only the hash is stored).
- `auth/login-rate-limit.ts`: `class LoginRateLimiter { check(ip): {allowed: boolean; retryAfterSec?: number}; recordFailure(ip); recordSuccess(ip) }` — 10 failures per 5 minutes per IP, in-memory.

## Routes

| Method | Path | Auth | Behaviour |
|---|---|---|---|
| POST | `/api/auth/login` | none | body `{password}`; rate-limited → 429 `rate_limited`; wrong → 401 `unauthorized`; ok → 200 `{user:{name:"admin"}}` + `Set-Cookie`; audit `auth.login` / `auth.login_failed` |
| POST | `/api/auth/logout` | cookie | clears cookie |
| GET | `/api/auth/me` | cookie | 200 `{user:{name:"admin"}}` or 401 |
| GET | `/healthz` | none | `{ok:true, version, machinesOnline, uptimeSec}` (machinesOnline is 0 until step 04 wires the registry) |

Register a preHandler/auth plugin `requireAuth` that rejects with 401 `{error:"unauthorized"}`; apply it to a scoped plugin for all future `/api/*` routes except `/api/auth/login`.

Body parsing: JSON limit 1 MB. Error handler: `ProtocolError`/known `code` → status map (401/403/404/409/429/400) with `{error: code, message}`; unknown → 500 `internal` (logged, message not leaked).

## Static SPA hosting

- Register `@fastify/static` with `root: config.webDistDir`, `wildcard: false`, `index: ["index.html"]`; serve `index.html` for any `GET` that is not `/api/*`, `/ws/*`, `/healthz` and does not contain a file extension (SPA fallback). If `webDistDir` does not exist (early steps, before step 08), serve a built-in placeholder HTML page that says the web UI is not built yet — so steps 03–05 are testable without the SPA.
- Cache headers: hashed assets under `/assets/*` → `public, max-age=31536000, immutable`; `index.html` → `no-cache`.
- Security headers via `onSend` hook: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a CSP that allows `'self'` plus `connect-src 'self' ws: wss:` (needed for the browser socket).

## `server.ts` and `index.ts`

```ts
// server.ts
export interface BuiltServer { app: FastifyInstance; close(): Promise<void>; registry: MachineRegistry; }
export async function buildServer(config: ServerConfig, deps?: { logger?: Logger; db?: Database }): Promise<BuiltServer>;
```

`buildServer` order: create logger; `openDatabase(join(config.dataDir, "cline-remote.db"))` unless injected; instantiate `MachinesRepo`, `AuditRepo`, `MachineRegistry`; register `@fastify/cookie`; register auth plugin (`requireAuth`) + `/api/auth/*` + `/healthz` + `/api/machines/*` (step 04); register static + fallback; register WS plugins (steps 04–05); return `{ app, close, registry }`.

`index.ts`: `const config = loadConfig(process.env)`; `const built = await buildServer(config)`; `await built.app.listen({ port: config.port, host: config.host })` (Fastify `https` option from `config.tls` with `readFileSync`); log `listening on http(s)://host:port`, `public URL`, and (only when generated) the admin password; handle `SIGINT`/`SIGTERM` → `built.close()`; `npm run dev:server` uses `tsx watch` with `NODE_OPTIONS=--disable-warning=ExperimentalWarning`.

## Tests

- `auth/password.test.ts`: correct/incorrect password; different lengths don't throw.
- `auth/session.test.ts`: issue → verify round-trip; tampered payload/signature rejected; expired rejected; wrong secret rejected.
- `auth/token.test.ts`: token format `crp_…`; `hashToken` stable & not reversible; two tokens differ.
- `auth/login-rate-limit.test.ts`: 10 failures block the 11th with `retryAfterSec`; success resets.
- `db/database.test.ts`: schema idempotent on re-open; `meta` get/set; `MachinesRepo` create/find/update/revoke/rotate; `AuditRepo.append/list`.
- `routes/auth-routes.test.ts` (via `startTestServer`): login 200 + cookie; wrong password 401; 429 after limit; `/api/auth/me` 200/401; logout clears cookie; `/api/machines` 401 without cookie.
- `health.test.ts`: `/healthz` 200 JSON without auth.
- `static.test.ts`: placeholder HTML served at `/`, `/assets/*` cache headers, `/api/unknown` returns JSON 404 (not HTML).

## Definition of done

- `curl http://localhost:8080/healthz` → `{"ok":true,...}`.
- `curl -c c.txt -X POST http://localhost:8080/api/auth/login -H 'content-type: application/json' -d '{"password":"secret"}'` → 200 + `cr_session` cookie; `curl -b c.txt http://localhost:8080/api/auth/me` → 200; without cookie → 401.
- `npm run test` green; `npm run typecheck` green.

