import type { ToolApprovalRequest, ToolApprovalResult } from "@cline/core";
import type {
	ChatEvent,
	ChatMessage,
	ProviderCatalogDefaults,
	ProviderCatalogItem,
	ProviderModelView,
	SendParams,
	SessionSummary,
	StartSessionParams,
	WorkspaceCommandsParams,
	WorkspaceCommandView,
	WorkspaceFilesParams,
} from "@cline-remote/protocol";
import type { AgentRuntime, AgentRuntimeInfo, NormalizedSessionEvent } from "../runtime.js";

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
	readonly calls: FakeRuntimeCall[] = [];
	readonly metadata: Record<string, Record<string, unknown>> = {};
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

	async startSession(
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
	): Promise<{ sessionId: string }> {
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
			createdAt: timestamp,
			updatedAt: timestamp,
		});
		if (this.onStartSession) await this.onStartSession(params, ctx, sessionId);
		ctx.notify(`Started session ${sessionId}`);
		return { sessionId };
	}

	async sendMessage(params: SendParams): Promise<void> {
		this.record("sendMessage", params);
		if (this.onSendMessage) await this.onSendMessage(params, this);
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

	async updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void> {
		this.record("updateSessionMetadata", sessionId, metadata);
		this.metadata[sessionId] = { ...(this.metadata[sessionId] ?? {}), ...metadata };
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
}
