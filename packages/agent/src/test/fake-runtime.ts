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
	SessionContext,
	SessionPluginIssue,
	SessionSearchHit,
	SessionSearchParams,
	SessionSummary,
	StartSessionParams,
	WorkspaceCommandsParams,
	WorkspaceCommandView,
	WorkspaceFilesParams,
} from "@cline-remote/protocol";
import type {
	AgentRuntime,
	AgentRuntimeInfo,
	AskQuestionRequest,
	NormalizedSessionEvent,
} from "../runtime.js";

export type FakeRuntimeCall = { method: string; args: unknown[] };

export interface FakeRuntimeOptions {
	info?: Partial<AgentRuntimeInfo>;
	sessions?: SessionSummary[];
	messages?: Record<string, ChatMessage[]>;
	providers?: ProviderCatalogItem[];
	models?: Record<string, ProviderModelView[]>;
	lastUsed?: { providerId?: string; modelId?: string };
	defaults?: ProviderCatalogDefaults;
	/** Canned workspace file list served by `listWorkspaceFiles` (`workspace.files`). */
	workspaceFiles?: string[];
	/** Canned runtime slash commands served by `listWorkspaceCommands` (`workspace.commands`). */
	workspaceCommands?: WorkspaceCommandView[];
	/** Canned customisation snapshot served by `listSettings` (`settings.list`). */
	settingsSnapshot?: CoreSettingsSnapshot;
	/** Canned toggle result served by `toggleSetting` (`settings.toggle`). */
	settingsMutation?: CoreSettingsMutationResult;
	/** Canned MCP servers served by `listMcpServers` (`mcp.list`). */
	mcpServers?: McpServerView[];
	/** Canned transcript-content hits served by `searchSessions` (`sessions.search`). */
	sessionSearchHits?: SessionSearchHit[];
	/** Canned context-meter payloads served by `sessionContext` (`sessions.context`). */
	sessionContexts?: Record<string, SessionContext>;
	/** Canned plugins served by `listPlugins` / `reloadPlugins` (`plugins.list` / `plugins.reload`). */
	plugins?: PluginStatusView[];
	/** Canned plugin slash commands served by `pluginCommands` (`plugins.commands`). */
	pluginCommands?: { status: "ready" | "error"; commands: PluginCommandView[]; error?: string };
	/** Canned result served by `runPluginCommand` (`plugins.runCommand`). */
	pluginCommandResult?: PluginCommandResult;
	/** Plugin issues returned by `startSession` (passed through to `sessions.create`). */
	pluginIssues?: SessionPluginIssue[];
	/** Canned connector channels served by `listConnectorChannels` (`connectors.channels`). */
	connectors?: ConnectorChannel[];
	/** Canned provider detail views served by `providerDetail` (`providers.detail`). */
	providerDetails?: Record<string, ProviderSettingsView>;
	/** Canned recommended-models feed served by `recommendedProviderModels`. */
	recommendedModels?: RecommendedModels;
	/** Canned account status served by `accountCurrent` (`account.current`). */
	account?: AccountInfo;
	/** Canned local-models status served by `localModelsStatus` (`local.status`). */
	localStatus?: LocalModelsStatusView;
	/** Canned local pull progress keyed by `runtime:model` (`local.pullProgress`). */
	localPulls?: Record<string, LocalPullProgress>;
}

/**
 * In-memory `AgentRuntime` for unit tests, the step-07 run-agent test and `scripts/smoke.ts`.
 * Every method records its call in {@link FakeRuntime.calls}; `emit()` pushes normalized events
 * to subscribers; optional `onStartSession` / `onSendMessage` hooks script turn behavior.
 */
export class FakeRuntime implements AgentRuntime {
	info: AgentRuntimeInfo;
	sessions: SessionSummary[];
	messages: Record<string, ChatMessage[]>;
	providers: ProviderCatalogItem[];
	models: Record<string, ProviderModelView[]>;
	lastUsed?: { providerId?: string; modelId?: string };
	defaults?: ProviderCatalogDefaults;
	workspaceFiles: string[];
	workspaceCommands: WorkspaceCommandView[];
	settingsSnapshot: CoreSettingsSnapshot;
	settingsMutation: CoreSettingsMutationResult;
	mcpServers: McpServerView[];
	sessionSearchHits: SessionSearchHit[];
	sessionContexts: Record<string, SessionContext>;
	plugins: PluginStatusView[];
	pluginCommandsCatalog: {
		status: "ready" | "error";
		commands: PluginCommandView[];
		error?: string;
	};
	pluginCommandResult: PluginCommandResult;
	pluginIssues: SessionPluginIssue[];
	connectors: ConnectorChannel[];
	providerDetails: Record<string, ProviderSettingsView>;
	recommendedModels: RecommendedModels;
	account: AccountInfo;
	localStatus: LocalModelsStatusView;
	localPulls: Record<string, LocalPullProgress>;
	readonly calls: FakeRuntimeCall[] = [];
	readonly metadata: Record<string, Record<string, unknown>> = {};
	/** Queued prompts per session (`pendingPrompts` wrappers mutate and return these). */
	readonly pendingPromptsBySession: Record<string, PendingPromptView[]> = {};
	notifications: string[] = [];
	connected = false;
	disposed = false;
	connectedCount = 0;
	onStartSession?: (
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
		sessionId: string,
	) => void | Promise<void>;
	onSendMessage?: (params: SendParams, runtime: FakeRuntime) => void | Promise<void>;
	/** Optional live hub-health probe (see `AgentRuntime.healthCheck`). */
	healthCheck?: () => Promise<boolean>;

	private readonly listeners = new Set<(event: NormalizedSessionEvent) => void>();
	private approvalHandler?: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>;
	private questionHandler?: (request: AskQuestionRequest) => Promise<string>;
	private sessionCounter = 0;

	constructor(options: FakeRuntimeOptions = {}) {
		this.info = { healthy: true, workspaces: ["/workspace"], ...options.info };
		this.sessions = [...(options.sessions ?? [])];
		this.messages = { ...(options.messages ?? {}) };
		this.providers = [...(options.providers ?? [])];
		this.models = { ...(options.models ?? {}) };
		this.lastUsed = options.lastUsed;
		this.defaults = options.defaults;
		this.workspaceFiles = [...(options.workspaceFiles ?? [])];
		this.workspaceCommands = [...(options.workspaceCommands ?? [])];
		this.settingsSnapshot = options.settingsSnapshot ?? {
			workflows: [],
			rules: [],
			plugins: [],
			skills: [],
			tools: [],
			mcp: [],
		};
		this.settingsMutation = options.settingsMutation ?? {
			snapshot: this.settingsSnapshot,
			changedTypes: [],
		};
		this.mcpServers = [...(options.mcpServers ?? [])];
		this.sessionSearchHits = [...(options.sessionSearchHits ?? [])];
		this.sessionContexts = { ...(options.sessionContexts ?? {}) };
		this.plugins = [...(options.plugins ?? [])];
		this.pluginCommandsCatalog = options.pluginCommands ?? { status: "ready", commands: [] };
		this.pluginCommandResult = { ...(options.pluginCommandResult ?? {}) };
		this.pluginIssues = [...(options.pluginIssues ?? [])];
		this.connectors = [...(options.connectors ?? [])];
		this.providerDetails = { ...(options.providerDetails ?? {}) };
		this.recommendedModels = { ...(options.recommendedModels ?? {}) };
		this.account = { ...(options.account ?? { authenticated: false }) };
		this.localStatus = options.localStatus ?? { runtimes: [] };
		this.localPulls = { ...(options.localPulls ?? {}) };
	}

	private record(method: string, ...args: unknown[]): void {
		this.calls.push({ method, args });
	}

	private findSession(sessionId: string): SessionSummary | undefined {
		return this.sessions.find((session) => session.sessionId === sessionId);
	}

	async connect(): Promise<void> {
		this.record("connect");
		this.connected = true;
		this.connectedCount += 1;
	}

	subscribe(listener: (event: NormalizedSessionEvent) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** Pushes a normalized chat event to every subscriber (test/smoke helper). */
	emit(sessionId: string, event: ChatEvent): void {
		for (const listener of this.listeners) listener({ sessionId, event });
	}

	async dispose(): Promise<void> {
		this.record("dispose");
		this.connected = false;
		this.disposed = true;
		this.listeners.clear();
	}

	async listSessions(limit?: number): Promise<SessionSummary[]> {
		this.record("listSessions", limit);
		return this.sessions.slice(0, limit ?? this.sessions.length);
	}

	async getSession(sessionId: string): Promise<SessionSummary | undefined> {
		this.record("getSession", sessionId);
		return this.findSession(sessionId);
	}

	async readMessages(sessionId: string): Promise<ChatMessage[]> {
		this.record("readMessages", sessionId);
		return this.messages[sessionId] ?? [];
	}

	async sessionContext(sessionId: string): Promise<AgentRpcResult<"sessions.context">> {
		this.record("sessionContext", sessionId);
		return { ...(this.sessionContexts[sessionId] ?? {}) };
	}

	async setCompaction(sessionId: string, settings: CompactionSettings): Promise<void> {
		this.record("setCompaction", sessionId, settings);
		const meta = this.metadata[sessionId] ?? {};
		const current =
			typeof meta.compaction === "object" && meta.compaction !== null
				? (meta.compaction as Record<string, unknown>)
				: {};
		const next = { ...current, ...settings };
		this.metadata[sessionId] = { ...meta, compaction: next };
		const session = this.findSession(sessionId);
		if (session) session.compaction = { ...next } as CompactionSettings;
	}

	async searchSessions(params: SessionSearchParams): Promise<SessionSearchHit[]> {
		this.record("searchSessions", params);
		const query = params.query.trim().toLowerCase();
		const limit = params.limit ?? 50;
		return this.sessionSearchHits
			.filter(
				(hit) =>
					(params.workspaceRoot === undefined ||
						params.workspaceRoot.length === 0 ||
						hit.workspaceRoot === params.workspaceRoot) &&
					(query.length === 0 || hit.snippet.toLowerCase().includes(query)),
			)
			.slice(0, limit);
	}

	async startSession(
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
	): Promise<{ sessionId: string; pluginIssues?: SessionPluginIssue[] }> {
		this.record("startSession", params);
		this.sessionCounter += 1;
		const sessionId = `fake-session-${this.sessionCounter}`;
		const timestamp = Date.now();
		this.sessions.unshift({
			sessionId,
			title: params.prompt.slice(0, 80),
			status: "running",
			providerId: params.providerId,
			modelId: params.modelId,
			workspaceRoot: params.workspaceRoot ?? this.info.workspaces[0],
			...(params.worktree === true && params.workspaceRoot !== undefined
				? { worktreeOf: params.workspaceRoot }
				: {}),
			createdAt: timestamp,
			updatedAt: timestamp,
		});
		if (this.onStartSession) await this.onStartSession(params, ctx, sessionId);
		ctx.notify(`Started session ${sessionId}`);
		return {
			sessionId,
			...(this.pluginIssues.length > 0 ? { pluginIssues: [...this.pluginIssues] } : {}),
		};
	}

	async sendMessage(params: SendParams): Promise<void> {
		this.record("sendMessage", params);
		if (params.delivery !== undefined) {
			// Queued/steered prompts wait in the pending list until the session drains them.
			const pending = this.pendingPromptsBySession[params.sessionId] ?? [];
			const view: PendingPromptView = {
				promptId: `fake-pending-${pending.length + 1}-${Date.now().toString(36)}`,
				prompt: params.prompt,
				mode: params.mode,
				delivery: params.delivery,
				createdAt: Date.now(),
			};
			const next = [...pending, view];
			this.pendingPromptsBySession[params.sessionId] = next;
			this.emit(params.sessionId, { type: "pending.prompts", prompts: next });
			return;
		}
		if (this.onSendMessage) await this.onSendMessage(params, this);
	}

	async listPendingPrompts(sessionId: string): Promise<PendingPromptView[]> {
		this.record("listPendingPrompts", sessionId);
		return [...(this.pendingPromptsBySession[sessionId] ?? [])];
	}

	async steerPendingPrompt(sessionId: string, promptId?: string): Promise<PendingPromptView[]> {
		this.record("steerPendingPrompt", sessionId, promptId);
		const prompts = [...(this.pendingPromptsBySession[sessionId] ?? [])];
		const index =
			promptId === undefined ? 0 : prompts.findIndex((item) => item.promptId === promptId);
		const chosen = index >= 0 ? prompts[index] : undefined;
		if (chosen !== undefined) {
			const steered: PendingPromptView = { ...chosen, delivery: "steer" };
			const rest = prompts.filter((_, itemIndex) => itemIndex !== index);
			const next = [steered, ...rest];
			this.pendingPromptsBySession[sessionId] = next;
			this.emit(sessionId, { type: "pending.prompts", prompts: next });
			return [...next];
		}
		return prompts;
	}

	async updatePendingPrompt(
		sessionId: string,
		promptId: string,
		updates: { prompt?: string; mode?: "act" | "plan"; delivery?: "queue" | "steer" },
	): Promise<PendingPromptView[]> {
		this.record("updatePendingPrompt", sessionId, promptId, updates);
		const next = (this.pendingPromptsBySession[sessionId] ?? []).map((item) =>
			item.promptId === promptId ? { ...item, ...updates } : item,
		);
		this.pendingPromptsBySession[sessionId] = next;
		this.emit(sessionId, { type: "pending.prompts", prompts: next });
		return [...next];
	}

	async removePendingPrompt(sessionId: string, promptId: string): Promise<PendingPromptView[]> {
		this.record("removePendingPrompt", sessionId, promptId);
		const next = (this.pendingPromptsBySession[sessionId] ?? []).filter(
			(item) => item.promptId !== promptId,
		);
		this.pendingPromptsBySession[sessionId] = next;
		this.emit(sessionId, { type: "pending.prompts", prompts: next });
		return [...next];
	}

	async takeOverSession(sessionId: string): Promise<void> {
		this.record("takeOverSession", sessionId);
	}

	async abort(sessionId: string): Promise<void> {
		this.record("abort", sessionId);
		const session = this.findSession(sessionId);
		if (session) {
			session.status = "idle";
			session.updatedAt = Date.now();
		}
	}

	async stopSession(sessionId: string): Promise<void> {
		this.record("stopSession", sessionId);
		const session = this.findSession(sessionId);
		if (session) {
			session.status = "cancelled";
			session.updatedAt = Date.now();
		}
	}

	async deleteSession(sessionId: string): Promise<boolean> {
		this.record("deleteSession", sessionId);
		const index = this.sessions.findIndex((session) => session.sessionId === sessionId);
		if (index === -1) return false;
		this.sessions.splice(index, 1);
		delete this.messages[sessionId];
		delete this.metadata[sessionId];
		return true;
	}

	async forkSession(sessionId: string, upToMessageId?: string): Promise<{ sessionId: string }> {
		this.record("forkSession", sessionId, upToMessageId);
		this.sessionCounter += 1;
		const forkedId = `fake-fork-${this.sessionCounter}`;
		const source = this.findSession(sessionId);
		const messages = this.messages[sessionId] ?? [];
		let sliced = messages;
		if (upToMessageId !== undefined) {
			const index = messages.findIndex((message) => message.id === upToMessageId);
			sliced = index >= 0 ? messages.slice(0, index + 1) : messages;
		}
		this.messages[forkedId] = sliced.map((message) => ({ ...message }));
		const timestamp = Date.now();
		this.sessions.unshift({
			sessionId: forkedId,
			title: source?.title ? `${source.title} (fork)` : forkedId,
			status: "idle",
			...(source?.providerId !== undefined ? { providerId: source.providerId } : {}),
			...(source?.modelId !== undefined ? { modelId: source.modelId } : {}),
			...(source?.workspaceRoot !== undefined ? { workspaceRoot: source.workspaceRoot } : {}),
			createdAt: timestamp,
			updatedAt: timestamp,
		});
		return { sessionId: forkedId };
	}

	async updateSession(
		sessionId: string,
		fields: {
			title?: string | null;
			prompt?: string | null;
			metadata?: Record<string, unknown> | null;
		},
	): Promise<void> {
		this.record("updateSession", sessionId, fields);
		const session = this.findSession(sessionId);
		if (fields.metadata !== undefined) {
			if (fields.metadata === null) {
				delete this.metadata[sessionId];
			} else {
				this.metadata[sessionId] = { ...(this.metadata[sessionId] ?? {}), ...fields.metadata };
			}
		}
		if (session !== undefined) {
			if (fields.title !== undefined) {
				if (fields.title === null || fields.title.trim().length === 0) delete session.title;
				else session.title = fields.title;
			}
			if (fields.prompt !== undefined) {
				if (fields.prompt === null) delete session.prompt;
				else session.prompt = fields.prompt;
			}
			session.updatedAt = Date.now();
		}
	}

	async updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void> {
		await this.updateSession(sessionId, { metadata });
	}

	async providerCatalog(): Promise<{
		providers: ProviderCatalogItem[];
		lastUsed?: { providerId?: string; modelId?: string };
		defaults?: ProviderCatalogDefaults;
	}> {
		this.record("providerCatalog");
		return {
			providers: this.providers,
			...(this.lastUsed !== undefined ? { lastUsed: this.lastUsed } : {}),
			...(this.defaults !== undefined ? { defaults: this.defaults } : {}),
		};
	}

	async providerModels(providerId: string): Promise<ProviderModelView[]> {
		this.record("providerModels", providerId);
		return this.models[providerId] ?? [];
	}

	async providerDetail(providerId: string): Promise<ProviderSettingsView> {
		this.record("providerDetail", providerId);
		return (
			this.providerDetails[providerId] ?? {
				providerId,
				configured: false,
				fields: [{ key: "apiKey", label: "API key", secret: true, required: true }],
			}
		);
	}

	async saveProviderSettings(
		providerId: string,
		settings: Record<string, unknown>,
	): Promise<{ saved: boolean; enabled: boolean }> {
		this.record("saveProviderSettings", providerId, settings);
		const existing = this.providerDetails[providerId];
		if (existing !== undefined)
			this.providerDetails[providerId] = { ...existing, configured: true };
		return { saved: true, enabled: true };
	}

	async addProvider(providerId: string): Promise<{ providerId: string; modelsCount: number }> {
		this.record("addProvider", providerId);
		const item = this.providers.find((provider) => provider.id === providerId);
		if (item !== undefined) item.configured = true;
		return { providerId, modelsCount: 0 };
	}

	async updateProviderModels(
		providerId: string,
		models: string[],
	): Promise<{ providerId: string; modelsCount: number }> {
		this.record("updateProviderModels", providerId, models);
		return { providerId, modelsCount: models.length };
	}

	async recommendedProviderModels(): Promise<RecommendedModels> {
		this.record("recommendedProviderModels");
		return { ...this.recommendedModels };
	}

	async accountCurrent(): Promise<AccountInfo> {
		this.record("accountCurrent");
		return { ...this.account };
	}

	async listWorkspaceFiles(params: WorkspaceFilesParams): Promise<string[]> {
		this.record("listWorkspaceFiles", params);
		const query = (params.query ?? "").trim().toLowerCase();
		const limit = params.limit ?? 50;
		return this.workspaceFiles
			.filter((file) => query.length === 0 || file.toLowerCase().includes(query))
			.slice(0, limit);
	}

	async listWorkspaceCommands(params: WorkspaceCommandsParams): Promise<WorkspaceCommandView[]> {
		this.record("listWorkspaceCommands", params);
		return this.workspaceCommands;
	}

	async createWorktree(
		params: AgentRpcParams<"workspace.createWorktree">,
	): Promise<AgentRpcResult<"workspace.createWorktree">> {
		this.record("createWorktree", params);
		const slug =
			(params.name ?? "worktree")
				.trim()
				.replace(/[^A-Za-z0-9._-]+/g, "-")
				.replace(/^[-.]+|[-.]+$/g, "") || "worktree";
		return { path: `/home/fake/.cline/worktrees/${slug}`, baseCommit: "abc1234" };
	}

	async removeWorktree(
		params: AgentRpcParams<"workspace.removeWorktree">,
	): Promise<AgentRpcResult<"workspace.removeWorktree">> {
		this.record("removeWorktree", params);
		return { ok: true };
	}

	async listSettings(workspaceRoot?: string): Promise<CoreSettingsSnapshot> {
		this.record("listSettings", workspaceRoot);
		return this.settingsSnapshot;
	}

	async toggleSetting(
		input: AgentRpcParams<"settings.toggle">,
	): Promise<CoreSettingsMutationResult> {
		this.record("toggleSetting", input);
		return this.settingsMutation;
	}

	async createSetting(input: AgentRpcParams<"settings.create">): Promise<{ path: string }> {
		this.record("createSetting", input);
		const slug = input.name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-");
		return {
			path:
				input.type === "rule"
					? `${input.workspaceRoot}/.clinerules/${slug}.md`
					: `${input.workspaceRoot}/.cline/skills/${slug}/SKILL.md`,
		};
	}

	async listPlugins(): Promise<PluginStatusView[]> {
		this.record("listPlugins");
		return [...this.plugins];
	}

	async reloadPlugins(name?: string): Promise<PluginStatusView[]> {
		this.record("reloadPlugins", name);
		return [...this.plugins];
	}

	async pluginCommands(
		workspaceRoot: string | undefined,
		sessionId?: string,
	): Promise<{ status: "ready" | "error"; commands: PluginCommandView[]; error?: string }> {
		this.record("pluginCommands", workspaceRoot, sessionId);
		return { ...this.pluginCommandsCatalog, commands: [...this.pluginCommandsCatalog.commands] };
	}

	async runPluginCommand(
		input: AgentRpcParams<"plugins.runCommand">,
	): Promise<PluginCommandResult> {
		this.record("runPluginCommand", input);
		return { ...this.pluginCommandResult };
	}

	async listMcpServers(): Promise<{ servers: McpServerView[]; settingsPath?: string }> {
		this.record("listMcpServers");
		return {
			servers: [...this.mcpServers],
			settingsPath: "/home/dev/.cline/data/settings/cline_mcp_settings.json",
		};
	}

	async upsertMcpServer(input: McpServerInput): Promise<McpServerView[]> {
		this.record("upsertMcpServer", input);
		const transport: McpServerTransportView =
			input.transport.type === "stdio"
				? {
						type: "stdio",
						command: input.transport.command,
						...(input.transport.args !== undefined ? { args: [...input.transport.args] } : {}),
						...(input.transport.cwd !== undefined ? { cwd: input.transport.cwd } : {}),
						...(input.transport.env !== undefined
							? { envKeys: Object.keys(input.transport.env) }
							: {}),
					}
				: {
						type: input.transport.type,
						url: input.transport.url,
						...(input.transport.headers !== undefined
							? { headerKeys: Object.keys(input.transport.headers) }
							: {}),
					};
		const view: McpServerView = {
			name: input.name,
			disabled: input.disabled ?? false,
			transport,
			...(input.autoApprove !== undefined ? { autoApprove: [...input.autoApprove] } : {}),
			status: "ok",
		};
		const index = this.mcpServers.findIndex((server) => server.name === input.name);
		this.mcpServers =
			index === -1
				? [...this.mcpServers, view]
				: this.mcpServers.map((server, i) => (i === index ? view : server));
		return [...this.mcpServers];
	}

	async setMcpServerDisabled(name: string, disabled: boolean): Promise<McpServerView[]> {
		this.record("setMcpServerDisabled", name, disabled);
		this.mcpServers = this.mcpServers.map((server) =>
			server.name === name ? { ...server, disabled } : server,
		);
		return [...this.mcpServers];
	}

	async deleteMcpServer(name: string): Promise<McpServerView[]> {
		this.record("deleteMcpServer", name);
		this.mcpServers = this.mcpServers.filter((server) => server.name !== name);
		return [...this.mcpServers];
	}

	async inspectMcpServer(name: string): Promise<unknown> {
		this.record("inspectMcpServer", name);
		return { name, connected: true, tools: [] };
	}

	async installMcpServer(
		args: string[],
	): Promise<{ name: string; transport: McpServerTransportView; warnings: string[] }> {
		this.record("installMcpServer", args);
		const [name = "mcp-server", command = "npx", ...rest] = args;
		return {
			name,
			transport: {
				type: "stdio",
				command,
				...(rest.length > 0 ? { args: rest } : {}),
			},
			warnings: [],
		};
	}

	async startMcpOAuth(name: string): Promise<{ loginId: string; url?: string }> {
		this.record("startMcpOAuth", name);
		return { loginId: `mcp_oauth_${name}`, url: "https://example.com/oauth" };
	}

	async nextMcpOAuth(loginId: string): Promise<{ snapshot: unknown; done: boolean }> {
		this.record("nextMcpOAuth", loginId);
		return {
			snapshot: { urls: [], result: { name: loginId, authorized: true } },
			done: true,
		};
	}

	async cancelMcpOAuth(loginId: string): Promise<{ cancelled: boolean }> {
		this.record("cancelMcpOAuth", loginId);
		return { cancelled: true };
	}

	schedules: ScheduleView[] = [];
	private scheduleCounter = 0;

	async listSchedules(limit?: number): Promise<ScheduleView[]> {
		this.record("listSchedules", limit);
		return limit !== undefined ? this.schedules.slice(0, limit) : [...this.schedules];
	}

	async getSchedule(scheduleId: string): Promise<ScheduleView | undefined> {
		this.record("getSchedule", scheduleId);
		return this.schedules.find((schedule) => schedule.scheduleId === scheduleId);
	}

	async createSchedule(input: ScheduleInput): Promise<ScheduleView> {
		this.record("createSchedule", input);
		this.scheduleCounter += 1;
		const view: ScheduleView = {
			scheduleId: `sched_${this.scheduleCounter}`,
			name: input.name,
			cronPattern: input.cronPattern,
			prompt: input.prompt,
			workspaceRoot: input.workspaceRoot,
			enabled: input.enabled ?? true,
			...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
			...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
			...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
			...(input.mode !== undefined ? { mode: input.mode } : {}),
			...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
			...(input.maxIterations !== undefined ? { maxIterations: input.maxIterations } : {}),
			...(input.timeoutSeconds !== undefined ? { timeoutSeconds: input.timeoutSeconds } : {}),
			...(input.maxParallel !== undefined ? { maxParallel: input.maxParallel } : {}),
			...(input.tags !== undefined ? { tags: input.tags } : {}),
		};
		this.schedules = [...this.schedules, view];
		return view;
	}

	async updateSchedule(scheduleId: string, input: ScheduleUpdateInput): Promise<ScheduleView> {
		this.record("updateSchedule", scheduleId, input);
		const existing = this.schedules.find((schedule) => schedule.scheduleId === scheduleId);
		if (existing === undefined) throw new Error("The schedule does not exist.");
		const updated = { ...existing, ...input };
		this.schedules = this.schedules.map((schedule) =>
			schedule.scheduleId === scheduleId ? updated : schedule,
		);
		return updated;
	}

	async deleteSchedule(scheduleId: string): Promise<boolean> {
		this.record("deleteSchedule", scheduleId);
		const before = this.schedules.length;
		this.schedules = this.schedules.filter((schedule) => schedule.scheduleId !== scheduleId);
		return this.schedules.length !== before;
	}

	async setScheduleEnabled(scheduleId: string, enabled: boolean): Promise<ScheduleView> {
		this.record("setScheduleEnabled", scheduleId, enabled);
		return this.updateSchedule(scheduleId, { enabled });
	}

	async triggerSchedule(scheduleId: string): Promise<ScheduleExecutionView | undefined> {
		this.record("triggerSchedule", scheduleId);
		if (!this.schedules.some((schedule) => schedule.scheduleId === scheduleId)) return undefined;
		return { scheduleId, status: "running" };
	}

	async listScheduleExecutions(
		scheduleId: string,
		limit?: number,
	): Promise<ScheduleExecutionView[]> {
		this.record("listScheduleExecutions", scheduleId, limit);
		return [];
	}

	async getScheduleStats(scheduleId: string): Promise<ScheduleStats> {
		this.record("getScheduleStats", scheduleId);
		return { totalRuns: 0, successRate: 0, avgDurationSeconds: 0 };
	}

	async listUpcomingScheduleRuns(limit?: number): Promise<ScheduleUpcomingRun[]> {
		this.record("listUpcomingScheduleRuns", limit);
		return [];
	}

	async listActiveScheduledExecutions(): Promise<ScheduleExecutionView[]> {
		this.record("listActiveScheduledExecutions");
		return [];
	}

	async listConnectorChannels(): Promise<ConnectorChannel[]> {
		this.record("listConnectorChannels");
		return this.connectors.map((channel) => ({ ...channel, fields: [...channel.fields] }));
	}

	async configureConnector(
		channel: string,
		config: Record<string, string>,
	): Promise<ConnectorChannel[]> {
		this.record("configureConnector", channel, config);
		this.connectors = this.connectors.map((item) => {
			if (item.channel !== channel) return item;
			return {
				...item,
				configured: true,
				status: item.running ? "running" : "stopped",
				fields: item.fields.map((field) => {
					const value = config[field.key];
					if (field.secret)
						return value !== undefined && value.length > 0 ? { ...field, set: true } : field;
					return value !== undefined ? { ...field, value } : field;
				}),
			};
		});
		return this.listConnectorChannels();
	}

	async deleteConnectorConfig(channel: string): Promise<ConnectorChannel[]> {
		this.record("deleteConnectorConfig", channel);
		this.connectors = this.connectors.map((item) => {
			if (item.channel !== channel) return item;
			const { status: _status, error: _error, ...rest } = item;
			return {
				...rest,
				configured: false,
				running: false,
				fields: item.fields.map((field) => {
					const { value: _value, set: _set, ...restField } = field;
					return restField;
				}),
			};
		});
		return this.listConnectorChannels();
	}

	async startConnector(
		channel: string,
	): Promise<{ result: ConnectorStartResult; channels: ConnectorChannel[] }> {
		this.record("startConnector", channel);
		const configured = this.connectors.some((item) => item.channel === channel && item.configured);
		if (!configured) {
			return {
				result: { ok: false, channel, error: "Connector is not configured." },
				channels: await this.listConnectorChannels(),
			};
		}
		this.connectors = this.connectors.map((item) =>
			item.channel === channel ? { ...item, running: true, status: "running" } : item,
		);
		return {
			result: { ok: true, channel },
			channels: await this.listConnectorChannels(),
		};
	}

	async stopConnector(channel: string): Promise<ConnectorChannel[]> {
		this.record("stopConnector", channel);
		this.connectors = this.connectors.map((item) =>
			item.channel === channel
				? { ...item, running: false, ...(item.configured ? { status: "stopped" as const } : {}) }
				: item,
		);
		return this.listConnectorChannels();
	}

	async compareCheckpoint(
		sessionId: string,
		runCount: number,
	): Promise<AgentRpcResult<"sessions.compareCheckpoint">> {
		this.record("compareCheckpoint", sessionId, runCount);
		return {
			checkpoint: { runCount, createdAt: Date.now(), kind: "stash" },
			cwd:
				this.sessions.find((session) => session.sessionId === sessionId)?.workspaceRoot ??
				"/workspace",
			diffs: [],
			truncated: false,
		};
	}

	async restoreCheckpoint(
		sessionId: string,
		runCount: number,
		restore: { messages?: boolean; workspace?: boolean },
	): Promise<AgentRpcResult<"sessions.restoreCheckpoint">> {
		this.record("restoreCheckpoint", sessionId, runCount, restore);
		const messages = restore.messages === true ? (this.messages[sessionId] ?? []) : undefined;
		return {
			restored: true,
			...(messages !== undefined ? { messages } : {}),
		};
	}

	async localModelsStatus(runtime?: LocalRuntimeId): Promise<LocalModelsStatusView> {
		this.record("localModelsStatus", runtime);
		if (runtime === undefined) {
			return {
				runtimes: this.localStatus.runtimes.map((item) => ({ ...item, models: [...item.models] })),
				...(this.localStatus.hardware !== undefined ? { hardware: this.localStatus.hardware } : {}),
			};
		}
		const match = this.localStatus.runtimes.find((item) => item.runtime === runtime);
		return {
			runtimes: match !== undefined ? [{ ...match, models: [...match.models] }] : [],
			...(this.localStatus.hardware !== undefined ? { hardware: this.localStatus.hardware } : {}),
		};
	}

	async startLocalModelPull(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress> {
		this.record("startLocalModelPull", runtime, model);
		const key = `${runtime}:${model}`;
		const current = this.localPulls[key];
		if (current !== undefined) return { ...current };
		const progress: LocalPullProgress = { runtime, model, status: "downloading" };
		this.localPulls[key] = progress;
		return { ...progress };
	}

	async localModelPullProgress(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress> {
		this.record("localModelPullProgress", runtime, model);
		const current = this.localPulls[`${runtime}:${model}`];
		if (current !== undefined) return { ...current };
		return {
			runtime,
			model,
			status: "error",
			error: "No download progress is available.",
		};
	}

	async cancelLocalModelPull(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		this.record("cancelLocalModelPull", runtime, model);
		this.localPulls[`${runtime}:${model}`] = {
			runtime,
			model,
			status: "error",
			error: "Download cancelled.",
		};
		return { ok: true };
	}

	async loadLocalModel(
		runtime: LocalRuntimeId,
		model: string,
		contextLength?: number,
	): Promise<LocalActionResult> {
		this.record("loadLocalModel", runtime, model, contextLength);
		const target = this.localStatus.runtimes.find((item) => item.runtime === runtime);
		if (target !== undefined) {
			target.models = target.models.map((entry) => ({ ...entry, loaded: entry.id === model }));
		}
		return { ok: true };
	}

	async unloadLocalModel(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		this.record("unloadLocalModel", runtime, model);
		const target = this.localStatus.runtimes.find((item) => item.runtime === runtime);
		if (target !== undefined) {
			target.models = target.models.map((entry) => ({ ...entry, loaded: false }));
		}
		return { ok: true };
	}

	async deleteLocalModel(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		this.record("deleteLocalModel", runtime, model);
		const target = this.localStatus.runtimes.find((item) => item.runtime === runtime);
		if (target !== undefined) {
			target.models = target.models.filter((entry) => entry.id !== model);
		}
		return { ok: true };
	}

	async setLocalModelServer(
		runtime: LocalRuntimeId,
		serverUrl?: string,
		apiKey?: string,
	): Promise<LocalActionResult> {
		this.record("setLocalModelServer", runtime, serverUrl, apiKey);
		const target = this.localStatus.runtimes.find((item) => item.runtime === runtime);
		if (target !== undefined && serverUrl !== undefined && serverUrl.length > 0) {
			target.serverUrl = serverUrl;
		}
		return { ok: true };
	}

	setApprovalHandler(handler: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>): void {
		this.record("setApprovalHandler", handler);
		this.approvalHandler = handler;
	}

	/** Invokes the installed approval handler like Cline's `requestToolApproval` capability. */
	async requestApproval(request: ToolApprovalRequest): Promise<ToolApprovalResult> {
		this.record("requestApproval", request);
		if (!this.approvalHandler) return { approved: false, reason: "No approver configured." };
		return this.approvalHandler(request);
	}

	setQuestionHandler(handler: (request: AskQuestionRequest) => Promise<string>): void {
		this.record("setQuestionHandler", handler);
		this.questionHandler = handler;
	}

	/** Invokes the installed question handler like Cline's `ask_question` tool executor. */
	async requestQuestion(request: AskQuestionRequest): Promise<string> {
		this.record("requestQuestion", request);
		if (!this.questionHandler) return "";
		return this.questionHandler(request);
	}
}
