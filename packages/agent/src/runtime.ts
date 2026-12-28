import type { ToolApprovalRequest, ToolApprovalResult } from "@cline/core";
import type {
	AccountInfo,
	AgentRpcParams,
	AgentRpcResult,
	ChatEvent,
	ChatMessage,
	CompactionSettings,
	ConnectorChannel,
	ConnectorStartResult,
	CoreSettingsMutationResult,
	CoreSettingsSnapshot,
	LocalActionResult,
	LocalModelsStatusView,
	LocalPullProgress,
	LocalRuntimeId,
	McpServerInput,
	McpServerTransportView,
	McpServerView,
	PendingPromptView,
	PluginCommandResult,
	PluginCommandView,
	PluginStatusView,
	ProviderCatalogDefaults,
	ProviderCatalogItem,
	ProviderModelView,
	ProviderSettingsView,
	RecommendedModels,
	ScheduleExecutionView,
	ScheduleInput,
	ScheduleStats,
	ScheduleUpcomingRun,
	ScheduleUpdateInput,
	ScheduleView,
	SendParams,
	SessionPluginIssue,
	SessionSearchHit,
	SessionSearchParams,
	SessionSummary,
	StartSessionParams,
	WorkspaceCommandsParams,
	WorkspaceCommandView,
	WorkspaceFilesParams,
} from "@cline-remote/protocol";

/** A normalized chat event tagged with the session it belongs to (the `subscribe` payload). */
export interface NormalizedSessionEvent {
	sessionId: string;
	event: ChatEvent;
}

export interface AgentRuntimeInfo {
	hubUrl?: string;
	coreVersion?: string;
	clineVersion?: string;
	healthy: boolean;
	workspaces: string[];
}

/** An `ask_question` tool invocation from the model that needs a remote browser answer. */
export interface AskQuestionRequest {
	sessionId: string;
	question: string;
	options: string[];
}

/**
 * The narrow seam between the agent shell (WS client, approval/question brokers, CLI) and the
 * Cline hub runtime. Every RPC in `AGENT_RPC` maps 1:1 to a method here except `hub.status`,
 * `approvals.pending` and `questions.pending`, which the agent shell answers itself.
 */
export interface AgentRuntime {
	readonly info: AgentRuntimeInfo;
	connect(): Promise<void>;
	subscribe(listener: (event: NormalizedSessionEvent) => void): () => void;
	dispose(): Promise<void>;
	/**
	 * Optional live probe of the backing hub. When present the agent shell polls it and emits
	 * `status` frames to the relay so the web UI can show a hub-unhealthy banner (and clear it
	 * again when the hub recovers).
	 */
	healthCheck?(): Promise<boolean>;
	/** RPC backing methods (see {@link AgentRuntime} docs above). */
	listSessions(limit?: number): Promise<SessionSummary[]>;
	getSession(sessionId: string): Promise<SessionSummary | undefined>;
	/** Ranked transcript-content search through the machine's hub index (best effort). */
	searchSessions(params: SessionSearchParams): Promise<SessionSearchHit[]>;
	readMessages(sessionId: string): Promise<ChatMessage[]>;
	/** Context-window meter data (usage, model budget, compaction state) for a session. */
	sessionContext(sessionId: string): Promise<AgentRpcResult<"sessions.context">>;
	/** Persists compaction settings; applied to the runtime before the next turn. */
	setCompaction(sessionId: string, settings: CompactionSettings): Promise<void>;
	startSession(
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
	): Promise<{ sessionId: string; pluginIssues?: SessionPluginIssue[] }>;
	sendMessage(params: SendParams): Promise<void>;
	/** Pending prompts queued/steered while a turn is running (`cline.pendingPrompts.list`). */
	listPendingPrompts(sessionId: string): Promise<PendingPromptView[]>;
	/** Promotes a queued prompt to steer now; omitting `promptId` steers the queue head. */
	steerPendingPrompt(sessionId: string, promptId?: string): Promise<PendingPromptView[]>;
	/** Edits a queued prompt's text and/or mode/delivery; returns the updated queue. */
	updatePendingPrompt(
		sessionId: string,
		promptId: string,
		updates: { prompt?: string; mode?: "act" | "plan"; delivery?: "queue" | "steer" },
	): Promise<PendingPromptView[]>;
	/** Removes a queued prompt before it runs; returns the updated queue. */
	removePendingPrompt(sessionId: string, promptId: string): Promise<PendingPromptView[]>;
	/**
	 * Adopts a session driven by another Cline client into the Hub without sending a prompt, so
	 * later web turns stream through the Hub. No-op when the Hub already hosts the session.
	 */
	takeOverSession(sessionId: string): Promise<void>;
	abort(sessionId: string): Promise<void>;
	stopSession(sessionId: string): Promise<void>;
	deleteSession(sessionId: string): Promise<boolean>;
	/** Forks a session into a new one holding the transcript up to `upToMessageId` (inclusive). */
	forkSession(sessionId: string, upToMessageId?: string): Promise<{ sessionId: string }>;
	/** Edits a session's title and/or original prompt and merges metadata (`cline.update`). */
	updateSession(
		sessionId: string,
		fields: {
			title?: string | null;
			prompt?: string | null;
			metadata?: Record<string, unknown> | null;
		},
	): Promise<void>;
	updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void>;
	providerCatalog(): Promise<{
		providers: ProviderCatalogItem[];
		lastUsed?: { providerId?: string; modelId?: string };
		defaults?: ProviderCatalogDefaults;
	}>;
	providerModels(providerId: string): Promise<ProviderModelView[]>;
	/** Provider configuration metadata + non-secret values (secrets are write-only). */
	providerDetail(providerId: string): Promise<ProviderSettingsView>;
	/** Saves provider settings (API key, base URL, …); blank secrets keep stored values. */
	saveProviderSettings(
		providerId: string,
		settings: Record<string, unknown>,
	): Promise<{ saved: boolean; enabled: boolean }>;
	/** Adds/enables a provider entry on the machine. */
	addProvider(providerId: string): Promise<{ providerId: string; modelsCount: number }>;
	/** Replaces one provider's model list. */
	updateProviderModels(
		providerId: string,
		models: string[],
	): Promise<{ providerId: string; modelsCount: number }>;
	/** Cline recommended models feed (`providers.recommended`). */
	recommendedProviderModels(): Promise<RecommendedModels>;
	/** Cline account status (email/organization only; tokens stripped). */
	accountCurrent(): Promise<AccountInfo>;
	/** Local model runtimes (Ollama / LM Studio) with installed models and hardware summary. */
	localModelsStatus(runtime?: LocalRuntimeId): Promise<LocalModelsStatusView>;
	/** Starts (or joins) a local model download; returns the current progress immediately. */
	startLocalModelPull(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress>;
	/** Current progress of an in-flight/recent local model download. */
	localModelPullProgress(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress>;
	/** Cancels an in-flight local model download. */
	cancelLocalModelPull(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult>;
	/** Loads a local model into memory (optionally at a custom context length). */
	loadLocalModel(
		runtime: LocalRuntimeId,
		model: string,
		contextLength?: number,
	): Promise<LocalActionResult>;
	/** Unloads a loaded local model from memory. */
	unloadLocalModel(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult>;
	/** Deletes an installed local model from disk. */
	deleteLocalModel(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult>;
	/** Saves a runtime's server URL and/or write-only API key. */
	setLocalModelServer(
		runtime: LocalRuntimeId,
		serverUrl?: string,
		apiKey?: string,
	): Promise<LocalActionResult>;
	/** Workspace file listing for `@` mention autocomplete (relative POSIX paths, ranked). */
	listWorkspaceFiles(params: WorkspaceFilesParams): Promise<string[]>;
	/** Runtime slash commands (skills/workflows) configured for a workspace. */
	listWorkspaceCommands(params: WorkspaceCommandsParams): Promise<WorkspaceCommandView[]>;
	/** Creates a detached git worktree under the worktrees root (`workspace.createWorktree`). */
	createWorktree(
		params: AgentRpcParams<"workspace.createWorktree">,
	): Promise<AgentRpcResult<"workspace.createWorktree">>;
	/** Removes a worktree under the worktrees root (`workspace.removeWorktree`). */
	removeWorktree(
		params: AgentRpcParams<"workspace.removeWorktree">,
	): Promise<AgentRpcResult<"workspace.removeWorktree">>;
	/** Customisation snapshot (rules, skills, workflows, plugins, tools, MCP) for a workspace. */
	listSettings(workspaceRoot?: string): Promise<CoreSettingsSnapshot>;
	/** Enables/disables one customisation item; returns the refreshed snapshot. */
	toggleSetting(input: AgentRpcParams<"settings.toggle">): Promise<CoreSettingsMutationResult>;
	/** Creates a workspace rule file or skill folder; refuses to overwrite. */
	createSetting(input: AgentRpcParams<"settings.create">): Promise<{ path: string }>;
	/** Plugins loaded by the machine's hub (`plugins.list`). */
	listPlugins(): Promise<PluginStatusView[]>;
	/** Reloads one plugin (or all loaded plugins when `name` is omitted). */
	reloadPlugins(name?: string): Promise<PluginStatusView[]>;
	/** Plugin slash commands available for a workspace (and optionally one session). */
	pluginCommands(
		workspaceRoot: string | undefined,
		sessionId?: string,
	): Promise<{ status: "ready" | "error"; commands: PluginCommandView[]; error?: string }>;
	/** Runs a plugin slash command (`cline.pluginCommands.run`). */
	runPluginCommand(input: AgentRpcParams<"plugins.runCommand">): Promise<PluginCommandResult>;
	/** MCP servers configured on the machine (secret values are never returned). */
	listMcpServers(): Promise<{ servers: McpServerView[]; settingsPath?: string }>;
	/** Creates or updates one MCP server; returns the refreshed server list. */
	upsertMcpServer(input: McpServerInput): Promise<McpServerView[]>;
	/** Enables/disables one MCP server; returns the refreshed server list. */
	setMcpServerDisabled(name: string, disabled: boolean): Promise<McpServerView[]>;
	/** Deletes one MCP server; returns the refreshed server list. */
	deleteMcpServer(name: string): Promise<McpServerView[]>;
	/** Connects to one MCP server and lists its tools (`McpServerInspection`). */
	inspectMcpServer(name: string): Promise<unknown>;
	/** Installs a server from the registry (`cline mcp add` args). */
	installMcpServer(
		args: string[],
	): Promise<{ name: string; transport: McpServerTransportView; warnings: string[] }>;
	/** Starts an OAuth login for a remote MCP server; returns the login id and browser URL. */
	startMcpOAuth(name: string): Promise<{ loginId: string; url?: string }>;
	/** Polls an in-flight OAuth login; `done` once authorized, failed or cancelled. */
	nextMcpOAuth(loginId: string): Promise<{ snapshot: unknown; done: boolean }>;
	/** Cancels an in-flight OAuth login. */
	cancelMcpOAuth(loginId: string): Promise<{ cancelled: boolean }>;
	/** Chat connector channels and their (secret-redacted) config/status. */
	listConnectorChannels(): Promise<ConnectorChannel[]>;
	/** Saves a channel's config (secrets write-only; empty secret keeps the stored value). */
	configureConnector(channel: string, config: Record<string, string>): Promise<ConnectorChannel[]>;
	/** Deletes a channel's saved config; returns the refreshed channel list. */
	deleteConnectorConfig(channel: string): Promise<ConnectorChannel[]>;
	/** Starts a configured connector through the Hub supervisor. */
	startConnector(
		channel: string,
	): Promise<{ result: ConnectorStartResult; channels: ConnectorChannel[] }>;
	/** Stops a running connector; returns the refreshed channel list. */
	stopConnector(channel: string): Promise<ConnectorChannel[]>;
	/** Schedules stored by the Hub daemon (scoped to this machine's workspaces). */
	listSchedules(limit?: number): Promise<ScheduleView[]>;
	getSchedule(scheduleId: string): Promise<ScheduleView | undefined>;
	createSchedule(input: ScheduleInput): Promise<ScheduleView>;
	updateSchedule(scheduleId: string, input: ScheduleUpdateInput): Promise<ScheduleView>;
	deleteSchedule(scheduleId: string): Promise<boolean>;
	setScheduleEnabled(scheduleId: string, enabled: boolean): Promise<ScheduleView>;
	triggerSchedule(scheduleId: string): Promise<ScheduleExecutionView | undefined>;
	listScheduleExecutions(scheduleId: string, limit?: number): Promise<ScheduleExecutionView[]>;
	getScheduleStats(scheduleId: string): Promise<ScheduleStats>;
	listUpcomingScheduleRuns(limit?: number): Promise<ScheduleUpcomingRun[]>;
	listActiveScheduledExecutions(): Promise<ScheduleExecutionView[]>;
	/** Compares the workspace against a session checkpoint (agent-truncated result). */
	compareCheckpoint(
		sessionId: string,
		runCount: number,
	): Promise<AgentRpcResult<"sessions.compareCheckpoint">>;
	/** Restores workspace files and/or task messages from a session checkpoint. */
	restoreCheckpoint(
		sessionId: string,
		runCount: number,
		restore: { messages?: boolean; workspace?: boolean },
	): Promise<AgentRpcResult<"sessions.restoreCheckpoint">>;
	setApprovalHandler(handler: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>): void;
	setQuestionHandler(handler: (request: AskQuestionRequest) => Promise<string>): void;
}
