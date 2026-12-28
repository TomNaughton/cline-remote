# Plan 38 — Worktree sessions

## Problem

Cline CLI's `--worktree` auto-creates a detached git worktree under `~/.cline/worktrees/` and runs
the task there, so the main checkout stays untouched (Kanban uses the same idea per task). The web
app binds every session to a workspace directory; there is no way to start a session in an
isolated worktree — users must create one manually on the machine and type its path as a custom
workspace.

## Groundwork

- `simple-git` is already a dependency of `@cline/core`; the agent can also shell out to `git`
  via `node:child_process` (simplest, explicit args, no new dependency).
- A session's workspace is just `workspaceRoot`/`cwd` on `StartSessionParams`
  (`buildSessionStartInput`); the agent validates absolute directories in `workspace-access.ts`
  and the workspace must be trusted by Cline (`trusted-workspaces.json`).
- Cline CLI conventions: worktree location `~/.cline/worktrees/<name>` (detached HEAD), branch
  naming left to the user; a worktree of a trusted repo inherits trust via path? — **verify**:
  the trust list holds exact paths, so a new worktree path may need trust. Plan handles this:
  detect the trust error and tell the user to run `cline` trust or add the path.

## Changes

### Protocol (`packages/protocol`)

- `rpc.ts`:
  - `workspace.createWorktree { workspaceRoot, name?: string }` → `{ path: string,
    baseCommit?: string }` — creates `~/.cline/worktrees/<slug>` from the repo at
    `workspaceRoot` (detached HEAD at current HEAD), returns the absolute path. Errors:
    `not_a_git_repo`, `already_exists`, `invalid_name`, `git_failed`.
  - `workspace.removeWorktree { workspaceRoot, path }` → `{ ok: true }` — only removes worktrees
    under `~/.cline/worktrees/` (path guard); refuses if the worktree has uncommitted changes
    unless `force: true` is passed (confirm in UI).
- `StartSessionParamsSchema`: add `worktree: z.boolean().optional()` — when true the agent
  creates a worktree from `workspaceRoot` (name slug = session title/timestamp) and uses its path
  as the session's `workspaceRoot`/`cwd`. `SessionSummarySchema.worktreeOf?: string` (metadata)
  to show the origin.

### Agent (`packages/agent`)

- `worktrees.ts` (new, unit-tested with temp git repos):
  - `slugifyWorktreeName(name)` (`^[A-Za-z0-9._-]{1,48}$` after slugifying, unique suffix on
    collision), `worktreesRoot()` = `<CLINE_DATA_DIR>/../worktrees` (i.e. `~/.cline/worktrees`
    matching the CLI — verify the CLI's exact path convention and follow it);
  - `createWorktree(repoRoot, name)`: validate `repoRoot` is a git repo
    (`git -C <root> rev-parse --show-toplevel`), `git -C <root> worktree add --detach <path> HEAD`;
    returns `{ path, baseCommit }`; rejects paths outside the worktrees root for removal;
  - `removeWorktree(repoRoot, path, force?)`: `git -C <root> worktree remove [--force] <path>` +
    `git worktree prune`.
- `hub-runtime.ts` `startSession`: if `params.worktree === true` → create the worktree first
  (from the validated `params.workspaceRoot`), use the returned path for `workspaceRoot`/`cwd`,
  record `metadata.worktreeOf = params.workspaceRoot`. Trust errors from the hub surface with the
  existing workspace-trust guidance plus the worktree path.
- `workspace.dirs` (folder picker): unchanged; worktrees are not listed specially (they appear
  under `~/.cline/worktrees` when browsing Home).

### Web (`apps/web`)

- `Composer.tsx` workspace picker: for a new session, after the workspace options add an action
  **New worktree from “<workspace>”…** → sets a `worktree: true` flag (chip shown next to the
  picker with an × to cancel) and optionally prompts for a name (default: timestamp slug). Sent
  as `worktree: true` on `sessions.create`; the created session's summary shows a worktree badge
  (tooltip: full path, "from <workspace>").
- Session context menu: **Copy worktree path** when `worktreeOf` is set; optional **Remove
  worktree** for non-active sessions (calls `workspace.removeWorktree`, confirm; hidden when the
  session is running or the path is outside `~/.cline/worktrees`).
- `lib/store.ts`: `send()` create path passes `worktree`; `createWorktree/removeWorktree`
  actions for the menu.

## Tests

- `packages/agent/src/worktrees.test.ts` (temp git repo via `git init` in `mkdtemp`): create →
  detached worktree exists; name collisions; non-repo error; remove guard (uncommitted changes →
  error unless forced; path outside root rejected).
- `packages/agent/src/hub-runtime.test.ts`: `worktree: true` creates a worktree and starts the
  session in it; metadata `worktreeOf` recorded.
- `packages/protocol/src/rpc.test.ts`: params/results.
- Manual on a trusted repo: create a worktree session, edit files, confirm the main checkout is
  untouched; remove the worktree from the menu.

## Trade-offs / notes

- Matches the CLI's location convention (`~/.cline/worktrees/`); if the CLI path differs in the
  installed version, follow the CLI (`cli.ts --worktree` help) — the path is only a default.
- Worktree trust: Cline trusts workspace paths explicitly; a fresh worktree path may need to be
  added to `trusted-workspaces.json`. The error guidance tells the user the exact path; optionally
  the agent can call the core trust helper if exported (verify before adding).
- Cleanup is manual (menu) in v1: deleting a session does not delete its worktree.
- `git` must be on PATH on the Cline machine (it already is for checkpoints).

## Implementation notes (as built)

- New protocol error codes `not_a_git_repo`, `invalid_name`, `git_failed` added to `ERROR_CODES`
  (mapped to HTTP 400 in the server); `already_exists` reused for path races.
- `StartSessionParamsSchema` also carries an optional `worktreeName` so the web composer's
  optional name field reaches `createWorktree`; the default is the timestamp slug.
- `workspace.createWorktree` / `workspace.removeWorktree` are `AgentRuntime` methods
  (`ClineHubRuntime` resolves the repo via `resolveWorkspaceRoot`, derives the worktrees root
  from `resolveDataDir()`), handled by the agent shell's RPC switch and audited by the relay.
- Verified `@cline/core@0.2.3` does **not** export a trust helper (`isWorkspaceTrusted` /
  `trustWorkspace` are not in its published `.d.ts`), so the agent wraps hub trust errors with
  the worktree path and the `trusted-workspaces.json` guidance instead of trusting automatically.
- The web decides whether to show **Remove worktree** with a path heuristic
  (`lib/worktree.ts#isUnderClineWorktrees` — `…/.cline/worktrees/<name>`); the agent enforces
  the real path guard.
