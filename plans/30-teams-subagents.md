# Plan 30 — Agent teams & subagent controls

## Problem

Our agent hard-codes `enableSpawnAgent: true` and `enableAgentTeams: false` in both
`session-input.ts` and `resumeSessionInHub`. Users cannot turn subagents off, cannot enable
Cline's agent teams (`/team`, coordinator + teammates sharing a task board/mailbox/mission log),
and the chat view renders subagent/teammate tool calls flat — no attribution or grouping. Core
already emits team progress (`team_progress` event with `TeamProgressLifecycleEvent` /
`TeamProgressSummary`) and per-tool-event agent identity (`teamAgentId`, `teamRole` in event
payloads).

## Groundwork verified in `@cline/core@0.2.3`

- `CoreRuntimeFeatures { enableTools, enableSpawnAgent, enableAgentTeams, disableMcpSettingsTools?,
  mcpApps?, yolo? }` — part of `CoreSessionConfig`; teams keep state in
  `~/.cline/data/db/teams.db`; teams are unavailable in yolo mode.
- `CoreSessionEvent` includes `team_progress { teamName, lifecycle, summary }`; hub event
  `team.progress`; `HubSessionClient.streamTeamProgress` exists.
- `tool.started`/`tool.updated`/`tool.finished` payloads carry `teamAgentId` / `teamRole`
  (`"lead" | "teammate"`) per hub definition (`HubToolEventPayload`).
- Subagent approvals: approving `spawn_agent` approves everything the subagent does (Cline
  semantics — no per-subagent approval prompts).
- Rebuild mechanism (plan 14/19) is the supported way to change runtime flags mid-session.

## Changes

### Protocol (`packages/protocol`)

- `StartSessionParamsSchema`: add `enableTeams: z.boolean().optional()` (default `false`) and
  `enableSubagents: z.boolean().optional()` (default `true`); persisted in metadata
  (`metadata.enableTeams`, `metadata.enableSubagents`).
- `SessionSummarySchema`: add `enableTeams?: boolean`, `enableSubagents?: boolean`.
- `chat.ts`:
  - `ToolEventViewSchema`: add `agentId?: string`, `teamRole?: "lead" | "teammate"`.
  - New `ChatEvent`: `team.progress { teamName: string; lifecycle: unknown; summary: unknown }`
    (bounded JSON; the web only shows a one-line banner).

### Agent (`packages/agent`)

- `session-input.ts` and `resumeSessionInHub`: `enableAgentTeams: params.enableTeams === true`,
  `enableSpawnAgent: params.enableSubagents !== false`; persist both in `sessionMetadata`.
- `syncSessionRuntimeIfNeeded` (plan 19 helper): also rebuild when the requested
  `enableTeams`/`enableSubagents` differs from the recorded metadata.
- `event-normalizer.ts`: map `team_progress` → `team.progress`; copy `teamAgentId`/`teamRole`
  onto tool events (`agentId`, `teamRole`).
- `mapSessionRecordToSummary`: expose both flags.

### Web (`apps/web`)

- `Composer.tsx` options: checkboxes **Allow subagents** (default on) and **Enable agent teams
  (experimental)** (default off; disabled with an explanation while mode is auto-approve/yolo-like
  or while streaming); synced to the active session like the mode/auto-approve toggles; sent as
  `enableTeams`/`enableSubagents` on create and send (rebuild when changed).
- `lib/chat-reducer.ts`: tool events carry `agentId`/`teamRole`; `team.progress` updates
  `ChatState.team` (`{ teamName?, summary?, updatedAt } | undefined`), cleared on `turn.done`/new
  session.
- `components/ChatView.tsx`:
  - Tool calls group by agent: the lead's cards render as today; cards with
    `teamRole === "teammate"` or an `agentId` different from the root agent render inside a
    collapsible **Subagent / Teammate `<name>`** section (name from `summary` when available,
    else the agentId suffix); nested `spawn_agent` calls stay in the parent's group;
  - a slim team banner above the transcript while a team is active ("Team *name*: N teammates ·
    M tasks") from `team.progress.summary`.
- `lib/store.ts`: pass the flags through `send()` config for both create and send paths; optimistic
  summary patch like `patchSessionMode`.

## Tests

- `packages/agent/src/session-input.test.ts`: default flags (subagents on, teams off), explicit
  both, persisted metadata.
- `packages/agent/src/hub-runtime.test.ts`: rebuild triggered when flags differ; normalizer maps
  `team_progress` + agent identity onto tool events.
- `apps/web/src/lib/chat-reducer.test.ts`: tool-event agent attribution, team banner state
  set/cleared.
- Manual: run a prompt asking for subagents in parallel → grouped cards; enable teams, prompt
  `/team …` → banner + teammate groups; team restore after reload shows the same grouping.

## Trade-offs / notes

- Teams are experimental in Cline and disabled in yolo mode — the UI explains why the checkbox is
  disabled in that case.
- Approving `spawn_agent` still approves everything a subagent does (Cline semantics); the
  approval modal copy for `spawn_agent` should say so.
- Team state persists in `teams.db` on the Cline machine (resume works via the session id, same
  as `cline --id`).
