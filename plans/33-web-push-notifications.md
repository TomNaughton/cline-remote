# Plan 33 — Web Push notifications (approvals & background turns)

## Problem

Approval prompts expire after 10 minutes (treated as rejected) and turns finish in the background
— but the web app only shows in-app toasts. Anyone who switched tabs or put the phone down misses
approval requests and completions. Cline notifies (OS notifications) for approvals and
long-running commands; the web UI has no equivalent.

## Groundwork (standards, no repo dependency)

- Web Push: `PushManager.subscribe({ applicationServerKey })` in the browser, a service worker
  `push` event, and an HTTP POST to the subscription's endpoint (RFC 8030) with a VAPID JWT
  (RFC 8292, ES256) and (optionally) AES128GCM payload encryption (RFC 8291). Implement VAPID +
  payload encryption with `node:crypto` (≈ 150 LOC, unit-testable against fixed vectors) instead
  of adding `web-push` — consistent with the repo's no-extra-dependency style.
- The server already owns: SQLite + `meta` table (like the cookie secret), the browser WS
  (`relay.ts` emits `approval.requested` and `turn.done`), and the auth cookie.
- Push requires a secure context (`https://` or `localhost`) — same constraint as cookies/TLS.

## Changes

### Server (`apps/server`)

- `src/push/vapid.ts` (new): `ensureVapidKeys(db)` — generate/load P-256 keypair, persist public
  key + private JWK in `meta`; `signVapidJwt(audience, subject, keys)` (ES256, 12 h expiry);
  `encryptPayload(subscription, payload)` (RFC 8291 aes128gcm) + `sendPush(subscription, payload)`
  using `fetch`. Unit-tested: JWT shape/claims/verification, key round-trip, encryption round-trip
  with a local decryptor.
- `src/db` migration: table `push_subscriptions { id, endpoint UNIQUE, p256dh, auth, created_at,
  notify_on_done INTEGER }`.
- Routes (cookie auth, same origin): `GET /api/push/key` → `{ publicKey }`;
  `POST /api/push/subscribe { subscription, notifyOnDone? }`; `POST /api/push/unsubscribe
  { endpoint }`; `GET /api/push/status` → `{ subscribed: boolean, notifyOnDone }`.
- Relay hook (`relay.ts`): when broadcasting `approval.requested` → `pushToAll({ kind:
  "approval", machineId, machineName, sessionId, sessionTitle?, approvalId, text: "<tool> wants to
  run" }, ttl: 600)`; on `turn.done`/`turn.error` → push only to subscriptions with
  `notify_on_done = 1` (`{ kind: "turn.done" | "turn.error", … }`).
- Pruning: delete subscriptions on 404/410 responses; cap body size; never include tool input in
  the payload (approval text only names the tool + a short summary).

### Web (`apps/web`)

- `public/sw.js` (new service worker):
  - `push` → `event.data.json()`; check `clients.matchAll({ type: "window", includeUncontrolled:
    true })` for a visible focused client of the app origin → skip showing if user is looking;
    else `showNotification(title, { body, tag: kind+id, data: payload, actions: [Approve, Reject]
    for approvals, icon/badge })`;
  - `notificationclick` → focus an existing client or `openWindow("/?approval=<id>&session=<id>")`;
    "Approve"/"Reject" actions open the app deep-linked to the approval (the browser cannot answer
    the approval from the SW without an authenticated socket — the app handles it on load).
  - A tiny `message` handler for `skipWaiting`/`clientsClaim`.
- Registration (`src/lib/push.ts`): `enablePush()` — check secure context + `serviceWorker` +
  `PushManager`, request permission, `subscribe({ applicationServerKey })`, POST subscription;
  `disablePush()` — unsubscribe + POST unsubscribe. Pure helpers (`urlBase64ToUint8Array`,
  `subscriptionToJson`) unit-tested.
- Settings entry (from the header menu or Customisation dialog): "Notifications on this device"
  toggle, "Also notify when a turn finishes" checkbox; status line when unsupported (no HTTPS, no
  permission).
- Deep link: on boot, `?approval=<id>` selects the matching session/machine (from pending
  approvals) so the approval modal opens immediately; `?session=<id>` opens that session.

## Tests

- `apps/server/test/push/vapid.test.ts`: JWT claims + ES256 verify with the public key; payload
  encryption round-trip; `sendPush` with `fetch` mocked (404 → subscription pruned).
- `apps/server/test/routes/push-routes.test.ts`: subscribe/unsubscribe/status, auth required.
- `apps/server/test/relay/*`: hooks fire on approval requested / turn.done with `notifyOnDone`.
- `apps/web/src/lib/push.test.ts`: base64url helpers, subscription JSON shape.
- Manual (Chrome + Android/desktop): approve prompt arrives as a notification with actions;
  clicking opens the modal; turn completion notification appears on a hidden tab only.

## Trade-offs / notes

- iOS Safari requires the PWA to be installed to Home Screen (platform limit) — show a hint.
- Payloads carry only ids/names; approval details never leave the app (opening the link shows the
  full modal in-app).
- Single admin user: all subscriptions belong to that user; adding users (plan 37) would scope
  subscriptions per user.
