# Plan 37 — Multi-user accounts & roles

## Problem

The server has a **single admin password** (`CLINE_REMOTE_ADMIN_PASSWORD`), no accounts, no roles,
no per-user permissions (README limitation). Every browser session is the same principal: the
audit log has no actor, and anyone with the password can rotate machine tokens or drive any
session. Cline itself has accounts/orgs (enterprise); for the web app the gap is basic user
management.

## Today (code)

- `apps/server/src/auth/*`: constant-time password check, `cr_session` cookie
  (`base64url(payload).HMAC-SHA256`, 7 d), login rate limiter, `requireAuth` hook on `/api/*`,
  cookie check on `/ws/browser` upgrade.
- `db/`: `machines`, `audit` (no actor column beyond a free-form `actor` string), `meta`.
- Audit events (`auth.login`, `machine.token_created`, `approval.approved`, …) — actor currently
  implied.

## Design

- **Roles**: `admin` (everything incl. machines/users/audit), `operator` (sessions, sends,
  approvals, workspace picker; no machine token/rotate/revoke, no user management, no settings
  mutations), `viewer` (read-only: browse sessions/transcripts/approvals visible but cannot
  answer, no sends, no mutations).
- **Compatibility**: on first boot after migration, if `CLINE_REMOTE_ADMIN_PASSWORD` is set and no
  users exist, create user `admin` with that password (scrypt hash) — existing deployments keep
  working with the same credentials.
- Passwords hashed with `node:crypto` scrypt (`N=16384, r=8, p=1`, 16-byte salt, 64-byte key);
  comparison `timingSafeEqual`.

## Changes

### Server (`apps/server`)

- `db/database.ts`: migration →
  - `users { id TEXT PK, username TEXT UNIQUE COLLATE NOCASE, password_hash TEXT, role TEXT
    CHECK(role IN ('admin','operator','viewer')), disabled INTEGER DEFAULT 0, created_at INTEGER,
    updated_at INTEGER }`;
  - `audit.actor` column (nullable TEXT; existing rows NULL).
  - `users` repo: create/findByUsername/list/updatePassword/setRole/disable/delete.
- `auth/password.ts`: add `hashPassword(password)` / `verifyPassword(password, hash)`
  (scrypt, `timingSafeEqual`); keep `verifyAdminPassword` for the migration path only.
- `auth/session.ts`: cookie payload becomes `{ sub: userId, username, role, iat, exp }`; same
  HMAC scheme + secret; `requireAuth` loads the user (disabled → 401), attaches
  `request.user`; new `requireRole(...roles)` pre-handler.
- Routes:
  - `POST /api/auth/login { username, password }` (rate-limit keyed on IP + username; the old
    password-only body accepted only when the `admin` bootstrap password matches — one release of
    grace, with a deprecation log);
  - `GET /api/auth/me` → `{ user: { id, username, role } }`;
  - `POST /api/auth/logout` unchanged;
  - **admin only**: `GET/POST /api/users`, `PATCH /api/users/:id { role?, disabled?, password? }`,
    `DELETE /api/users/:id` (refuse deleting the last admin); `GET /api/audit` (global view).
- Authorization matrix (REST + WS `command` frames in `relay.ts`):
  - viewer → only read-only RPCs (`sessions.list|get|messages`, `providers.catalog|models`,
    `workspace.files|commands|dirs`, `hub.status`, `*` list endpoints); all mutating RPCs and
    `approval.respond` are rejected with `forbidden`;
  - operator → everything except machine management routes (pairing-token/rotate/revoke/delete)
    and user management;
  - admin → all.
- WebSocket: browser socket records the user; `approval.respond`/`command` handlers check role;
  reject with a `notify`/error frame `forbidden` (audited as `auth.forbidden`).
- Audit: every event carries `actor: username`; add `user.created|updated|disabled|deleted`,
  `auth.forbidden`. Audit list endpoint filtered by role (admin only for the global list).
- Config: `CLINE_REMOTE_ADMIN_PASSWORD` kept as the bootstrap secret (docs updated).

### Web (`apps/web`)

- `LoginView.tsx`: username + password fields (username prefilled `admin` when the server says
  single-user bootstrap — optional endpoint `GET /api/auth/mode`).
- `lib/store.ts`: `auth.user` gains `{ id, username, role }`; helpers `can(role, action)` used to
  gate UI: hide/disable machine menu actions for non-admins, read-only composer for viewers
  (textarea disabled with "Viewer role — read only"), approvals for viewers show but buttons
  disabled.
- `components/UsersDialog.tsx` (admin only; header menu): list users (username, role, disabled),
  create user (username, password, role), change role, reset password, disable/delete;
  self-lockout guard (can't delete/demote the last admin).
- Header shows the signed-in username + role.

## Tests

- `apps/server/test/auth/password.test.ts`: scrypt hash/verify, wrong password, malformed hash.
- `apps/server/test/db/users.test.ts`: repo CRUD, unique username case-insensitively.
- `apps/server/test/auth/roles.test.ts`: route matrix (viewer/operator/admin × endpoints),
  last-admin protections, disabled user 401.
- `apps/server/test/integration.test.ts`: login as two users; WS forbidden for viewer mutation.
- `apps/web/src/lib/roles.test.ts`: `can()` matrix.
- Manual: create operator + viewer, verify menus/composer; audit shows usernames.

## Trade-offs / notes

- Sessions/machines are shared across users (no per-user machine visibility in v1); approvals:
  any operator+ can answer, first wins — same as the current multi-browser behaviour.
- Password reset is admin-driven (no email/self-service) — appropriate for a self-hosted tool.
- This is a breaking change for integrations that POST `{ password }` to `/api/auth/login`;
  supported for one release, then removed (README migration note).
