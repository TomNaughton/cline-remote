# Plan 29 — Session fork, export & edit

## Problem

Cline users can fork a session, export a session as standalone HTML (`cline history export`), and
edit a session's title/prompt/metadata (`cline history update`). The web app can only rename (via
`sessions.updateMetadata`) — no fork, no export, no prompt/metadata editing. The Hub has
`session.fork` (event `session.forked`) and `session.update` (title, prompt, metadata).

## Groundwork verified in `@cline/core@0.2.3`

- `RuntimeHost.updateSession(sessionId, { prompt?, metadata?, title? })` (`cline.update`) —
  prompt + metadata updates supported.
- `createForkSessionMetadata({ metadata?, forkedFromSessionId, forkedAt, source, beforeRunCount? })`
  builds the fork metadata (exported types under `session/fork-metadata.d.ts`; verify the export
  path from `@cline/core`).
- `session.fork` is an allow-listed hub command; its payload is not in `HubCommandInputMap`, so
  **verify** the handler payload before relying on it. Reliable fallback that uses only public
  SDK API: create a new session with `cline.start({ sessionId: <new>, config:
  {providerId, modelId, mode, workspaceRoot, cwd, …}, initialMessages: <clone transcript up to a
  point>, sessionMetadata: createForkSessionMetadata(...) })`.
- Transcript → Markdown already exists client-side (`lib/transcript.ts` `transcriptToMarkdown`).

## Changes

### Protocol (`packages/protocol`)

- `rpc.ts`:
  - `sessions.fork { sessionId, upToMessageId?: string }` → `{ sessionId: string }`
    (new session id);
  - `sessions.update { sessionId, title?: string | null, prompt?: string | null,
    metadata?: Record<string, unknown> | null }` → `{ ok: true }` (extends what
    `sessions.updateMetadata` covers; keep the old method for compatibility or fold it in);
  - `sessions.export {}` is **not** an RPC — export is generated in the browser (see Web).

### Agent (`packages/agent`)

- `hub-runtime.ts`:
  - `forkSession(sessionId, upToMessageId?)`:
    1. try the hub command `session.fork` with `{ sessionId, beforeRunCount? }` (derived from the
       message anchor) — if the handler accepts it and returns a new sessionId, use it;
    2. otherwise fallback: read the record + transcript (`readResumableMessages`), truncate to
       `upToMessageId` (or all), `cline.start` a fresh session in the same workspace with the
       same provider/model/mode/reasoning and the fork metadata; return the new id.
  - `updateSession(sessionId, { title?, prompt?, metadata? })` → `cline.update(sessionId, …)`;
    keep `updateSessionMetadata` delegating to it.

### Web (`apps/web`)

- `lib/transcript.ts`: add `transcriptToHtml(messages, title?)` (unit-tested): self-contained
  HTML document (inline CSS, `<details>` for thinking blocks, `<pre>` for tool JSON), HTML-escaped
  everywhere (reuse the escaping rules from `transcriptToMarkdown` fences).
- `lib/download.ts` (new, tiny): `downloadTextFile(name, mime, text)` via Blob + anchor click.
- Session context menu (`SessionList.tsx`):
  - **Fork session** → `sessions.fork` for the whole session (anchor at the last message) → toast
    + select the new session;
  - **Export as HTML** → hydrate messages if needed (`sessions.messages`), build the document,
    download `<title-or-id>.html`;
  - **Edit details…** → dialog with title + prompt textarea (+ read-only metadata JSON) →
    `sessions.update`.
- `MessageItem`/`ChatView`: optional **Fork from here** in the assistant-message context menu
  (`upToMessageId`) — hidden for the last message (same as fork-all).
- `lib/store.ts`: `forkSession(sessionId, upToMessageId?)` (refresh list + select the new id),
  `updateSession(sessionId, fields)` (refresh summaries).

## Tests

- `packages/agent/src/hub-runtime.test.ts`: fork fallback path (no `session.fork` support → new
  session started with sliced `initialMessages` + fork metadata); `update` passes prompt/title.
- `apps/web/src/lib/transcript.test.ts`: HTML escaping (`<script>`, ampersands, quotes), thinking
  `<details>`, tool fences, empty transcript.
- `packages/protocol/src/rpc.test.ts`: fork/update schemas.
- Manual: fork a 3-turn session at turn 2 → new session holds turns 1–2 and continues
  independently; export opens a readable standalone HTML file; edit title/prompt persists.

## Trade-offs / notes

- Forking copies the transcript (messages) but not workspace files; both sessions share one
  workspace — same as Cline's fork semantics.
- The browser-side HTML export avoids new server endpoints; images (`ChatMessage.images`, plan 21)
  are embedded as data URLs when present.
- Prompt editing changes what the session list shows for that session's original request; it does
  not rewrite the model transcript history.
