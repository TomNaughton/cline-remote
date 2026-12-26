# Plan 12 — Live mirror, takeover and composer sync for VS Code sessions

## Problem

The VS Code extension (`claude-dev` 4.1.30) runs its own in-process `@cline/core` controller and
persists to the shared Cline data dir (`sessions.db`, `sessions/<id>/<id>.json`,
`<id>.messages.json`, `settings/providers.json`, `globalState.json`) without publishing Hub
events. Consequences before this change:

- The web showed a VS Code session's history (on-demand `sessions.list`/`sessions.messages`) but
  never received live cards: the agent only forwarded `ClineCore.subscribe` (Hub) events.
- The composer's provider/model dropdowns defaulted to `providers.catalog.lastUsed`, which the
  extension never writes (`lastUsedProvider` is absent) → arbitrary first provider; reasoning was
  always `"none"`; the protocol could not even express `xhigh`/`max`.

## Changes

### Protocol (`packages/protocol`)

- `ReasonLevelSchema` → `none|low|medium|high|xhigh|max` (matches `config.reasoningEffort` + off).
- `SessionSummary`: add `source` (`vscode`, `web`, …) and `reasonLevel` (from session metadata).
- `ProviderCatalogItem`: add `currentModelId` / `currentReasoning` (from `providers.json`).
- `providers.catalog` result: add `defaults` (`providerId`/`modelId`/`reasonLevel`) derived from
  VS Code's `globalState.json` act-mode selection → `lastUsed` → first configured provider.
- `SendParams`: optional `providerId`/`modelId`/`reasonLevel` connection overrides.
- New chat event `message.upsert { message }`: full-message upsert (replace-by-id or append) used
  when a transcript is mirrored from persisted state.

### Agent (`packages/agent`)

- `provider-defaults.ts`: pure helpers (`normalizeReasonEffort`, `reasonLevelFromReasoning`,
  `modelIdFromGlobalState`, `buildProviderDefaults`, `readGlobalState`, `defaultClineDataDir`).
- `hub-runtime.ts`:
  - `mapSessionRecordToSummary` maps `source` + metadata `reasonLevel`.
  - `providerCatalog()` maps per-provider `currentModelId`/`currentReasoning` and computes
    `defaults` from `<dataDir>/globalState.json` + provider settings.
  - `sendMessage()` applies connection overrides via `updateSessionConnection` (hosted sessions)
    or bakes them into the adoption config; on `session_not_found` it **adopts** the session into
    the Hub (`cline.start({ config.sessionId, initialMessages: readMessages(...) })`, approvals
    routed to the browser) and retries the send; persists `reasonLevel` to session metadata.
  - `abort`/`stopSession` tolerate unhosted sessions; `stopSession` releases hub ownership so the
    watcher mirrors again.
  - `hubManagedSessions` set (Hub events / starts / sends) + `ExternalSessionWatcher` wiring
    (`watchExternalSessions`, `externalSessionPollMs` options; default 1500 ms; tests disable it).
- `external-session-watcher.ts`: polls `listSessions` + `readMessages` for non-hub-managed
  sessions; primes a baseline silently, emits `session.status` on status changes and
  `message.upsert` for new/growing messages (flood guard: 100 upserts/poll).
- `session-input.ts`: exports `reasoningConfigFor`, `MISSION_LOG_INTERVAL_STEPS/MS` for reuse.

### Web (`apps/web`)

- `chat-reducer.ts`: `message.upsert` replaces by id in place or appends; streaming untouched.
- `composer-selection.ts`: `resolveActiveSessionSelection` (session provider/model, reasoning
  from metadata → provider settings → defaults) and `resolveNewSessionSelection` (defaults →
  lastUsed → first configured). Unit-tested.
- `Composer.tsx`: syncs dropdowns from the selected session (re-synced when the session or its
  recorded values change), extends reasoning levels (`xhigh`, `max`), injects a synthetic
  provider/model option when the session's values are missing from the fetched lists.
- `store.ts`: catalog `defaults`; `sessions.send` forwards provider/model/reasoning overrides for
  active sessions; debounced `sessions.list` refresh when events reference an unlisted session.

## Known trade-offs

- Takeover (`send`) runs the turn in the Hub while the extension may still hold the session in
  memory — prefer one driver at a time; `stopSession` hands mirroring back to the watcher.
- React re-hydration and upserts align because `mapHistoryToChatMessages` ids are the persisted
  message ids.
- A `message.upsert` carries the full message; the relay buffer caps at 500 events/session.

## Follow-ups (implemented)

### Thinking visibility while a session runs

Investigation (code + live sampling of a running VS Code session at 250 ms cadence):

- Hub-driven sessions stream `reasoning.delta` per chunk (hub `reasoning.delta` events from
  `assistant-reasoning-delta` translations) — token-level thinking works in the web app.
- The VS Code extension persists its transcript only when a model response completes
  (`assistant-message` hook / `iteration_end`): during a multi-second generation nothing is
  written anywhere readable, and the full thinking block lands atomically. Mirrored thinking is
  therefore visible per LLM round-trip, not mid-stream.

Implemented on top of that:

- **`fs.watch`-accelerated mirroring**: `ExternalSessionWatcher` watches `<dataDir>/sessions`
  recursively (150 ms debounce, rescan-while-polling coalescing) so each persisted round-trip is
  delivered almost immediately; the interval poll stays as a fallback.
- **"Cline is thinking…" indicator**: `ChatState.streamingContent` distinguishes "turn running
  but no stream content arriving" (mirrored turns/gaps) from active delta streaming; `ChatView`
  renders an animated indicator instead of the bare `running` status line.
- **Take over in Hub**: new `sessions.takeOver` RPC (`ClineHubRuntime.takeOverSession`) adopts a
  mirrored session without sending a prompt (no-op when already hosted; refused while another
  client is mid-turn). The composer shows a **Take over in Hub** button for non-web sessions so
  subsequent turns stream thinking token-by-token through the Hub.
- Companion VS Code extension bridge for token-level thinking of VS Code-owned turns remains
  roadmap (the extension's hooks expose tool/agent lifecycle events, not reasoning deltas).
