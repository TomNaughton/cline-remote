# Plan 28 — Schedules (cron) management

## Problem

Cline CLI/Desktop/Kanban manage scheduled agents: cron runs with a prompt, workspace, model,
mode, timeout, max-parallel and tags; pause/resume/trigger; execution history, stats, upcoming
and active lists. The web app has none (README lists schedules/cron as deferred). The Hub already
implements the whole surface: `schedule.create | list | get | update | delete | enable | disable |
trigger | list_executions | stats | active | upcoming`, plus events `schedule.created |
updated | deleted | triggered | execution_completed | execution_failed`.

## Groundwork verified in `@cline/core@0.2.3`

- `HubScheduleCreateInput { name, cronPattern, timezone?, prompt, workspaceRoot, cwd?,
  modelSelection?: { provider_id, model_id? }, enabled?, mode?: "act" | "plan" | "yolo",
  systemPrompt?, maxIterations?, timeoutSeconds?, maxParallel?, createdBy?, tags?, runtimeOptions?,
  metadata? }`; `HubScheduleUpdateInput` = same fields optional + `scheduleId`;
  `ScheduleRecord` adds `scheduleId, createdAt, updatedAt, nextRunAt?, lastRunAt?, …`.
- `HubSessionClient` (`@cline/core/hub`) wraps the client side: `createSchedule`, `listSchedules`,
  `getSchedule`, `updateSchedule`, `pauseSchedule`, `resumeSchedule`, `deleteSchedule`,
  `triggerScheduleNow`, `listScheduleExecutions`, `getScheduleStats`,
  `getActiveScheduledExecutions`, `getUpcomingScheduledRuns`.
- Schedules are stored and executed by the Hub daemon (persist across restarts); scheduled runs
  approve their own tool calls (mode `yolo` by default in the CLI).

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`: `ScheduleViewSchema { scheduleId, name, cronPattern, timezone?, prompt,
  workspaceRoot, cwd?, modelSelection?: { providerId?, modelId? }, enabled, mode?: "act" | "plan" |
  "yolo", systemPrompt?, maxIterations?, timeoutSeconds?, maxParallel?, tags?: string[],
  nextRunAt?, lastRunAt?, createdAt?, updatedAt? }`, `ScheduleExecutionViewSchema { executionId?,
  scheduleId, status, startedAt?, finishedAt?, durationMs?, inputTokens?, outputTokens?, cost?,
  error? }` (map loosely from `Record<string, unknown>`), `ScheduleStatsSchema` (loose).
- `rpc.ts` (request mode; `trigger` 30 s):
  - `schedules.list { limit? }` → `{ schedules: ScheduleView[] }`
  - `schedules.get { scheduleId }` → `{ schedule?: ScheduleView }`
  - `schedules.create { input }` → `{ schedule: ScheduleView }` (validated: `name` 1–100,
    `cronPattern` five-field string, `prompt` ≥ 1, `workspaceRoot` absolute)
  - `schedules.update { scheduleId, input }` → `{ schedule: ScheduleView }`
  - `schedules.delete { scheduleId }` → `{ deleted: boolean }`
  - `schedules.setEnabled { scheduleId, enabled }` → `{ schedule: ScheduleView }`
  - `schedules.trigger { scheduleId }` → `{ execution?: ScheduleExecutionView }`
  - `schedules.executions { scheduleId, limit? }` → `{ executions: ScheduleExecutionView[] }`
  - `schedules.stats { scheduleId }` → `{ stats: ScheduleStats }`
  - `schedules.upcoming { limit? }` → `{ runs: Array<{ scheduleId, name, runAt: number }> }`
  - `schedules.active {}` → `{ executions: ScheduleExecutionView[] }`

### Agent (`packages/agent`)

- New `schedules.ts` wrapping `HubSessionClient` schedule methods (shared hub client, plan 18);
  mapping helpers for the loose records (`modelSelection` uses snake_case `provider_id`/`model_id`
  in hub inputs — translate to camelCase for the browser and back).
- `schedules.create|update`: default `createdBy: "cline-remote"`; reject a missing `workspaceRoot`.

### Web (`apps/web`)

- New `components/SchedulesDialog.tsx` (machine-level; opened from the sidebar machine header or a
  dedicated "Schedules" entry):
  - list: name, cron + human hint, next run, enabled switch, last-run badge (ok/failed);
  - **New / Edit** form: name, cron pattern with presets (`*/5 * * * *`, `0 9 * * MON-FRI`, …),
    prompt, workspace (reuse composer workspace options), provider/model from the catalog,
    mode select (act / plan / yolo) with a warning when `yolo` ("runs approve their own tool
    calls"), timeout seconds, max parallel, tags, enabled; validation errors inline;
  - row actions: **Run now**, **Pause/Resume**, **History** (executions table: status, duration,
    tokens, cost, error), **Stats**, **Delete** (confirm);
  - **Upcoming** section (next 10 runs) and **Active now** badge from `schedules.upcoming|active`,
    refreshed on open and after mutations;
  - schedule events from the hub (`schedule.created|updated|deleted|triggered|
    execution_completed|execution_failed`): refresh the list while the dialog is open (poll every
    15 s instead of wiring hub event subscriptions — simpler, bounded).
- `lib/store.ts`: `schedulesByMachine` cache + actions; `lib/cron.ts` (new, unit-tested):
  `validateCron5(expr)` (5 fields, ranges/names/`*`/`,`/`-`/`/`), `describeCron(expr)` for the
  human hint, `cronPresets`.

## Tests

- `packages/protocol/src/rpc.test.ts`: create/update validation (cron shape, absolute workspace).
- `apps/web/src/lib/cron.test.ts`: validator + describe + presets.
- `packages/agent/src/schedules.test.ts`: snake_case↔camelCase mapping; delete/trigger delegation.
- Manual: create a `*/2 * * * *` schedule in a test workspace, see it trigger and the execution
  appear in History; pause it.

## Trade-offs / notes

- Schedules live in the Hub daemon on the Cline machine: they keep running when the agent/browser
  is offline (true parity with `cline schedule`), and require the Hub to be running.
- Delivery routing to connectors (`--delivery-adapter telegram|slack|…`) is not exposed here — it
  belongs with plan 34 (Connectors); until then schedules write results into their sessions.
- No cross-workspace/all-workspaces mode in v1 (the hub supports `allWorkspaces` with
  token-authenticated connections); scope the list to the machine's sessions' workspaces.
