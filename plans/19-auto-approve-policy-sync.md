# Plan 19 — Auto-approve posture & mid-session tool-policy sync

## Problem

- The composer ships with **Auto-approve tools** checked (`Composer.tsx`: `useState(true)`), so
  sessions created from the web UI run every tool without asking — the opposite of Cline's
  ask-by-default behaviour and of README ("When Cline asks to run a tool, an approval dialog opens").
- The checkbox only rides on `sessions.create` (`StartSessionParams.autoApproveTools`).
  `SendParams` has no such field, and `hub-runtime.sendMessage` ignores it, so for an existing
  session the checkbox is **inert**: it looks live and does nothing.
- Tool policies are baked into the session runtime at start
  (`buildSessionStartInput` → `toolPolicies: { "*": { autoApprove } }`) and
  `session.update_connection` (`ConnectionUpdate`: provider/model/thinking only) cannot change
  them — so a mid-session change needs a runtime rebuild, exactly like the mode switch in plan 14.

## Groundwork verified in `@cline/core@0.2.3`

- `StartSessionInput.toolPolicies: Record<string, ToolPolicy>` with
  `ToolPolicy = { enabled?: boolean; autoApprove?: boolean }` (defaults `enabled: true`,
  `autoApprove: true` — so an explicit `false` is required to ask).
- `cline.start({ sessionId, initialMessages, config, toolPolicies, sessionMetadata })` rebuilds the
  runtime under the same session id (proven by `resumeSessionInHub` / `switchSessionModeIfNeeded`
  in `hub-runtime.ts`, plan 14) — the supported way to change mode-dependent runtime state.
- The hub's `session.update_connection` payload has no policy fields (`ConnectionUpdate`), so a
  rebuild is the only path.

## Changes

### Protocol (`packages/protocol`)

- `SendParamsSchema`: add `autoApproveTools: z.boolean().optional()` (desired policy for the turn).
- `SessionSummarySchema`: add `autoApproveTools: z.boolean().optional()` (from
  `metadata.autoApproveTools`; absent = unknown/legacy).

### Agent (`packages/agent`)

- `hub-runtime.ts`:
  - Generalize `switchSessionModeIfNeeded` into `syncSessionRuntimeIfNeeded(cline, sessionId,
    { mode, autoApproveTools })`: rebuild via `resumeSessionInHub` when the recorded
    `metadata.mode` differs **or** when `autoApproveTools` is provided and differs from
    `metadata.autoApproveTools` (missing metadata counts as `false` = ask).
  - `resumeSessionInHub`: accept explicit `autoApproveTools` (replacing the
    `preserveToolPolicy`-derived value), pass `toolPolicies: { "*": { autoApprove } }`, and persist
    `metadata.autoApproveTools` alongside `metadata.mode`.
  - `mapSessionRecordToSummary`: map `metadata.autoApproveTools` → `SessionSummary.autoApproveTools`.
  - `sessions.create` path unchanged except the default is now `false` when the field is absent
    (already true in `buildSessionStartInput` — keep the explicit wildcard policy).
- Note: adopting a non-web session still forces `autoApprove: false` unless the caller asks.

### Web (`apps/web`)

- `Composer.tsx`:
  - Default `autoApproveTools` to **`false`**; sync the checkbox to the active session's
    `autoApproveTools` (new `syncedAutoApproveRef` keyed `sessionId:value`, mirroring
    `syncedModeRef`), and reset to `false` for a new session.
  - Label "Auto-approve tools (skip approval prompts)" + amber styling when checked + tooltip
    "Applies from the next message; Cline will run tools without asking you in the browser."
- `lib/store.ts` `send()`: include `autoApproveTools` in `SendParams` for the active-session path
  (from `SendConfig`), and optimistically patch the summary like `patchSessionMode`
  (`patchSessionAutoApprove` helper in `store.ts`).
- `lib/session-menu.ts` / session row: no change (approval policy is per-session state, not menu).
- README: fix the approval sentence (approvals are the default), document the per-message toggle
  and that flipping it mid-session rebuilds the runtime once before the turn (same cost as a mode
  switch); update Limitations if needed.

## Tests

- `packages/protocol/src/rpc.test.ts`: `SendParams` accepts/validates `autoApproveTools`.
- `packages/agent/src/hub-runtime.test.ts`:
  - send with unchanged policy → no `start` rebuild;
  - send flipping `false → true` and `true → false` → `resumeSessionInHub` called with the new
    `toolPolicies` and `metadata.autoApproveTools` persisted;
  - legacy record without `metadata.autoApproveTools` + request `true`/`false`;
  - `mapSessionRecordToSummary` maps the field; create without the field produces
    `autoApprove: false`.
- `apps/web/src/lib/composer-selection.test.ts`: pure selection helper for the sync decision
  (`autoApproveForSession(session, fallback)`).
- Manual: create session with box unchecked → approval modal appears; check box → next message
  skips approvals; uncheck again → approvals return.

## Trade-offs / notes

- Changing the toggle mid-session costs one runtime rebuild (re-start with transcript) before the
  turn — identical to plan 14's mode switch; same-value sends are unchanged apart from the
  existing `session.get`.
- Default `false` restores Cline's posture but is a **behaviour change** for anyone relying on the
  old default; call it out in the README changelog note.
- Granular per-tool policies (read/edit/commands/browser/MCP) are out of scope here — see plan 26
  (customisation) if category mapping is desired later.
