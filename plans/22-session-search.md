# Plan 22 — Session search

## Problem

The sidebar lists sessions newest-first (`sessions.list`) with no way to find one by title,
workspace, or transcript content. The Hub already answers `session.search` with ranked content
hits (`HubSessionSearchHit[]`: sessionId, documentId, ordinal, role, startedAt, workspaceRoot,
title, snippet, score), and `HubSessionClient.searchSessions({ query, limit?, workspaceRoot? })`
exposes it — nothing in the web app calls it.

## Groundwork verified in `@cline/core@0.2.3`

- Hub command `session.search` input `{ query: string; limit?: number; workspaceRoot?: string }`,
  result `{ hits: HubSessionSearchHit[] }`; `HubUIClient.searchSessions` / `HubSessionClient.
  searchSessions` wrap it; `NodeHubClient.command("session.search", …)` works from the agent
  (shared hub client, plan 18).
- `sessions.list`/`sessions.messages` stay the source of truth for the sidebar rows; search hits
  only point at sessions (and provide a snippet).

## Changes

### Protocol (`packages/protocol`)

- `rpc.ts`: new RPC `sessions.search`
  - params: `{ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(50).optional(), workspaceRoot: z.string().optional() }`
  - result: `{ hits: z.array(SessionSearchHitSchema) }` where
    `SessionSearchHitSchema = { sessionId, title: string.optional(), workspaceRoot: string.optional(),
    snippet: string, role: string, ordinal: number, startedAt: z.string().optional(), score: number }`.
  - mode: `request`, timeout 15 s.

### Agent (`packages/agent`)

- `hub-runtime.ts` `searchSessions(params)`: `nodeHub.command("session.search", { query, limit,
  workspaceRoot })` → map `hits` (drop documentId/ordinal internals except ordinal for ordering,
  clamp snippet length to ~300 chars). On hub error/unsupported command, throw a protocol error
  the web recognises (`rpc_failed` with "search unavailable") so the UI falls back to the local
  filter.

### Web (`apps/web`)

- `lib/session-search.ts` (new, unit-tested):
  - `filterSessionsLocal(sessions, query)` — case-insensitive match on title, workspaceRoot
    basename, provider/model, status (what the sidebar shows) — runs instantly on every keystroke;
  - `mergeSearchHits(sessions, hits, query)` — attach server hits to loaded sessions (a session
    missing from the loaded list is shown as a minimal row fetched via `sessions.get`, or the list
    is refreshed first), preserve sidebar order (newest first), de-duplicate per session keeping
    the best score;
  - `highlightSegments(text, query)` — returns text segments for `<mark>` rendering.
- `components/SessionList.tsx`:
  - search input above the session list (placeholder "Filter sessions…", clear ×); debounce
    ~250 ms before calling `sessions.search` for content hits (min query length 2); local filter
    applies immediately; while server search is pending show a subtle spinner;
  - hit rows show the matching `snippet` (with `<mark>` segments) under the title;
  - empty state distinguishes "no matches" from "no sessions";
  - Escape clears; collapsing groups keeps working; the workspace group filter still applies.
- `lib/store.ts`: `searchSessions(machineId, query)` action (thin socket call, no persistent
  state) + a per-machine `searchStatus` for the spinner.

## Tests

- `packages/protocol/src/rpc.test.ts`: params/result validation (empty query rejected).
- `packages/agent/src/hub-runtime.test.ts`: `searchSessions` calls the hub command and maps hits;
  hub failure surfaces as an error the store can catch.
- `apps/web/src/lib/session-search.test.ts`: local filter, hit merging/dedupe, highlight segments.
- Manual: search by title (local), by a phrase from an old transcript (server hit with snippet),
  and with search unavailable (fallback + one toast).

## Trade-offs / notes

- Server search is best-effort: a missing hub index or older hub degrades to the local filter with
  a single "Content search is unavailable on this hub" toast.
- No new persisted state — search is a view concern; the full session list is still loaded as
  today.
- Cross-machine search is not attempted (the query goes to the selected machine only); the
  machine selector stays the scope.
