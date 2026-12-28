# Plan 24 — Steering & queued prompts while a turn is running

## Problem

The composer locks while a turn streams (`textarea disabled={streaming}`, `canSend` requires
`!streaming`), so the user cannot add context, correct course, or queue the next instruction until
the agent finishes. Cline supports this: `SendSessionInput.delivery?: "queue" | "steer"`,
`cline.pendingPrompts` (`list`, `steerFirst`, `update`, `delete`), the hub's
`session.pending_prompts` / `session.steer_first_pending_prompt` /
`session.update_pending_prompt` / `session.remove_pending_prompt` commands, and the
`session.pending_prompts` / `session.pending_prompt_submitted` events.

## Groundwork verified in `@cline/core@0.2.3`

- `SendSessionInput` (what `cline.send(sessionId, input)` takes): `{ prompt, mode?, userImages?,
  userFiles?, delivery?: "queue" | "steer", timeoutMs? }`.
- `cline.pendingPrompts`: `list({sessionId}) → SessionPendingPrompt[]`; `steerFirst({sessionId})`;
  `update({sessionId, promptId, prompt?, mode?, delivery?})`; `delete({sessionId, promptId})` —
  all return `PendingPromptMutationResult { prompts, prompt?, updated?, removed? }`.
- Core session events: `session_pending_prompts` (`prompts`), `session_pending_prompt_submitted`
  (`SessionPendingPrompt`), `team_progress`, etc. (`CoreSessionEvent` in `types/events.d.ts`).

## Changes

### Protocol (`packages/protocol`)

- `SendParamsSchema`: add `delivery: z.enum(["queue", "steer"]).optional()`.
- `domain.ts`: `PendingPromptViewSchema { promptId: string; prompt: string; mode?: "act" | "plan";
  delivery?: "queue" | "steer"; createdAt?: number }`.
- `chat.ts`: new `ChatEvent` `pending.prompts { prompts: PendingPromptView[] }` (reducer replaces
  the queue snapshot; also emitted with `[]` when the queue drains).
- `rpc.ts`:
  - `sessions.pendingPrompts { sessionId }` → `{ prompts: PendingPromptView[] }`;
  - `sessions.steerPendingPrompt { sessionId, promptId?: string }` → `{ prompts: PendingPromptView[] }`
    (omit `promptId` → `steerFirst`/queue head);
  - `sessions.updatePendingPrompt { sessionId, promptId, prompt?, mode?, delivery? }` →
    `{ prompts: PendingPromptView[] }`;
  - `sessions.removePendingPrompt { sessionId, promptId }` → `{ prompts: PendingPromptView[] }`.

### Agent (`packages/agent`)

- `hub-runtime.sendMessage`: pass `delivery` through `buildClineSendInput` into `cline.send`
  (`SendSessionInput.delivery`).
- New `AgentRuntime` methods (`runtime.ts` + `hub-runtime.ts`) wrapping `cline.pendingPrompts.*`,
  returning the mapped `PendingPromptView[]` for each mutation.
- `event-normalizer.ts`: map core `session_pending_prompts` → `pending.prompts`; map
  `session_pending_prompt_submitted` → the existing user-message path (see Web dedupe below).

### Web (`apps/web`)

- `Composer.tsx`:
  - While streaming, the textarea is **enabled**: typing is allowed and the primary button becomes
    **Queue** (Enter queues; Shift+Enter newline). Keep Abort and Stop session reachable.
  - A queued-prompts strip above the textarea lists `PendingPromptView`s with: **Steer now** (↑,
    calls `steerPendingPrompt` with the id, or the head when it is first), inline **Edit** (loads
    the text back into the textarea + save → `updatePendingPrompt`), **Remove** (×).
  - When not streaming the strip still shows (queue should normally be empty; renders if the hub
    kept prompts after an abort).
  - Queueing uses `send("…", { delivery: "queue", … })` → `sessions.send`.
- `lib/chat-reducer.ts`: hold `pendingPrompts` in `ChatState`; `pending.prompts` replaces it.
- `lib/store.ts`: actions `steerPendingPrompt`, `updatePendingPrompt`, `removePendingPrompt`,
  `refreshPendingPrompts(sessionId)` (called when opening a session, and after abort/stop).
- **Dedupe user messages**: the optimistic local user message for a queued prompt is replaced when
  the hub's `session_pending_prompt_submitted` (or the `turn`-start user message) arrives — key on
  the pending prompt's text + recency, or drop the optimistic message as soon as the queue
  snapshot no longer contains the prompt and the turn event carries the same text.

## Tests

- `packages/protocol/src/rpc.test.ts`: `delivery` accepted; pending-prompt schemas.
- `packages/agent/src/hub-runtime.test.ts`: `delivery` reaches `cline.send`; pendingPrompts
  wrappers call the right core methods; normalizer maps `session_pending_prompts`.
- `apps/web/src/lib/chat-reducer.test.ts`: `pending.prompts` replaces state; submitted prompt
  appends a user message without duplicating the optimistic one.
- Manual with the fake agent: queue two messages during a slow turn, edit one, steer the head,
  remove the other, and confirm they run in order.

## Trade-offs / notes

- `queue` is sent explicitly while streaming; the runtime decides how a steer interrupts (that is
  Cline's `steer` semantics — the core may wait for the current tool call).
- No new server code: pending-prompt RPCs are ordinary allow-listed RPCs; events ride the existing
  `session.event` envelope.
- If the hub/runtime does not support pending prompts (older versions), queueing falls back to
  "wait until idle" with an explanatory toast.
