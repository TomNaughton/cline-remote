# Plan 13 — Per-session workspace selection, `@` file mentions and `/` commands

## Problem

- The agent was bound to a single `--workspace` directory: `buildSessionStartInput` pinned
  `config.workspaceRoot` to the agent's workspace, the composer hardcoded
  `workspaceRoot: machine.workspaces[0]` on session create, and there was no way to pick a
  workspace when starting a session.
- The composer had no `@` file references (the VS Code extension's main way to add file context)
  and no `/` commands (e.g. deep planning).

## Groundwork verified in `@cline/core@0.2.3`

- The hub's `session.create` accepts a per-session `workspaceRoot` + `cwd`, so the shared hub
  daemon hosts sessions in any local directory.
- Core's turn pipeline (`prepareTurnInput`) already extracts `@path` tokens from prompts
  (`/(^|[\s])@([^\s]+)/g`, trailing punctuation stripped), matches them against the session
  workspace's `getFileIndex()` and attaches them as `userFiles` (`run.start` →
  `attachments.userFiles`). Mentions cannot contain whitespace, so such paths never resolve.
- Core resolves runtime slash commands for **skills and workflows**
  (`createUserInstructionConfigService` → `listRuntimeCommands()`); the built-in VS Code commands
  (`/deep-planning`, `/newtask`, `/smol`, …) are host features and are not in Core.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`: `WorkspaceFilesParamsSchema` (`{ workspaceRoot?, query?, limit? }`),
  `WorkspaceCommandViewSchema` (`{ name, kind: "skill"|"workflow", description? }`),
  `WorkspaceCommandsParamsSchema`, `WorkspaceDirsParamsSchema` (`{ path? }`),
  `WorkspaceDirEntrySchema`, `WorkspaceDirShortcutSchema`, `WorkspaceDirsResultSchema`
  (`{ path, parent?, entries, shortcuts?, truncated? }`).
- `rpc.ts`: three read-only `request` RPCs (15 s): **`workspace.files`** → `{ files: string[] }`,
  **`workspace.commands`** → `{ commands }`, **`workspace.dirs`** → `WorkspaceDirsResult`.
  `BROWSER_ALLOWED_METHODS` picks them up automatically — the relay validates/forwards them with
  no server changes (not audited: read-only).
- `test/fixtures.ts`: fixtures for the new methods (the registry test requires one per method).

### Agent (`packages/agent`)

- `config.ts` / `cli.ts`: `--workspace` is repeatable (`multiple: true`); `AgentConfig.workspaces`
  (first = primary `workspaceRoot`); env / cwd fallback; dedupe; every configured directory is
  validated.
- `workspace-access.ts` (new): `resolveWorkspaceRoot(requested, { configured, isDirectory? })` —
  blank → primary; configured match (case-insensitive on Windows, no fs probe); otherwise a
  **custom path** that must be absolute and an existing directory, else
  `ProtocolError("invalid_params", …)`. Configured paths are returned verbatim.
- `directory-browse.ts` (new): `listDirectories(requested?, { homeDir?, workspaces?, platform? })` —
  expands `~`, defaults to home, validates the directory, lists subdirectories only (symlinked
  dirs followed), sorted case-insensitively, capped at `MAX_DIRECTORY_ENTRIES` with `truncated`,
  computes `parent` (omitted at root), builds `shortcuts` (Home, configured workspaces, Windows
  drive roots).
- `workspace-files.ts` (new): pure `filterWorkspaceFiles(files, query, limit)` — basename prefix →
  basename contains → path contains, alphabetical ties, shallowest-first for empty queries,
  excludes whitespace-containing paths, default limit 50.
- `workspace-commands.ts` (new): `listWorkspaceCommands(workspaceRoot)` via Core's
  `createUserInstructionConfigService({ skills, workflows })` → `listRuntimeCommands()`; failures
  → `[]`.
- `slash-commands.ts` (new): pure `resolveSlashCommand({ prompt, mode })` — `/plan <text>` and
  `/act <text>` switch the turn's mode, `/deep-planning <text>` switches to Plan mode and prepends
  `DEEP_PLANNING_PREAMBLE` (investigate → clarify → `implementation_plan.md` → ordered steps, no
  code edits until approved). Unknown `/name` tokens (skills/workflows) and non-leading slashes
  pass through. Bare built-ins resolve to an empty prompt and are rejected with
  `emptySlashCommandMessage`.
- `session-input.ts`: `config.workspaceRoot = params.workspaceRoot ?? opts.workspaceRoot`;
  `cwd = params.workspaceRoot ?? opts.cwd ?? opts.workspaceRoot`.
- `hub-runtime.ts`: `workspaces?: string[]` option → `info.workspaces`; `startSession` resolves and
  validates the requested workspace and the slash command before `buildSessionStartInput` (so
  `config.mode`/metadata reflect the final mode) and dispatches the resolved prompt; `sendMessage`
  resolves slash commands before `cline.send` (emitting `turn.error` for bare built-ins);
  `listWorkspaceFiles` (Core `getFileIndex` + filter) and `listWorkspaceCommands`.
- `runtime.ts` / `index.ts`: `AgentRuntime.listWorkspaceFiles` + `listWorkspaceCommands`; RPC cases
  for `workspace.files` / `workspace.commands`; **`workspace.dirs` answered by the agent shell**
  directly (no hub dependency).
- `test/fake-runtime.ts`: canned `workspaceFiles` / `workspaceCommands` options + methods.
- `scripts/fake-agent.ts`: repeatable `--workspace`; canned `workspace.files` / `workspace.commands`
  and a canned directory tree for `workspace.dirs`.

### Web (`apps/web`)

- `lib/mention.ts` (new, unit-tested): `findMentionQuery` (mirrors Core's whitespace-delimited `@`
  rule; ignores emails), `findSlashQuery` (leading `/token`), `applyCompletion` (replace token,
  add a trailing space when needed, return caret), `BUILTIN_SLASH_COMPLETIONS` (`deep-planning`,
  `plan`, `act`), `filterSlashCompletions`.
- `lib/workspace-browse.ts` (new, unit-tested): `buildBreadcrumbs` (POSIX + Windows + UNC) and
  `pathBasename`.
- `store.ts`: `commandsByMachineWorkspace` cache (`WorkspaceCommandsState`, `workspaceCommandsKey`)
  and actions `searchWorkspaceFiles`, `listWorkspaceDirs`, `loadWorkspaceCommands`.
- `components/WorkspaceBrowserDialog.tsx` (new): remote folder picker on `DialogFrame` — breadcrumb
  navigation, Up, shortcuts (Home / workspaces / drives), subdirectory list, loading/error states,
  `truncated` hint, "Select this folder".
- `components/Composer.tsx`:
  - new-session workspace picker: configured workspaces + **Custom path…** (text input +
    **Browse…** button opening the dialog); the chosen path is sent as `workspaceRoot` and must be
    non-empty for custom; active sessions show their recorded workspace read-only and use it as
    the completion scope;
  - `@` autocomplete: debounced (150 ms) `workspace.files` query, listbox above the textarea,
    ↑/↓/Enter/Tab/Esc + click, inserts `@path `, stale-response guarded;
  - `/` palette: built-ins + workspace skills/workflows (lazy-loaded via `workspace.commands`),
    inserts `/name ` and flips the mode toggle for `/plan` / `/deep-planning` / `/act`;
  - caret restored after a completion via `pendingCaretRef`.

## Trade-offs / notes

- Custom workspace paths and directory browsing are exposed to the authenticated admin (same trust
  domain as the agent); the picker lists directory names only.
- `/deep-planning` persists the expanded preamble in the session transcript.
- `@` mentions exclude whitespace-containing paths (Core parses `@\S+`).
- Skill/workflow expansion in hub-daemon sessions relies on Core's runtime command handling; the
  agent-side resolver is isolated in `slash-commands.ts` if an explicit fallback is ever needed.
