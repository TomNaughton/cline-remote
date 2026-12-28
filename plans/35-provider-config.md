# Plan 35 — Provider configuration & account from the web

## Problem

The web composer can pick among **already configured** providers/models (`providers.catalog`,
`providers.models`), but users cannot add a provider, set or rotate an API key, change the model
list, or see Cline-account status — they must SSH to the Cline machine and run `cline auth`.
The Hub exposes: `providers.list`, `providers.models.list`, `providers.models.recommended`,
`providers.settings.save` (`HubProviderSaveResult`), `providers.add` / `providers.models.update`
(`HubProviderMutationResult`) and `cline.account.get_current`; `createHubProvidersApi(client)`
wraps the provider commands.

## Groundwork verified in `@cline/core@0.2.3`

- `createHubProvidersApi(client)`: `list`, `listModels({providerId})`, `recommendedModels()`,
  `saveSettings(input)` → `{ providerId, enabled, settingsPath, clineCredentialsChanged }`,
  `add(input)`, `updateModels({ providerId, models })`.
- Provider credentials live in `~/.cline/data/settings/providers.json` on the Cline machine —
  they must **never** be stored on the relay server or sent back to the browser.
- Our `providers.catalog` RPC already reads the catalog for the composer; `ProviderModelView` will
  gain `contextWindow`/`maxInputTokens` in plan 25.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`:
  - `ProviderSettingsViewSchema { providerId, enabled?: boolean, configured: boolean,
    fields: Array<{ key: string; label: string; secret: boolean; required: boolean;
    value?: string }> }` — secret values are **never** returned (`value` omitted, only
    `configured` + field metadata). Field metadata comes from a static table (see Agent) so the
    browser knows what to render.
  - `RecommendedModelsSchema` (loose: `{ cline?: [...], coding?: [...], free?: [...], clinePass?:
    [...] }` of `{ id, providerId?, name? }`).
  - `AccountInfoSchema { authenticated: boolean, email?: string, organizationName?: string,
    organizationId?: string }` (strip tokens).
- `rpc.ts` (request mode, 30 s):
  - `providers.detail { providerId }` → `{ provider: ProviderSettingsView }` (non-secret values +
    set/not-set flags for secrets);
  - `providers.saveSettings { providerId, settings: Record<string, unknown> }` → `{ saved: boolean,
    enabled: boolean }` (write-only secrets);
  - `providers.add { providerId }` → `{ providerId, modelsCount }`;
  - `providers.updateModels { providerId, models: string[] }` → `{ providerId, modelsCount }`;
  - `providers.recommended {}` → `{ recommended: RecommendedModels }`;
  - `account.current {}` → `{ account: AccountInfo }`.

### Agent (`packages/agent`)

- `providers.ts` (new): wraps `createHubProvidersApi(nodeHub.client)`; static `PROVIDER_FIELDS`
  table for the common API-key providers (anthropic, openai-native, openrouter, gemini, deepseek,
  xai/grok, mistral, ollama/openai-compatible baseUrl, etc.): field keys map to
  `SaveProviderSettingsActionRequest` fields (`apiKey`, `baseUrl`, `modelId`, `awsRegion`, …) —
  verify exact field names against `@cline/shared` provider action types before coding; the table
  is data, easy to extend.
- `account.current`: `nodeHub.command("cline.account.get_current", {})` → map to `AccountInfo`
  (drop tokens/secrets).
- Redaction unit test: responses for `providers.detail`/`saveSettings` never contain the stored
  key value.

### Web (`apps/web`)

- `components/ProvidersDialog.tsx` (new; from the machine header menu or Customisation dialog):
  - provider list: name, configured badge, current model, reasoning defaults;
  - **Add provider**: pick from the unconfigured providers → `providers.add` → opens the edit form;
  - **Edit**: dynamic form from `provider.fields` (secret inputs show "•••• (set)" placeholder;
    blank leaves the stored value — `saveSettings` receives only changed fields), Save → toast,
    refresh catalog (invalidate `catalogByMachine`);
  - **Models**: edit the model list for a provider (`providers.updateModels`) with a "Load
    recommended" helper (`providers.recommended`);
  - **Account** section: signed-in status / email / org (read-only). Sign-in and OAuth (Cline
    account, Claude Code, Codex) stay CLI-side (`cline auth`) in this plan — the section shows the
    command to run.
- `lib/store.ts`: `providerDetails` cache + actions.

## Tests

- `packages/agent/src/providers.test.ts`: field-table → request mapping; redaction
  (`providers.detail` output has no secret values); account mapping strips tokens.
- `packages/protocol/src/rpc.test.ts`: new schemas.
- Manual: add an API-key provider from the web, see it in the composer catalog, send a turn;
  rotate a key; account info renders.

## Trade-offs / notes

- **Secrets never leave the Cline machine as readable values** — write-only from the browser; the
  relay server sees the key only in transit inside the authenticated WSS/HTTPS channel (same trust
  model as approvals). Document this in the dialog.
- OAuth provider flows (browser redirects, device codes) are deferred: the loop needs an
  interactive redirect the agent machine must receive; out of scope for v1 — use `cline auth`.
- Enterprise remote configuration (org-managed providers) is out of scope.
