# Plan 34 — Chat connectors management

## Problem

Cline's CLI connects bot channels — Telegram, Slack, Discord, Google Chat, WhatsApp, Linear —
so you can drive Cline from chat (`cline connect <channel> …`, `--stop`, `--restart`, access
control via `--hook-command`). The Hub owns the connector runtime and exposes
`connector.channels` (configs + status), `connector.configure`, `connector.delete_config`,
`connector.start`, `connector.stop`, `connector.supervised`; core types:
`ConnectorChannelsResponse`, `ConnectorStartResult`. The web app has none of it (deferred).

## Groundwork verified in `@cline/core@0.2.3`

- `connectorHandlers` (`hub/server/handlers/connector-handlers.d.ts`): channels payload,
  configure/delete config, start/stop supervised connector (`{ stopped, channel, instanceId }`).
- Per-channel required fields (from the CLI docs): Telegram `botToken` (+ optional allowed user
  id); Slack `botToken` + `signingSecret` + `baseUrl` **or** Socket Mode app token; Discord
  `applicationId` + `botToken` + `publicKey` + `baseUrl`; Google Chat `credentialsJson` + `baseUrl`;
  WhatsApp `phoneNumberId` + `accessToken` + `appSecret` + `verifyToken` + `baseUrl`; Linear
  `apiKey` + `webhookSecret` + `baseUrl`.
- Connectors need the Hub running and (except Slack socket mode) a publicly reachable `baseUrl`
  for webhooks.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`:
  - `ConnectorChannelSchema { channel: "telegram" | "slack" | "discord" | "gchat" | "whatsapp" |
    "linear" | string, configured: boolean, running: boolean, status?: "running" | "stopped" |
    "error", error?: string, fields: Array<{ key: string; required: boolean; secret: boolean;
    value?: string }> }` — **secret fields return presence only** (`value` only for non-secret
    fields like `baseUrl`).
  - `ConnectorStartResultSchema { ok: boolean, channel: string, error?: string }`.
- `rpc.ts`:
  - `connectors.channels {}` → `{ channels: ConnectorChannel[] }`;
  - `connectors.configure { channel, config: Record<string, string> }` (secrets write-only) →
    `{ channels }`;
  - `connectors.delete { channel }` → `{ channels }`;
  - `connectors.start { channel }` → `{ result: ConnectorStartResult, channels }`;
  - `connectors.stop { channel }` → `{ channels }`.

### Agent (`packages/agent`)

- `connectors.ts` (new): wrap `nodeHub.command("connector.channels" | "connector.configure" |
  "connector.delete_config" | "connector.start" | "connector.stop", …)`; map
  `ConnectorChannelsResponse` → the redacted view (drop secret values; keep `baseUrl`-style
  non-secrets); `configure` accepts only known fields per channel (table above) and rejects unknown
  keys; `start` returns `ConnectorStartResult`.

### Web (`apps/web`)

- `components/ConnectorsDialog.tsx` (new; opened from the machine header menu):
  - channel cards (Telegram, Slack, Discord, Google Chat, WhatsApp, Linear): status badge
    (not configured / stopped / running / error), channel icon-free plain labels;
  - **Configure** form per channel with the required fields (secrets as password inputs — empty
    means "unchanged" on edit), optional `baseUrl` hint showing what the webhook URL will be
    (`<baseUrl>/api/webhooks/<channel>`);
  - actions: **Save**, **Start** (disabled until configured), **Stop**, **Delete config** (confirm);
  - security notice at the top: "Anyone who can message the bot can run tasks on <machine> unless
    you restrict access in the channel's own settings; per-user allowlists are managed in Cline
    config for now";
  - note that webhook channels need a public HTTPS URL pointing at the Cline machine/hub.
- `lib/store.ts`: `connectorsByMachine` cache + actions; refresh after each mutation.

## Tests

- `packages/agent/src/connectors.test.ts`: payload redaction (no secret values in the view),
  field-table validation, delegation to the hub commands.
- `packages/protocol/src/rpc.test.ts`: channel/config schemas.
- Manual: configure a Telegram bot token, start, message the bot, see a session appear in the web
  session list; stop.

## Trade-offs / notes

- Per-user allowlists (`--hook-command`/`--allowed-user-id`) are not exposed in v1; the UI warns
  instead. Adding hook-command scripts from the web would be remote command execution — leave it
  to the CLI.
- Secret fields are write-only through the API; reading config back shows only which fields are
  set.
- Connector sessions appear in the session list like any hub session (source `telegram`, etc.);
  approvals route to their owning connector client — the same limitation as terminal-owned
  sessions (documented).
