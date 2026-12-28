# Plan 31 — Advanced session options & per-mode model preferences

## Problem

`StartSessionParamsSchema` already accepts `systemPrompt` and `maxIterations`, and Cline has
"use different models for Plan and Act" plus `--system` / `--thinking` overrides — but the
composer exposes none of them: no system-prompt editor, no iteration cap, and toggling Act/Plan
keeps the same provider/model/reasoning instead of switching to the mode's preferred model.

## Groundwork verified in `@cline/core@0.2.3`

- `ClineCoreStartConfig` accepts `systemPrompt` (string), `maxIterations`, `thinking`,
  `reasoningEffort`, `thinkingBudgetTokens`; our `buildSessionStartInput` already maps
  `systemPrompt` from `params` and `reasonLevel` via `reasoningConfigFor`.
- `cline.updateSessionConnection` (`ConnectionUpdate`: providerId, modelId, apiKey, baseUrl,
  headers, reasoningEffort, thinking, thinkingBudgetTokens) already applied per send by
  `applyConnectionOverrides` — so switching provider/model/reasoning on mode toggle needs no new
  agent work.
- Cline's per-mode model setting is a client-side preference (the core takes one connection per
  session; mode switch rebuilds keep the current connection) — so this plan is mostly a web
  concern.

## Changes

### Protocol (`packages/protocol`)

- No new RPCs. `StartSessionParamsSchema` keeps `systemPrompt` / `maxIterations`; the composer will
  finally send them. Optional small addition: expose `maxConsecutiveMistakes` **only if** a
  `ClineCoreStartConfig` field exists for it (verify; `CoreSessionConfig` omits it in favour of
  `onConsecutiveMistakeLimitReached`, so likely skip).

### Web (`apps/web`)

- `lib/session-options.ts` (new, unit-tested): per-machine, per-mode preferences in
  `localStorage` under `cline-remote:session-options:<machineId>`:
  `{ act?: { providerId?, modelId?, reasonLevel? }, plan?: { … }, systemPrompt?: string,
  maxIterations?: number }`; `loadSessionOptions`, `saveSessionOptions`,
  `preferenceForMode(options, mode)`.
- `Composer.tsx`:
  - **Options popover** (extend the existing `settingsOpen` panel with an "Advanced" section):
    - *System prompt override* — collapsible textarea (placeholder "Use Cline's default system
      prompt"), persisted per machine; forwarded as `systemPrompt` on create;
    - *Max iterations* — number input (≥ 1, empty = Cline default), forwarded as `maxIterations`
      on create;
    - note that both apply to **new** sessions (existing sessions keep their recorded values).
  - **Per-mode models**: on Act/Plan toggle, when a preference exists for the target mode, switch
    provider/model/reasoning selects to it (and remember the previous mode's current selection
    into the preference of the mode being left). On new sessions the mode preference (or catalog
    defaults) seeds the selects. Existing `syncedSessionRef` logic unchanged for active sessions
    (a session's recorded connection still wins until a send).
  - When sending on an existing session, the mode-switch path already applies connection overrides
    from the selects — unchanged.
- `lib/store.ts`: `send()` create path already spreads `SendConfig` — make sure `systemPrompt` and
  `maxIterations` flow from the composer (they are `StartSessionParams` fields already).

## Tests

- `apps/web/src/lib/session-options.test.ts`: load/save round-trip per machine, defaults,
  corrupt JSON tolerance, `preferenceForMode`.
- `apps/web/src/lib/composer-selection.test.ts`: selection with mode preference present/absent.
- Manual: set a distinct Plan model + system prompt; toggle Plan/Act and watch selects swap; create
  a session and confirm the system prompt took effect (system notice in transcript should show the
  override — if not, verify via the request).

## Trade-offs / notes

- Preferences are browser-local (like the collapsed-group state); they do not sync between
  devices. That matches how Cline stores the per-mode model choice in its own client settings.
- System prompt override is a power feature: the form warns that it replaces Cline's default
  prompt entirely (Plan/Act instructions included).
- `maxIterations` and `systemPrompt` are fixed at session creation; changing them later would need
  another rebuild — out of scope.
