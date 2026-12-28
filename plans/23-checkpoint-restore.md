# Plan 23 — Checkpoint compare & restore

## Problem

Web-created sessions already create Cline checkpoints (`session-input.ts`:
`checkpoint: { enabled: true }`; the core snapshots the workspace with a shadow-git ref at the
start of every root-agent run and stores `{ latest, history }` of `CheckpointEntry { ref,
createdAt, runCount, kind? }` in session metadata). The transcript even carries `meta.checkpoint`
on messages. But the web app has **no UI** to see them, compare the workspace against a
checkpoint, or restore files/messages — Cline (IDE/CLI) has Compare + Restore (Files / Task only
/ Files & Task).

## Groundwork verified in `@cline/core@0.2.3`

- `cline.compareCheckpoint({ sessionId, checkpointRunCount, cwd? })` →
  `{ checkpoint, cwd, diffs: { filePath, leftContent, rightContent }[] }`.
- `cline.restore({ sessionId, checkpointRunCount, restore: { messages?: boolean; workspace?: boolean;
  omitCheckpointMessageFromSession?: boolean }, start?, cwd? })` →
  `{ sessionId?, messages?, checkpoint }` — restoring messages re-starts a fork trimmed to the
  checkpoint (a **new sessionId** may come back); `workspace: true` restores files from the
  checkpoint snapshot.
- Hub commands exist too (`session.restore`); `HubSessionClient.restore` mirrors it.
- `compose` note: restore needs a git repo and a trusted workspace (same constraints as Cline).

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`:
  - `CheckpointViewSchema { runCount: number; createdAt: number; kind?: "stash" | "commit" }`.
  - `SessionSummarySchema.checkpoints?: { latest?: CheckpointView; history: CheckpointView[] }`
    (mapped from session record `metadata.checkpoint`; cap history at 50 entries).
  - `ChatMessageSchema.checkpointRunCount: z.number().int().optional()` (from `meta.checkpoint`
    when the transcript mapper sees one) — the anchor for transcript markers.
- `rpc.ts`:
  - `sessions.compareCheckpoint { sessionId, runCount }` → `{ checkpoint, cwd, diffs: [{ filePath,
    leftContent, rightContent }] }` (agent truncates: ≤ 50 files, ≤ 200 KiB per side, reports
    `truncated: boolean`).
  - `sessions.restoreCheckpoint { sessionId, runCount, restore: { messages?: boolean; workspace?:
    boolean } }` → `{ sessionId: string.optional(), restored: boolean, messages?: ChatMessage[] }`.

### Agent (`packages/agent`)

- `hub-runtime.ts`:
  - `mapSessionRecordToSummary`: map `record.metadata.checkpoint` → `SessionSummary.checkpoints`.
  - `compareCheckpoint(sessionId, runCount)`: resolve `cwd` from the record (`record.cwd ??
    record.workspaceRoot`), call `cline.compareCheckpoint`, apply the truncation caps.
  - `restoreCheckpoint(...)`: call `cline.restore({ sessionId, checkpointRunCount: runCount,
    restore, cwd })`; when a new `sessionId` is returned (messages restore forks), return it so the
    web can navigate; refresh the local summary cache.
- `transcript.ts`: carry `meta.checkpoint.runCount` (or the checkpoint's `runCount`) onto
  `ChatMessage.checkpointRunCount`.

### Web (`apps/web`)

- `lib/diff.ts` (new, unit-tested): line-based LCS diff (`diffLines(left, right) → { type: "same" |
  "add" | "remove", text }[]`) + `summarizeDiff` (adds/removes). No new dependency.
- `components/CheckpointDiffDialog.tsx` (new): per-file collapsible sections with a unified
  colored line view (adds green, removes red), file status badge (new/modified/empty diff);
  "truncated" notice when the agent capped content.
- `components/ChatView.tsx` / `MessageItem.tsx`: render a subtle "Checkpoint #N · hh:mm" marker
  above messages whose `checkpointRunCount` matches; marker menu: **Compare**, **Restore…**.
- Restore dialog: radio options **Restore files**, **Restore task only**, **Restore files &
  task** (default files), confirm button (destructive), explanation of the fork/new-session
  behaviour for task restores.
- `lib/store.ts`: actions `compareCheckpoint(sessionId, runCount)` (lazy, dialog-scoped) and
  `restoreCheckpoint(sessionId, runCount, restore)`:
  - on success: if `sessionId` differs → switch to the new session and reload its messages; else
    re-read `sessions.messages` and refresh summaries; clear streaming state; toast.
- Session context menu: **Checkpoints…** entry listing the history (runCount, time) with the same
  Compare/Restore actions.

## Tests

- `apps/web/src/lib/diff.test.ts`: pure diff (insert/delete/replace/empty sides/long common prefix).
- `packages/agent/src/hub-runtime.test.ts`: summary maps checkpoints; compare passes through
  truncation; restore with/without a new sessionId.
- `packages/agent/src/transcript.test.ts`: checkpoint metadata → `checkpointRunCount`.
- `packages/protocol/src/rpc.test.ts`: new params/results.
- Manual (trusted git repo): edit files, compare at an earlier checkpoint, restore files, restore
  task, verify a new session is opened for the task restore.

## Trade-offs / notes

- Compare content is sent to the browser (up to the caps) — acceptable for the single-admin trust
  model; caps keep frames bounded.
- Checkpoints need git + a trusted workspace; when the hub reports no checkpoints the UI hides the
  markers (sessions created before this plan have none).
- Restoring "task only" creates a fork (new session id) — the old session stays in the list, same
  as Cline's behaviour.
