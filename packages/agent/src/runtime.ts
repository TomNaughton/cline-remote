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

/**
 * The narrow seam between the agent shell (WS client, approval broker, CLI) and the Cline hub
 * runtime. Every RPC in `AGENT_RPC` maps 1:1 to a method here except `hub.status` and
 * `approvals.pending`, which the agent shell answers itself.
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
	readMessages(sessionId: string): Promise<ChatMessage[]>;
	startSession(
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
	): Promise<{ sessionId: string }>;
	sendMessage(params: SendParams): Promise<void>;
	/**
	 * Adopts a session driven by another Cline client into the Hub without sending a prompt, so
	 * later web turns stream through the Hub. No-op when the Hub already hosts the session.
	 */
	takeOverSession(sessionId: string): Promise<void>;
	abort(sessionId: string): Promise<void>;
	stopSession(sessionId: string): Promise<void>;
	deleteSession(sessionId: string): Promise<boolean>;
	updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void>;
	providerCatalog(): Promise<{
		providers: ProviderCatalogItem[];
		lastUsed?: { providerId?: string; modelId?: string };
		defaults?: ProviderCatalogDefaults;
	}>;
	providerModels(providerId: string): Promise<ProviderModelView[]>;
	/** Workspace file listing for `@` mention autocomplete (relative POSIX paths, ranked). */
	listWorkspaceFiles(params: WorkspaceFilesParams): Promise<string[]>;
	/** Runtime slash commands (skills/workflows) configured for a workspace. */
	listWorkspaceCommands(params: WorkspaceCommandsParams): Promise<WorkspaceCommandView[]>;
	setApprovalHandler(handler: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>): void;
}
