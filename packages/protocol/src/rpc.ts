import { type ZodType, z } from "zod";
import { ChatMessageSchema, PendingPromptViewSchema } from "./chat.js";
import {
	AccountInfoSchema,
	ApprovalRequestViewSchema,
	CheckpointViewSchema,
	ConnectorChannelSchema,
	ConnectorStartResultSchema,
	CoreSettingsMutationResultSchema,
	CoreSettingsSnapshotSchema,
	CoreSettingsTypeSchema,
	HubStatusSchema,
	LocalActionResultSchema,
	LocalModelsStatusViewSchema,
	LocalPullProgressSchema,
	LocalRuntimeIdSchema,
	McpServerInputSchema,
	McpServerTransportViewSchema,
	McpServerViewSchema,
	PluginCommandResultSchema,
	PluginCommandViewSchema,
	PluginStatusViewSchema,
	ProviderCatalogDefaultsSchema,
	ProviderCatalogItemSchema,
	ProviderModelViewSchema,
	ProviderSettingsViewSchema,
	QuestionRequestViewSchema,
	RecommendedModelsSchema,
	ScheduleExecutionViewSchema,
	ScheduleInputSchema,
	ScheduleStatsSchema,
	ScheduleUpcomingRunSchema,
	ScheduleUpdateInputSchema,
	ScheduleViewSchema,
	SendParamsSchema,
	SessionContextSchema,
	SessionPluginIssueSchema,
	SessionSearchHitSchema,
	SessionSearchParamsSchema,
	SessionSummarySchema,
	SetCompactionParamsSchema,
	StartSessionParamsSchema,
	WorkspaceCommandsParamsSchema,
	WorkspaceCommandViewSchema,
	WorkspaceCreateWorktreeParamsSchema,
	WorkspaceCreateWorktreeResultSchema,
	WorkspaceDirsParamsSchema,
	WorkspaceDirsResultSchema,
	WorkspaceFilesParamsSchema,
	WorkspaceRemoveWorktreeParamsSchema,
	WorkspaceRemoveWorktreeResultSchema,
} from "./domain.js";
import { formatIssues, ProtocolError } from "./errors.js";

/** `request` awaits a `rpc.reply`; `dispatch` is fire-and-forget (long-running turns). */
export type RpcMode = "request" | "dispatch";

export interface AgentRpcSpec {
	params: ZodType;
	result: ZodType;
	mode: RpcMode;
	timeoutMs?: number;
}

/**
 * Allow-listed RPC registry shared by the server, the agent and the browser relay.
 * Every method's params and result are validated against these schemas at both ends.
 */
export const AGENT_RPC = {
	"hub.status": {
		params: z.object({}),
		result: HubStatusSchema,
		mode: "request",
		timeoutMs: 10_000,
	},
	"sessions.list": {
		params: z.object({ limit: z.number().int().min(1).max(200).optional() }),
		result: z.object({ sessions: z.array(SessionSummarySchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.get": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ session: SessionSummarySchema.optional() }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Ranked transcript-content search through the machine's Cline hub index. Best effort: hubs
	 * without a session index answer with an error the web treats as "search unavailable" and
	 * falls back to the local sidebar filter.
	 */
	"sessions.search": {
		params: SessionSearchParamsSchema,
		result: z.object({ hits: z.array(SessionSearchHitSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Context-window meter data for the composer: last-request input tokens, the model's input
	 * budget, session aggregate usage and the compaction sidecar summary.
	 */
	"sessions.context": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: SessionContextSchema,
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Persists compaction settings in session metadata; the runtime is rebuilt with the new
	 * `config.compaction` before the next turn.
	 */
	"sessions.setCompaction": {
		params: SetCompactionParamsSchema,
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.messages": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ messages: z.array(ChatMessageSchema) }),
		mode: "request",
		timeoutMs: 20_000,
	},
	"sessions.create": {
		params: StartSessionParamsSchema,
		result: z.object({
			sessionId: z.string(),
			/** Plugins the session asked for but can't have (failed or disabled). */
			pluginIssues: z.array(SessionPluginIssueSchema).optional(),
		}),
		mode: "request",
		timeoutMs: 60_000,
	},
	"sessions.send": {
		params: SendParamsSchema,
		result: z.object({ accepted: z.literal(true) }),
		mode: "dispatch",
	},
	/** Prompts queued/steered while a turn is running (`cline.pendingPrompts.list`). */
	"sessions.pendingPrompts": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ prompts: z.array(PendingPromptViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Promotes a queued prompt to steer now. Omitting `promptId` steers the queue head via the
	 * hub's atomic `steerFirst`; passing a non-head id marks that prompt with `delivery: "steer"`.
	 */
	"sessions.steerPendingPrompt": {
		params: z.object({
			sessionId: z.string().min(1),
			promptId: z.string().min(1).optional(),
		}),
		result: z.object({ prompts: z.array(PendingPromptViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Edits a queued prompt's text and/or delivery/mode. */
	"sessions.updatePendingPrompt": {
		params: z.object({
			sessionId: z.string().min(1),
			promptId: z.string().min(1),
			prompt: z.string().min(1).max(200_000).optional(),
			mode: z.enum(["act", "plan"]).optional(),
			delivery: z.enum(["queue", "steer"]).optional(),
		}),
		result: z.object({ prompts: z.array(PendingPromptViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Removes one queued prompt before it runs. */
	"sessions.removePendingPrompt": {
		params: z.object({ sessionId: z.string().min(1), promptId: z.string().min(1) }),
		result: z.object({ prompts: z.array(PendingPromptViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Adopts a session that another Cline client drives (e.g. the VS Code extension) into the Hub's
	 * session host without sending a prompt, so subsequent web turns and their streaming events
	 * (including reasoning) flow through the Hub. No-op when the Hub already hosts the session.
	 */
	"sessions.takeOver": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 60_000,
	},
	"sessions.abort": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.stop": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.delete": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ deleted: z.boolean() }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.updateMetadata": {
		params: z.object({ sessionId: z.string().min(1), metadata: z.record(z.string(), z.unknown()) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Compares the workspace against a session checkpoint. The agent truncates the result to at
	 * most 50 files and 200 KiB per side and reports `truncated: true` when it did.
	 */
	"sessions.compareCheckpoint": {
		params: z.object({
			sessionId: z.string().min(1),
			runCount: z.number().int().positive(),
		}),
		result: z.object({
			checkpoint: CheckpointViewSchema,
			cwd: z.string(),
			diffs: z.array(
				z.object({
					filePath: z.string(),
					leftContent: z.string(),
					rightContent: z.string(),
				}),
			),
			truncated: z.boolean(),
		}),
		mode: "request",
		timeoutMs: 60_000,
	},
	/**
	 * Restores the workspace files and/or the task (messages) from a session checkpoint.
	 * A messages restore forks a new session, returned as `sessionId` so the web can navigate.
	 */
	"sessions.restoreCheckpoint": {
		params: z.object({
			sessionId: z.string().min(1),
			runCount: z.number().int().positive(),
			restore: z.object({
				messages: z.boolean().optional(),
				workspace: z.boolean().optional(),
			}),
		}),
		result: z.object({
			sessionId: z.string().optional(),
			restored: z.boolean(),
			messages: z.array(ChatMessageSchema).optional(),
		}),
		mode: "request",
		timeoutMs: 120_000,
	},
	/**
	 * Forks a session into a new one holding its transcript up to `upToMessageId` (inclusive),
	 * or the whole transcript when omitted. Returns the new session id so the web can navigate.
	 */
	"sessions.fork": {
		params: z.object({
			sessionId: z.string().min(1),
			upToMessageId: z.string().min(1).optional(),
		}),
		result: z.object({ sessionId: z.string().min(1) }),
		mode: "request",
		timeoutMs: 120_000,
	},
	/**
	 * Edits a session's title and/or original prompt and merges metadata (`cline.update`).
	 * `null` clears a field; omitted fields are left untouched.
	 */
	"sessions.update": {
		params: z.object({
			sessionId: z.string().min(1),
			title: z.string().max(200).nullable().optional(),
			prompt: z.string().max(200_000).nullable().optional(),
			metadata: z.record(z.string(), z.unknown()).nullable().optional(),
		}),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"providers.catalog": {
		params: z.object({}),
		result: z.object({
			providers: z.array(ProviderCatalogItemSchema),
			lastUsed: z
				.object({ providerId: z.string().optional(), modelId: z.string().optional() })
				.optional(),
			defaults: ProviderCatalogDefaultsSchema.optional(),
		}),
		mode: "request",
		timeoutMs: 30_000,
	},
	"providers.models": {
		params: z.object({ providerId: z.string().min(1) }),
		result: z.object({ models: z.array(ProviderModelViewSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Provider configuration for the edit form: field metadata plus stored values for non-secret
	 * fields. Secret values are never returned (write-only; only `configured` reports presence).
	 */
	"providers.detail": {
		params: z.object({ providerId: z.string().min(1) }),
		result: z.object({ provider: ProviderSettingsViewSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Writes provider settings (API keys, base URL, region, …) on the Cline machine. Secret
	 * values are accepted here only — they are never echoed back. Empty secrets keep stored values.
	 */
	"providers.saveSettings": {
		params: z.object({
			providerId: z.string().min(1),
			settings: z.record(z.string(), z.unknown()),
		}),
		result: z.object({ saved: z.boolean(), enabled: z.boolean() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Adds/enables a provider entry on the Cline machine (`providers.add`). */
	"providers.add": {
		params: z.object({ providerId: z.string().min(1) }),
		result: z.object({ providerId: z.string(), modelsCount: z.number().int().nonnegative() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Replaces one provider's model list (`providers.models.update`). */
	"providers.updateModels": {
		params: z.object({
			providerId: z.string().min(1),
			models: z.array(z.string().min(1)).max(500),
		}),
		result: z.object({ providerId: z.string(), modelsCount: z.number().int().nonnegative() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Cline recommended models feed, used by the "Load recommended" helper. */
	"providers.recommended": {
		params: z.object({}),
		result: z.object({ recommended: RecommendedModelsSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Cline-account status (email/organization only; tokens and secrets are stripped). */
	"account.current": {
		params: z.object({}),
		result: z.object({ account: AccountInfoSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Local model runtimes (Ollama / LM Studio) on the agent machine: installed models, loaded
	 * state, server URL and a hardware summary. Probes the local runtime, hence the longer timeout.
	 */
	"local.status": {
		params: z.object({ runtime: LocalRuntimeIdSchema.optional() }),
		result: z.object({ status: LocalModelsStatusViewSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Starts a local model download and returns immediately with its current progress. Downloads
	 * take minutes, so the web polls `local.pullProgress` (no new event type needed).
	 */
	"local.pull": {
		params: z.object({ runtime: LocalRuntimeIdSchema, model: z.string().min(1).max(500) }),
		result: z.object({ progress: LocalPullProgressSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Current progress of an in-flight (or recently finished) local model download. */
	"local.pullProgress": {
		params: z.object({ runtime: LocalRuntimeIdSchema, model: z.string().min(1).max(500) }),
		result: z.object({ progress: LocalPullProgressSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Cancels an in-flight local model download. */
	"local.cancelPull": {
		params: z.object({ runtime: LocalRuntimeIdSchema, model: z.string().min(1).max(500) }),
		result: LocalActionResultSchema,
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Loads a model into the runtime (unloading the previously used local model first) so the
	 * next turn runs quickly. `contextLength` overrides the runtime's default context window.
	 */
	"local.load": {
		params: z.object({
			runtime: LocalRuntimeIdSchema,
			model: z.string().min(1).max(500),
			contextLength: z.number().int().positive().max(10_000_000).optional(),
		}),
		result: LocalActionResultSchema,
		mode: "request",
		timeoutMs: 120_000,
	},
	/** Unloads a loaded local model from memory. */
	"local.unload": {
		params: z.object({ runtime: LocalRuntimeIdSchema, model: z.string().min(1).max(500) }),
		result: LocalActionResultSchema,
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Deletes an installed local model from disk. */
	"local.delete": {
		params: z.object({ runtime: LocalRuntimeIdSchema, model: z.string().min(1).max(500) }),
		result: LocalActionResultSchema,
		mode: "request",
		timeoutMs: 60_000,
	},
	/**
	 * Saves a runtime's server URL and/or API key in the provider settings Cline reads
	 * (`providers.json`). The API key is write-only; an omitted/blank key keeps the stored value.
	 */
	"local.setServer": {
		params: z.object({
			runtime: LocalRuntimeIdSchema,
			serverUrl: z.string().max(2048).optional(),
			apiKey: z.string().max(4096).optional(),
		}),
		result: LocalActionResultSchema,
		mode: "request",
		timeoutMs: 30_000,
	},
	"approvals.pending": {
		params: z.object({}),
		result: z.object({ approvals: z.array(ApprovalRequestViewSchema) }),
		mode: "request",
		timeoutMs: 10_000,
	},
	/** Pending `ask_question` requests; answered by the agent shell like `approvals.pending`. */
	"questions.pending": {
		params: z.object({}),
		result: z.object({ questions: z.array(QuestionRequestViewSchema) }),
		mode: "request",
		timeoutMs: 10_000,
	},
	/**
	 * Workspace file listing for `@` mention autocomplete. Paths are workspace-relative with POSIX
	 * separators; files whose path contains whitespace are excluded (`@cline/core` parses mentions
	 * as `@\S+`, so they could never resolve).
	 */
	"workspace.files": {
		params: WorkspaceFilesParamsSchema,
		result: z.object({ files: z.array(z.string()) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Runtime slash commands (skills and workflows) configured for a workspace. */
	"workspace.commands": {
		params: WorkspaceCommandsParamsSchema,
		result: z.object({ commands: z.array(WorkspaceCommandViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Customisation snapshot (rules, skills, workflows, plugins, tools, MCP) for a workspace. */
	"settings.list": {
		params: z.object({ workspaceRoot: z.string().max(4096).optional() }),
		result: z.object({ snapshot: CoreSettingsSnapshotSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Enables/disables one customisation item; returns the refreshed snapshot. */
	"settings.toggle": {
		params: z.object({
			workspaceRoot: z.string().max(4096).optional(),
			type: CoreSettingsTypeSchema,
			id: z.string().max(4096).optional(),
			path: z.string().max(4096).optional(),
			name: z.string().max(1024).optional(),
			enabled: z.boolean().optional(),
		}),
		result: CoreSettingsMutationResultSchema,
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Creates a new workspace rule (`.clinerules/<slug>.md`) or skill (`.cline/skills/<slug>/SKILL.md`). */
	"settings.create": {
		params: z.object({
			workspaceRoot: z.string().min(1).max(4096),
			type: z.enum(["rule", "skill"]),
			name: z.string().min(1).max(64),
			description: z.string().max(1024).optional(),
			content: z.string().max(200_000).optional(),
		}),
		result: z.object({ path: z.string() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Lists the plugins loaded by the machine's hub (lifecycle status per plugin). */
	"plugins.list": {
		params: z.object({}),
		result: z.object({ plugins: z.array(PluginStatusViewSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Reloads one plugin (by name or module path) without restarting the hub, or every loaded
	 * plugin when `name` is omitted. Returns the refreshed plugin statuses.
	 */
	"plugins.reload": {
		params: z.object({ name: z.string().min(1).max(1024).optional() }),
		result: z.object({ plugins: z.array(PluginStatusViewSchema) }),
		mode: "request",
		timeoutMs: 60_000,
	},
	/** Slash commands contributed by plugins for a workspace (and optionally a session). */
	"plugins.commands": {
		params: z.object({
			workspaceRoot: z.string().max(4096).optional(),
			sessionId: z.string().min(1).optional(),
		}),
		result: z.object({
			status: z.enum(["ready", "error"]),
			commands: z.array(PluginCommandViewSchema),
			error: z.string().optional(),
		}),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Runs a plugin slash command (`cline.pluginCommands.run`). `reply` is a direct answer,
	 * `submitPrompt` a prompt the command wants submitted as the next user turn; neither means
	 * the command handled the request with no follow-up.
	 */
	"plugins.runCommand": {
		params: z.object({
			workspaceRoot: z.string().max(4096).optional(),
			sessionId: z.string().min(1).optional(),
			prompt: z.string().min(1).max(200_000),
		}),
		result: PluginCommandResultSchema,
		mode: "request",
		timeoutMs: 60_000,
	},
	/** Lists the MCP servers configured on the machine (secret values are never returned). */
	"mcp.list": {
		params: z.object({}),
		result: z.object({
			servers: z.array(McpServerViewSchema),
			settingsPath: z.string().optional(),
		}),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Creates or updates one MCP server (local stdio or remote HTTP/SSE). */
	"mcp.upsert": {
		params: z.object({ server: McpServerInputSchema }),
		result: z.object({ servers: z.array(McpServerViewSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Enables or disables one MCP server; returns the refreshed server list. */
	"mcp.setDisabled": {
		params: z.object({ name: z.string().min(1), disabled: z.boolean() }),
		result: z.object({ servers: z.array(McpServerViewSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Deletes one MCP server; returns the refreshed server list. */
	"mcp.delete": {
		params: z.object({ name: z.string().min(1) }),
		result: z.object({ servers: z.array(McpServerViewSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Connects to one MCP server and lists its tools (`McpServerInspection` JSON). */
	"mcp.inspect": {
		params: z.object({ name: z.string().min(1) }),
		result: z.object({ inspection: z.unknown() }),
		mode: "request",
		timeoutMs: 60_000,
	},
	/** Installs a server from the registry (`cline mcp add` args; up to 60 s). */
	"mcp.install": {
		params: z.object({ args: z.array(z.string().min(1)).min(1).max(64) }),
		result: z.object({
			name: z.string(),
			transport: McpServerTransportViewSchema,
			warnings: z.array(z.string()),
		}),
		mode: "request",
		timeoutMs: 60_000,
	},
	/** Starts an OAuth login for a remote MCP server; the browser URL is returned when known. */
	"mcp.oauthStart": {
		params: z.object({ name: z.string().min(1) }),
		result: z.object({ loginId: z.string().min(1), url: z.string().optional() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Polls an in-flight OAuth login; `done` is true once authorized, failed or cancelled. */
	"mcp.oauthNext": {
		params: z.object({ loginId: z.string().min(1) }),
		result: z.object({ snapshot: z.unknown(), done: z.boolean() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Cancels an in-flight OAuth login. */
	"mcp.oauthCancel": {
		params: z.object({ loginId: z.string().min(1) }),
		result: z.object({ cancelled: z.boolean() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Lists the chat connector channels with their configs (secrets are never returned) and status. */
	"connectors.channels": {
		params: z.object({}),
		result: z.object({ channels: z.array(ConnectorChannelSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Configures one connector channel. Secret fields are write-only; an omitted or empty secret
	 * value leaves the stored secret unchanged.
	 */
	"connectors.configure": {
		params: z.object({
			channel: z.string().min(1).max(128),
			config: z.record(z.string(), z.string()),
		}),
		result: z.object({ channels: z.array(ConnectorChannelSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Removes one connector's saved configuration; returns the refreshed channel list. */
	"connectors.delete": {
		params: z.object({ channel: z.string().min(1).max(128) }),
		result: z.object({ channels: z.array(ConnectorChannelSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Starts one configured connector channel through the Hub supervisor. */
	"connectors.start": {
		params: z.object({ channel: z.string().min(1).max(128) }),
		result: z.object({
			result: ConnectorStartResultSchema,
			channels: z.array(ConnectorChannelSchema),
		}),
		mode: "request",
		timeoutMs: 60_000,
	},
	/** Stops one running connector channel; returns the refreshed channel list. */
	"connectors.stop": {
		params: z.object({ channel: z.string().min(1).max(128) }),
		result: z.object({ channels: z.array(ConnectorChannelSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Lists the Hub schedules visible to this agent's workspace scope. */
	"schedules.list": {
		params: z.object({ limit: z.number().int().min(1).max(200).optional() }),
		result: z.object({ schedules: z.array(ScheduleViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Fetches one schedule by id. */
	"schedules.get": {
		params: z.object({ scheduleId: z.string().min(1) }),
		result: z.object({ schedule: ScheduleViewSchema.optional() }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Creates a schedule stored and executed by the Hub daemon. */
	"schedules.create": {
		params: z.object({ input: ScheduleInputSchema }),
		result: z.object({ schedule: ScheduleViewSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Updates fields on an existing schedule. */
	"schedules.update": {
		params: z.object({ scheduleId: z.string().min(1), input: ScheduleUpdateInputSchema }),
		result: z.object({ schedule: ScheduleViewSchema }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Deletes a schedule from the Hub. */
	"schedules.delete": {
		params: z.object({ scheduleId: z.string().min(1) }),
		result: z.object({ deleted: z.boolean() }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Pauses or resumes a schedule. */
	"schedules.setEnabled": {
		params: z.object({ scheduleId: z.string().min(1), enabled: z.boolean() }),
		result: z.object({ schedule: ScheduleViewSchema }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Triggers a scheduled run immediately (up to 30 s for the hub to report it). */
	"schedules.trigger": {
		params: z.object({ scheduleId: z.string().min(1) }),
		result: z.object({ execution: ScheduleExecutionViewSchema.optional() }),
		mode: "request",
		timeoutMs: 30_000,
	},
	/** Execution history for one schedule (most recent first). */
	"schedules.executions": {
		params: z.object({
			scheduleId: z.string().min(1),
			limit: z.number().int().min(1).max(200).optional(),
		}),
		result: z.object({ executions: z.array(ScheduleExecutionViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Aggregate stats for one schedule. */
	"schedules.stats": {
		params: z.object({ scheduleId: z.string().min(1) }),
		result: z.object({ stats: ScheduleStatsSchema }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Upcoming scheduled runs across the machine's schedules. */
	"schedules.upcoming": {
		params: z.object({ limit: z.number().int().min(1).max(50).optional() }),
		result: z.object({ runs: z.array(ScheduleUpcomingRunSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Executions currently running or pending. */
	"schedules.active": {
		params: z.object({}),
		result: z.object({ executions: z.array(ScheduleExecutionViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Directory listing on the agent machine (workspace folder picker). Directories only. */
	"workspace.dirs": {
		params: WorkspaceDirsParamsSchema,
		result: WorkspaceDirsResultSchema,
		mode: "request",
		timeoutMs: 15_000,
	},
	/**
	 * Creates a detached git worktree from the repository at `workspaceRoot` under
	 * `~/.cline/worktrees/<slug>` (CLI convention) and returns its absolute path.
	 */
	"workspace.createWorktree": {
		params: WorkspaceCreateWorktreeParamsSchema,
		result: WorkspaceCreateWorktreeResultSchema,
		mode: "request",
		timeoutMs: 30_000,
	},
	/**
	 * Removes a worktree under `~/.cline/worktrees/` (`git worktree remove` + prune). Refuses
	 * worktrees with uncommitted changes unless `force: true`; paths outside the worktrees root
	 * are rejected.
	 */
	"workspace.removeWorktree": {
		params: WorkspaceRemoveWorktreeParamsSchema,
		result: WorkspaceRemoveWorktreeResultSchema,
		mode: "request",
		timeoutMs: 30_000,
	},
} as const satisfies Record<string, AgentRpcSpec>;

export type AgentRpcMethod = keyof typeof AGENT_RPC;

/** Inferred params type for a registry method. */
export type AgentRpcParams<M extends AgentRpcMethod> = z.infer<(typeof AGENT_RPC)[M]["params"]>;
/** Inferred result type for a registry method. */
export type AgentRpcResult<M extends AgentRpcMethod> = z.infer<(typeof AGENT_RPC)[M]["result"]>;

export const BROWSER_ALLOWED_METHODS: readonly AgentRpcMethod[] = Object.keys(
	AGENT_RPC,
) as AgentRpcMethod[];

function specFor(method: string): AgentRpcSpec {
	const spec = (AGENT_RPC as unknown as Record<string, AgentRpcSpec | undefined>)[method];
	if (!spec) {
		throw new ProtocolError("unknown_method", `Unknown RPC method: ${method}`);
	}
	return spec;
}

/**
 * Validates params for a registry method.
 * Throws `ProtocolError("unknown_method")` for unregistered methods and
 * `ProtocolError("invalid_params")` when the payload fails the method's schema.
 */
export function validateRpcParams(method: AgentRpcMethod, params: unknown): unknown {
	const parsed = specFor(method).params.safeParse(params);
	if (!parsed.success) {
		throw new ProtocolError(
			"invalid_params",
			`Invalid params for ${method}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}

/**
 * Validates a result returned for a registry method.
 * Throws `ProtocolError("unknown_method")` for unregistered methods and
 * `ProtocolError("rpc_failed")` when the payload fails the method's result schema.
 */
export function validateRpcResult(method: AgentRpcMethod, result: unknown): unknown {
	const parsed = specFor(method).result.safeParse(result);
	if (!parsed.success) {
		throw new ProtocolError(
			"rpc_failed",
			`Invalid result for ${method}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}
