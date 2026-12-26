# Step 09 — Web features (machines, sessions, composer, chat, approvals)

Maps to master plan §5 step 9 · Depends on: 08 · Unblocks: 10–11.

## Goal

Complete the lean product UI on top of the step-08 foundation: machine sidebar with pairing dialog, per-machine session list, new-session composer (mode/provider/model/auto-approve/reasoning), streaming chat with markdown + reasoning + tool cards, approval modal/queue with countdown, and connection banners. Everything works against `scripts/fake-agent.ts` today and against the real Cline agent from step 07.

## Files

```
apps/web/src/components/
├─ MachineList.tsx / MachineCard.tsx / AddMachineDialog.tsx
├─ SessionList.tsx
├─ Composer.tsx
├─ ChatView.tsx / MessageItem.tsx / ToolCallCard.tsx / ReasoningBlock.tsx / UsageBadge.tsx
├─ ApprovalModal.tsx / ApprovalQueue.tsx
├─ ConnectionBanner.tsx / Toasts.tsx
└─ AppShell.tsx (rewritten to host the above)
apps/web/src/lib/format.ts   (relative time, token/cost formatting, JSON pretty-print, truncate)
```

## Sidebar: machines

- `MachineList` renders `MachineCard` per machine: online dot (green/gray), name, hostname + platform, workspace path(s) (basename + full path title), `clineVersion`/`agentVersion`, `hubHealthy` warning icon when offline-hub.
- Selecting a machine → `actions.selectMachine(id)` → `command(machineId, "sessions.list", {limit:50})` → `sessionsByMachine[id]`; subscribe to the machine (`socket.subscribe(machineId)`) so approvals/events for any session arrive.
- "Add machine" button → `AddMachineDialog`: name input → `api.createPairingToken(name)` → shows (once!) the token and two copyable commands:
  - `npx cline-remote-agent --server <origin> --token <token> --workspace /path/to/repo`
  - `docker run --rm -v "$HOME/.cline:/home/node/.cline" -v "$PWD:/workspace" ghcr.io/<owner>/cline-remote-agent --server <origin> --token <token> --workspace /workspace`
  Dialog warns the token is shown once; close button; machine appears in the list as offline until the agent connects.
- Machine card context menu: "Rotate token" (`api.rotateToken` → same dialog body), "Revoke" (confirm → `api.revokeMachine`), "View audit" (dialog listing `GET /api/machines/:id/audit`).

## Sessions

- `SessionList` (under the selected machine): rows with title (fallback: first user message snippet or `sessionId` short), status chip (`running` spinner / `idle` / `completed` / `error`), provider/model, relative `updatedAt`, usage cost if present. Click → `actions.selectSession(machineId, sessionId)`: `command("sessions.messages")` → `hydrate(...)` → `socket.subscribe(machineId, sessionId, {[sessionId]: lastSeq})` for replay.
- "New session" → clears `activeSessionId`, keeps machine, focuses the composer.
- Row actions: delete (confirm → `sessions.delete` → refresh list); runs only when no turn is streaming.

## Composer

- Textarea (Enter = send, Shift+Enter = newline), auto-grows; disabled while `chat.streaming`.
- Controls: mode segmented control `Act | Plan`; provider select + model select populated from `command(machineId,"providers.catalog")` (models from `providers.models {providerId}` or the catalog's embedded models); defaults = `lastUsed` from the catalog response; "Auto-approve tools" toggle **default off**; reasoning level select (`none|low|medium|high`, default `none` → `reasonLevel: "none"`).
- Send with no `activeSessionId` → `command("sessions.create", {prompt, mode, providerId, modelId, autoApproveTools, reasonLevel, workspaceRoot: machine.workspaces[0]})` → store `sessionId` → subscribe → composer clears. Send with an active session → `command("sessions.send", {sessionId, prompt, mode})`.
- While streaming: Send becomes **Abort** → `command("sessions.abort", {sessionId})`; separate "Stop session" button (menu) → `sessions.stop`.
- Provider catalog unavailable (no credentials on machine) → inline hint "No provider configured on this machine — run `cline auth` there", with Send disabled.

## Chat view

- `ChatView` renders `chat.messages` in order: user bubbles (right/neutral), assistant blocks (full width), meta/error lines (muted). Sticky-to-bottom auto-scroll (stop auto-scrolling when the user scrolls up; show a "jump to latest" pill).
- `MessageItem`: markdown via `react-markdown` + `remark-gfm` + `rehype-highlight` for fenced code; raw HTML disabled; links `target=_blank rel=noreferrer`. Streaming caret while `chat.streaming`.
- `ReasoningBlock`: collapsible `<details>`-style block placed above the assistant text; label "Thinking"; auto-collapsed when there is body text; shows `[reasoning redacted]` verbatim when redacted.
- `ToolCallCard`: header with tool icon, name, state badge (running spinner / completed check / failed cross), collapsible body with pretty-printed JSON `input` and `output`/`error` (truncate > 20 kB with "show all"); unknown tool names render generically.
- `UsageBadge` after `turn.done`: `in/out tokens`, cost when present (`$0.0023`).
- `statusLine` rendered as a subtle single line under the transcript; `lastError` as an error banner above the composer.
- Empty state: when no session selected → hint to pick or create one; when session has no messages → show the first prompt from the composer results (user message appears immediately on create).

## Approvals

- `ApprovalModal` (portal, focus-trapped, Esc = not allowed to dismiss without answering): shows machine name, session title, tool name, pretty JSON input, **countdown** to `expiresAt` (mm:ss; turns red < 60 s), buttons **Approve** / **Reject**; Reject opens a small optional reason input ("Reject" continues without a reason).
- `ApprovalQueue`: when > 1 pending, a header badge "N waiting" and the modal shows "1 of N" with next/prev; responding advances to the next pending.
- Approved/rejected by another browser → `approval.resolved` removes it from the queue and shows a toast ("Approved by another session" / reason when rejected).
- Pending approvals are stored in `store.approvals` from `approval.requested` frames (including re-sent ones on `subscribe`); a pending approval for a non-selected session still surfaces the modal (machine name + session title shown), and clicking it switches to that session.

## Banners and toasts

- `ConnectionBanner`: `socketStatus === "reconnecting"` → yellow "Reconnecting…"; `closed` → red "Disconnected — sign in again"; selected machine offline → gray "Agent offline — start `cline-remote-agent` on <name>"; `hubHealthy === false` → orange "Cline hub unhealthy on <name>".
- `Toasts`: server `notify` frames and local action errors; auto-dismiss 6 s; errors persist until dismissed.

## `lib/format.ts`

`formatRelativeTime(ts)`, `formatCost(n)`, `formatTokens(n)`, `prettyJson(value, maxBytes)`, `truncate(s, n)`, `shortId(id)`.

## Tests / validation

- Unit: `format.test.ts` (pure helpers), `store` action tests with a mocked socket (optional; the reducer is already covered).
- Manual E2E against `scripts/fake-agent.ts` (`npm run dev:server` + `npm run dev:agent` + `npm run dev:web`):
  1. Login → pair machine (dialog) → fake agent connects → card turns green.
  2. New session → scripted deltas stream, reasoning block appears, tool card goes running → approval modal pops with countdown → Approve → tool completes → usage badge → `turn.done`.
  3. Same with Reject → tool card failed, `turn.done cancelled`.
  4. Send a follow-up (`sessions.send`) → stream → done; Abort mid-stream works.
  5. Reload page mid-turn → session rehydrates and `since` replay fills in missed events without duplicates.
  6. Second browser tab: both see the same stream; approving in tab A closes the modal in tab B with a toast.
  7. Kill the agent → offline banner; restart → green again; revoke token → banner + agent cannot reconnect.
  8. Responsive check at 390×844 (mobile): drawer sidebar, composer usable, modal fits.

## Definition of done

- All manual E2E scenarios above pass against the fake agent.
- `npm run build -w @cline-remote/web`; `npm run build`; `npm test` green; `npm run lint` green.
- No console errors in the browser during the flows; network panel shows only `/api/*` + the single `/ws/browser` socket.

