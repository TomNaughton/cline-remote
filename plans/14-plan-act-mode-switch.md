# Plan 14 — Working Act / Plan mode switch on the web composer

## Problem

- The composer's **Act | Plan** toggle only flipped local state and rode along as the per-turn `mode`
  on `sessions.send`. For an existing session that does not switch the session's mode.
- A session created in Act stayed act (write tools enabled, no plan guard) after toggling to Plan; a
  session created in Plan kept `enableEditor: false` and the plan-mode command guard after toggling
  to Act — the agent literally could not edit files even though the UI said "Act".
- The composer always started at "Act": `SessionSummary` carried no mode, so selecting a Plan
  session showed the wrong toggle and the next send was offered the wrong mode.
- `/plan …` and `/act …` slash commands typed mid-session hit the same issue.

## Groundwork verified in `@cline/core@0.2.3`

- `mode` is a **session-runtime config**, baked in when the runtime is built (hub `session.create`
  → `startResolvedSession`): the system prompt is built from `config.mode` (`buildClineSystemPrompt`
  — Plan gets `PLAN_MODE_INSTRUCTIONS`), the tool set comes from the mode map (`plan` has
  `enableEditor: false`) and Plan installs the `core.plan-mode-command-guard` plugin that blocks
  mutating `run_commands`.
- The per-turn `mode` on `run.start` (`runTurn` → `executeTurn` → `prepareTurnInput`) is used only
  in `formatUserInputBlock(prompt, t.mode ?? e.config.mode)` → `<user_input mode="plan|act">`;
  a soft hint for the model, no runtime change. `updateSessionConnection` (per-send overrides)
  covers provider/model/reasoning — not `mode`.
- The supported way to switch modes mid-conversation is to **rebuild** the session runtime: re-`start`
  the same `sessionId` with `initialMessages` (live transcript via `ClineCore.readLiveMessages` —
  its doc comment cites "seeding a replacement session during a plan/act mode switch").
  `startResolvedSession` then swaps `this.sessions.set(t, Q)` with the new mode's runtime and reuses
  the persisted manifest/messages paths.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`: `SessionSummarySchema.mode?: "act" | "plan"` (from session metadata).

### Agent (`packages/agent`)

- `hub-runtime.ts`:
  - `mapSessionRecordToSummary`: copies `metadata.mode` (`act`/`plan`) onto the summary.
  - `adoptSession` generalized into `resumeSessionInHub(input)` — rebuilds a session runtime under
    the same session id, seeded with its transcript (`readResumableMessages`: `readLiveMessages`
    first, persisted `readMessages` fallback). `preserveToolPolicy` keeps the session's own
    auto-approve policy for mode-switch rebuilds (adoption of other clients' sessions still
    forces approvals on); `maxIterations` from metadata is preserved.
  - `switchSessionModeIfNeeded`, called from `sendMessage` after slash-command resolution: reads
    the session record (`fetchSessionRecord`) and, when the recorded mode (`metadata.mode`,
    default `act`) differs from the requested turn mode, rebuilds the runtime into the new mode
    before the turn and persists `metadata.mode`. Covers the toggle and `/plan` `/act` commands;
    a missing record falls back to the previous soft per-turn behaviour.
  - The adopt-on-`session_not_found` fallback reuses the pre-fetched record (no duplicate `get`).

### Web (`apps/web`)

- `lib/store.ts`: `send` for an active session optimistically patches the session summary's `mode`
  (`patchSessionMode`), so the sidebar state follows the toggle.
- `components/Composer.tsx`: the toggle syncs to the active session's recorded mode
  (`syncedModeRef`, keyed on `sessionId:mode` so list refreshes cannot clobber a pending toggle;
  a completed switch updates it). New sessions keep the last toggle choice.

## Trade-offs / notes

- A real mode flip costs one runtime rebuild (start with the transcript) before the turn; same-mode
  sends are unchanged apart from one `session.get`.
- Rebuilds rely on `metadata.mode` being accurate (web-created and adopted sessions store it).
- The core's per-turn `<user_input mode>` tag still wraps every message; the rebuild adds the
  hard enforcement (prompt + tool set + command guard).
