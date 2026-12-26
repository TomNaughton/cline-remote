# Plan 16 — Workspace-agnostic PC connections and workspace-grouped sessions

## Problem

- `MachineCard` rendered `machine.workspaces` (the agent's `--workspace` list, e.g. `cline-remote`)
  directly under the PC name, so the PC connection looked like it belonged to one workspace.
- The **Sessions** sidebar was a flat list even though `SessionSummary` carries a per-session
  `workspaceRoot`. With sessions from several folders interleaved, there was no way to see which
  sessions belonged to the same workspace, and the same Windows folder appeared with different
  drive-letter casing (`c:\…` from the VS Code extension, `C:\…` from web-created sessions).
- A new session's workspace picker only offered the agent's `--workspace` paths (plus Custom path),
  so workspaces already used by other sessions had to be retyped or browsed to.

## Changes

### Web (`apps/web`)

- `lib/session-groups.ts` (new, unit-tested):
  - `workspaceGroupKey` — normalizes a workspace root into a group key: Windows paths compare
    case-insensitively (varying drive-letter casing merges), POSIX paths stay case-sensitive;
    missing/blank roots share `NO_WORKSPACE_GROUP_KEY`.
  - `workspaceLabels` — short folder-name labels; colliding labels (case-insensitive) become
    `parent/folder` so `…/Downloads/repo` and `…/Projects/Repo` stay distinguishable.
  - `groupSessionsByWorkspace` — groups sessions by workspace preserving the session list order
    (group order = first appearance, session order within a group kept); sessions without a
    workspace go into a shared `No workspace` group.
  - `workspacePickerOptions` — configured workspaces first, then every workspace used by a
    session on this machine, deduplicated case-insensitively on Windows.
- `components/MachineCard.tsx`: dropped the workspace list (and its `basename` helper) from the
  PC connection card; it now shows only the PC's name, host/platform/version and last seen.
- `components/SessionList.tsx`: sessions render in per-workspace groups. Each group header is a
  button with `aria-expanded` / `aria-controls`, a rotating chevron, folder icon, label and session
  count; the rows collapse via `hidden`. Collapsed group keys persist per machine in
  `localStorage` (`cline-remote.session-groups:<machineId>`), survive the mobile drawer remounting,
  and reset when switching machines. The group containing the active session is auto-expanded
  (e.g. a new session created in a collapsed group) without preventing a manual collapse afterwards.
- `components/Composer.tsx`: the new-session **Workspace** select now lists configured workspaces
  plus workspaces already used by sessions (via `workspacePickerOptions`), labeled with the
  disambiguated `workspaceLabels`; the selected value is kept as an option when the list changes.
  `Custom path…` / **Browse…** are unchanged.

### Docs

- README: the **Sessions: workspaces…** section now documents that a PC connection is
  workspace-agnostic, the workspace-grouped session sidebar, and the extended Workspace picker.

## Tests

- `lib/session-groups.test.ts`: Windows/POSIX key normalization, casing-variant merging, group and
  session ordering, missing-workspace grouping, duplicate-label disambiguation, picker options.

## Trade-offs / notes

- Group headers show the folder name (or `parent/folder` when names collide); the full path is the
  tooltip. Two deeply nested folders with identical `parent/folder` names still share a label.
- Collapse state is per browser (localStorage) and keyed by normalized workspace path, so renaming
  a folder starts it expanded again.
- The agent still takes `--workspace` to advertise default/suggested workspaces; it remains only a
  default and a set of suggestions — any absolute directory on the machine can be used per session.
