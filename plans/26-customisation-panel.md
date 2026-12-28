# Plan 26 — Customisation panel (skills, workflows, rules, plugins, tools, MCP toggles)

## Problem

Cline has a Customize surface: enable/disable skills, workflows, rules, plugins, built-in tools
and MCP servers; create rules (`/newrule`) and skills. The web app only lists skills/workflows in
the `/` palette (`workspace.commands`) — no way to see what is loaded for a workspace, toggle it,
or create a rule/skill.

## Groundwork verified in `@cline/core@0.2.3`

- `cline.settings` (`ClineCoreSettingsApi`):
  - `list(input?)` → `CoreSettingsSnapshot { workflows, rules, plugins, skills, tools, mcp }` of
    `CoreSettingsItem { id, name, path, kind, source: "global" | "workspace" | "builtin" |
    "global-plugin" | "workspace-plugin", enabled?, description?, toggleable?, pluginName?,
    contributions?, loadError? }`;
  - `toggle(input)` → `CoreSettingsMutationResult { snapshot, changedTypes }`; input extends the
    list input with `{ type, id?, path?, name?, enabled? }`.
- Hub exposes the same as `settings.list` / `settings.get` / `settings.patch` / `settings.toggle`
  (`HubUIClient.toggleSetting`).
- Cline's on-disk locations (docs): rules in `.clinerules/` (workspace) or global rules dir;
  skills in `.cline/skills/<name>/SKILL.md` (also `.clinerules/skills`, `.claude/skills`,
  `.agents/skills`, `~/.cline/skills`).

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`: `CoreSettingsItemSchema` (id, name, path, kind enum,
  source enum, enabled?, description?, toggleable?, pluginName?, loadError?, contributions?),
  `CoreSettingsSnapshotSchema` (six arrays), `CoreSettingsMutationResultSchema`.
- `rpc.ts`:
  - `settings.list { workspaceRoot?: string }` → `{ snapshot }` (request, 30 s);
  - `settings.toggle { workspaceRoot?, type: "skills" | "workflows" | "rules" | "plugins" | "tools" |
    "mcp", id?, path?, name?, enabled?: boolean }` → `{ snapshot, changedTypes }`;
  - `settings.create { workspaceRoot, type: "rule" | "skill", name: string, description?: string,
    content?: string }` → `{ path: string }`.

### Agent (`packages/agent`)

- `hub-runtime.ts`:
  - `listSettings(workspaceRoot?)` → `cline.settings.list({ workspaceRoot })`;
  - `toggleSetting(input)` → `cline.settings.toggle({ ...input, workspaceRoot })`, map result;
  - **authoring** (small new module `settings-authoring.ts`, unit-tested):
    - validate `name` (`^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$`), reject path separators/`..`;
    - rule → `<workspaceRoot>/.clinerules/<slug>.md` (create dir if missing; template with the
      name as H1 when `content` is empty);
    - skill → `<workspaceRoot>/.cline/skills/<slug>/SKILL.md` with YAML frontmatter
      (`name: <slug>`, `description: <description>`), `description` required (max 1024 chars);
    - refuse to overwrite an existing file (error `already_exists`).

### Web (`apps/web`)

- `components/CustomisationDialog.tsx` (new; opened from the sidebar machine header menu or a
  "Customise" button next to the machine name):
  - workspace scope selector (the machine's configured workspaces + active session workspace +
    Custom path reuse of the composer picker logic);
  - tabs: **Rules · Skills · Workflows · Plugins · Tools · MCP**, each listing items with source
    badge (global/workspace/builtin/plugin), `enabled` toggle (disabled when `toggleable === false`),
    `loadError` warning chip, plugin contributions summary (tools/skills/hooks/commands counts);
  - **New rule** / **New skill** buttons → small form (name, description for skills, optional
    markdown body) → `settings.create`; on success refresh the snapshot and toast;
  - after any toggle/create, invalidate the composer's workspace-commands cache
    (`commandsByMachineWorkspace`) so the `/` palette reflects the change.
- `lib/store.ts`: `loadSettings(machineId, workspaceRoot)`, `toggleSetting(...)`,
  `createSetting(...)`; `settingsByMachineWorkspace` cache (same keying as
  `commandsByMachineWorkspace`).

## Tests

- `packages/agent/src/settings-authoring.test.ts`: slug validation, traversal rejection, frontmatter
  shape, existing-file refusal (temp dir).
- `packages/agent/src/hub-runtime.test.ts`: `listSettings`/`toggleSetting` delegate to
  `cline.settings` with the right inputs.
- `packages/protocol/src/rpc.test.ts`: snapshot/toggle/create schemas.
- Manual: toggle a workspace rule off → next session prompt reflects it; create a skill → appears
  in `/` palette; plugin/tool toggles reflect the snapshot.

## Trade-offs / notes

- Toggles write Cline's own settings (global vs workspace scoping is core's), so the CLI/IDE and
  the web app always agree.
- Authoring is deliberately minimal (single rule file or single-skill folder): no renaming, no
  moving, no editing existing files from the web in this plan.
- `plugins` and `mcp` rows here are **toggles of what exists**; management (add/remove/reload) is
  plan 32 / plan 27.
