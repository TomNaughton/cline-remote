# Plan 25 — Context usage indicator & compaction controls

## Problem

Cline's TUI shows context usage and supports `/compact`; the web app shows only a per-turn
token/cost badge (`UsageBadge`). There is no context-window meter, no compaction visibility, no
compaction settings, and no `/compact` command. Sessions auto-compact per Cline core defaults, but
the user cannot see when the context is filling up or change the strategy.

## Groundwork verified in `@cline/core@0.2.3`

- Compaction config (`CoreCompactionConfig`): `{ enabled?, strategy?: "basic" | "agentic",
  preserveRecentTokens?, summarizer? }` — part of `CoreSessionConfig` (`compaction`), so it is set
  at session start and on a runtime rebuild (plan 14/19 mechanism).
- Compaction budget math (`extensions/context/compaction-shared.d.ts`):
  `resolveEffectiveMaxInputTokens({ maxInputTokens, contextWindow })`, trigger at 90 % of the
  usable budget (`COMPACTION_TRIGGER_RATIO`), default `DEFAULT_MAX_INPUT_TOKENS = 128000`.
- Model metadata: `ModelInfo` has `contextWindow` / `maxInputTokens`; our protocol's
  `ProviderModelView` currently drops them.
- Usage: `turn.done.usage` (input/output/cache/cost) is already streamed; `cline.
  getAccumulatedUsage(sessionId)` returns `{ usage?, aggregateUsage? }` (aggregate includes
  subagents/teammates).
- Compaction state sidecar: `cline.readSessionCompactionState(sessionId)` /
  `updateSessionCompactionState` (`SessionCompactionState { updated_at, source_message_count,
  messages, … }`); hub commands `session.compaction.get` / `session.compaction.update`.
- Hub events include `usage.updated`. *Verify* whether a manual compaction trigger exists in core
  (the CLI's `/compact`); if it does not, ship the meter + settings and mark `/compact` as a
  follow-up (see notes).

## Changes

### Protocol (`packages/protocol`)

- `ProviderModelViewSchema`: add `contextWindow?: number`, `maxInputTokens?: number`.
- `chat.ts`: keep `turn.done.usage` as-is; add optional `context?: { usedTokens?: number; maxInputTokens?:
  number }` on `turn.done` (agent fills it from the runtime's last-request accounting when
  available).
- `rpc.ts`:
  - `sessions.context { sessionId }` → `{ usedTokens?: number; maxInputTokens?: number;
    aggregateUsage?: Usage; compaction?: { updatedAt?: string; sourceMessageCount?: number } }`;
  - `sessions.setCompaction { sessionId, enabled?: boolean, strategy?: "basic" | "agentic" }` →
    `{ ok: true }` (persisted in session metadata, applied on next turn via the rebuild sync);
  - `sessions.compact { sessionId }` → `{ ok: true }` — only if the manual trigger is verified;
    otherwise omit from this plan.
- `StartSessionParamsSchema`: add `compaction: z.object({ enabled: z.boolean().optional(),
  strategy: z.enum(["basic", "agentic"]).optional() }).optional()`.

### Agent (`packages/agent`)

- `session-input.ts`: map `params.compaction` → `config.compaction` (defaults unchanged when
  absent); persist it in session metadata.
- `hub-runtime.ts`:
  - `sessionContext(sessionId)`: model info (`contextWindow`/`maxInputTokens` from provider models
    when available) + `cline.getAccumulatedUsage` + `cline.readSessionCompactionState` → the
    `sessions.context` result.
  - Normalizer: if the runtime emits a usage event with request-level input tokens
    (`usage.updated`), attach `context.usedTokens` to the next `turn.done` (or emit `notice`).
  - `setCompaction`: write `metadata.compaction`; the existing `syncSessionRuntimeIfNeeded`
    (plan 19) rebuilds with the new `config.compaction` before the next turn when it changed.
  - `compactNow` (if supported): call the core compaction path the CLI uses; on unsupported hub
    versions return `unsupported_compaction`.

### Web (`apps/web`)

- `lib/format.ts`: `formatContextUsage(used, max)` → "12.4k / 200k · 6 %".
- `components/ContextMeter.tsx` (new) placed in the composer footer (right side, beside usage):
  slim bar + text, colors: neutral < 70 %, amber ≥ 70 %, red ≥ 90 %; tooltip shows tokens, max,
  cache tokens, aggregate cost (session total); hidden when `maxInputTokens` is unknown.
- `lib/store.ts`: `contextBySession` cache; `refreshContext(sessionId)` on session open and after
  each `turn.done`; `setSessionCompaction(sessionId, value)`; `compactNow(sessionId)`.
- `Composer.tsx` `/` palette: add a **/compact** built-in (when the RPC is available) → calls
  `compactNow` and shows a "Compacting…" notice; add a compaction select in the session options:
  Off / Basic / Agentic (mirrors `strategy`, persisted per session through `setCompaction`).
- `ChatView`: render core `compaction_summary` notices as a distinct system divider
  ("Context compacted — 42 messages summarized") when the normalizer surfaces them.

## Tests

- `apps/web/src/lib/format.test.ts`: `formatContextUsage` (unknown max, < 1k, rounding).
- `packages/agent/src/hub-runtime.test.ts`: `sessions.context` assembly (usage + compaction
  state); `setCompaction` persists metadata and triggers the rebuild when strategy changed;
  create maps `compaction`.
- `packages/protocol/src/rpc.test.ts`: new RPC schemas.
- Manual: watch the meter climb across several turns; switch strategy to `basic` mid-session and
  confirm the rebuild; `/compact` (if enabled) changes the meter and adds a divider.

## Trade-offs / notes

- The meter is an approximation when the provider does not report a context window: fall back to
  `DEFAULT_MAX_INPUT_TOKENS` (128k) and label it "estimated".
- Manual `/compact` depends on a core trigger; if `@cline/core@0.2.3` does not expose one, this
  plan ships the meter + configuration and `/compact` is deferred with a note in the README
  (the auto-compaction budget still applies).
- Changing compaction strategy mid-session costs the same one rebuild as a mode switch.
