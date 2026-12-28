# Plan 36 — Local models manager (Ollama / LM Studio)

## Problem

Cline manages local runtimes from the CLI (`cline local`: list hardware/runtimes/models, download,
load/unload, delete, context length, server URL, API key) and Desktop ("Run models on your own
computer"). The web app has no local-model surface: local providers only work if already configured
on the Cline machine.

## Groundwork verified in `@cline/core@0.2.3`

- `@cline/core` exports the local-model service used by the CLI:
  - `getLocalModelsStatus(requested?: LocalRuntime)` → `LocalModelsStatus` (hardware, known
    runtimes `ollama` / `lmstudio`, their status, server URLs, installed models with sizes and
    context info — inspect the exact shape via `services/local-models/local-models-service.d.ts`
    and `@cline/shared/dist/local-models.d.ts` before coding);
  - `startLocalModelPull(runtime, model, onProgress)` → `LocalModelPullProgress` (async download
    with progress callbacks; requesting an in-flight model returns its progress);
  - `cancelLocalModelPull(runtime, model)`;
  - `LOCAL_RUNTIME_BACKENDS`.
- These run on the **agent machine** (where Ollama / LM Studio live) — the agent imports them
  directly from `@cline/core`.
- Switching the session's provider to the local model is a normal catalog/connection concern
  (`providers.catalog` lists local providers once configured; `updateSessionConnection` covers
  provider/model per turn) — no new mechanism needed.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`:
  - `LocalRuntimeViewSchema { runtime: "ollama" | "lmstudio" | string, installed: boolean,
    running: boolean, serverUrl?: string, models: Array<{ id: string, sizeBytes?: number,
    loaded?: boolean, contextLength?: number, modifiedAt?: string }> }`;
  - `LocalModelsStatusViewSchema { runtimes: LocalRuntimeView[], hardware?: { cpu?: string,
    memoryBytes?: number, gpu?: string } }` (trim whatever the status object carries, bounded).
  - `LocalPullProgressSchema { runtime, model, status: "downloading" | "done" | "error",
    completedBytes?: number, totalBytes?: number, percent?: number, error?: string }`.
- `rpc.ts`:
  - `local.status { runtime?: "ollama" | "lmstudio" }` → `{ status: LocalModelsStatusView }`
    (30 s; probes the local runtime);
  - `local.pull { runtime, model }` → dispatch-style? Downloads take minutes → **poll model**:
    `local.pull { runtime, model }` returns immediately with the current progress; the web polls
    `local.pullProgress { runtime, model }` every 1–2 s (or receives `notice` events the agent
    pushes — pick polling: no new event type, simpler);
  - `local.cancelPull { runtime, model }` → `{ ok: true }`;
  - `local.load { runtime, model, contextLength?: number }` → `{ ok: true, error?: string }`
    (loads into memory / unloads the previously used local model — verify the core helper; if
    core exposes only pull/status, call the runtime HTTP API for load/unload);
  - `local.unload { runtime, model }` → `{ ok: true }`;
  - `local.delete { runtime, model }` → `{ ok: true }`;
  - `local.setServer { runtime, serverUrl?: string, apiKey?: string }` → `{ ok: true }`
    (write-only apiKey; persists in the runtime config the core reads).

### Agent (`packages/agent`)

- `local-models.ts` (new): wraps `getLocalModelsStatus`, `startLocalModelPull`,
  `cancelLocalModelPull`; keeps a small in-memory map of in-flight pull progress per
  `runtime:model` updated by the `onProgress` callback → `local.pullProgress` reads it (final
  `done`/`error` states retained for 5 min). Load/unload/delete/setServer: use the core's
  runtime adapters if exported; otherwise call the Ollama (`/api/pull`, `/api/generate` keep-alive,
  `/api/delete`) and LM Studio (OpenAI-compatible `v1/models`, `lms`-less HTTP where available)
  endpoints from the agent; mark LM Studio load/unload as unsupported when the runtime has no API
  (show a message).

### Web (`apps/web`)

- `components/LocalModelsDialog.tsx` (new; from the machine header menu):
  - runtime cards (Ollama / LM Studio): installed/running badges, server URL, hardware line;
  - model list per runtime: name, size, loaded badge, context length selector (on load), actions
    **Load** / **Unload** / **Delete** (confirm), **Download** input (model name) + progress bar
    while a pull is in flight (poll `local.pullProgress`), **Cancel**;
  - "Use this model" button: sets the composer's provider/model to the local provider entry
    (via the existing catalog) — the actual switch stays in the composer so the session config
    flow is unchanged;
  - server URL + API key form per runtime (`setServer`, key write-only).
- `lib/store.ts`: `localModelsByMachine` cache + actions; poll helper with cleanup on dialog close.

## Tests

- `packages/agent/src/local-models.test.ts`: status mapping; pull progress map transitions
  (downloading → done/error); cancellation; `local.pullProgress` reads the map.
- `packages/protocol/src/rpc.test.ts`: schemas.
- Manual (machine with Ollama): start a small pull, watch progress, cancel; load a model and send
  a turn with it; unload; delete.

## Trade-offs / notes

- Pulls can be long; polling keeps the WS protocol event-free and bounded, and progress lives only
  in the agent process (a restart loses progress display, not the download itself — Ollama keeps
  pulling server-side).
- Hardware/GPU details are formatted as text from the core status object; no new probing.
- LM Studio's load/unload/delete API coverage varies by version — degrade with a clear message
  instead of pretending.
