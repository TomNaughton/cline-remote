import type {
	AccountInfo,
	AgentRpcParams,
	AgentRpcResult,
	ApprovalRequestView,
	AuthUser,
	ChatEvent,
	ChatMessage,
	CompactionSettings,
	ConnectorChannel,
	ConnectorStartResult,
	CoreSettingsMutationResult,
	CoreSettingsSnapshot,
	LocalModelsStatusView,
	LocalPullProgress,
	LocalRuntimeId,
	MachineView,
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
	QuestionRequestView,
	RecommendedModels,
	ScheduleExecutionView,
	ScheduleInput,
	ScheduleStats,
	ScheduleUpcomingRun,
	ScheduleUpdateInput,
	ScheduleView,
	SendParams,
	ServerToBrowserFrame,
	SessionContext,
	SessionPluginIssue,
	SessionSearchHit,
	SessionSummary,
	StartSessionParams,
	WorkspaceCommandView,
	WorkspaceDirsResult,
} from "@cline-remote/protocol";
import { create } from "zustand";
import { api, HttpError } from "../api/http";
import { BrowserSocket, type SocketStatus } from "../api/socket";
import { applyChatEvent, type ChatState, emptyChatState, hydrate } from "./chat-reducer";
import { observeEpoch } from "./epoch";
import { isSearchUnavailableError, SEARCH_UNAVAILABLE_TOAST } from "./session-search";
import { type AppSettings, DEFAULT_SETTINGS, loadSettings, saveSettings } from "./settings";

/** Debounce window for refreshing the session list when events arrive for an unlisted session. */
const SESSION_REFRESH_DEBOUNCE_MS = 400;

/** A pending tool-approval request as shown by the UI (across all machines). */
export interface PendingApproval {
	machineId: string;
	approvalId: string;
	sessionId: string;
	request: ApprovalRequestView;
	requestedAt: number;
	expiresAt: number;
}

/** A pending `ask_question` request as shown by the UI (across all machines). */
export interface PendingQuestion {
	machineId: string;
	questionId: string;
	sessionId: string;
	question: string;
	options: string[];
	requestedAt: number;
	expiresAt: number;
}

function pendingQuestionFromView(machineId: string, view: QuestionRequestView): PendingQuestion {
	return {
		machineId,
		questionId: view.questionId,
		sessionId: view.sessionId,
		question: view.question,
		options: [...view.options],
		requestedAt: view.requestedAt,
		expiresAt: view.expiresAt,
	};
}

/** Everything `sessions.create` needs besides `prompt` and `mode`. */
export type SendConfig = Omit<StartSessionParams, "prompt" | "mode"> & {
	/** Passed through to `sessions.send`: queue or steer a prompt while a turn is running. */
	delivery?: SendParams["delivery"];
};

export type SendMode = StartSessionParams["mode"];

export type ToastLevel = "info" | "warn" | "error";

/** A transient UI notification (server `notify` frames and local action errors). */
export interface Toast {
	id: string;
	level: ToastLevel;
	text: string;
	/** Errors stay until dismissed; other toasts auto-dismiss after 6 s. */
	persistent?: boolean;
}

/** Provider/model catalog for one machine (drives the composer controls). */
export interface ProviderCatalogState {
	status: "idle" | "loading" | "loaded" | "error";
	providers: ProviderCatalogItem[];
	lastUsed?: { providerId?: string; modelId?: string };
	/** Cline's current selection on the machine (VS Code act-mode state when present). */
	defaults?: ProviderCatalogDefaults;
	error?: string;
}

/** Runtime slash commands (skills/workflows) for one machine + workspace. */
export interface WorkspaceCommandsState {
	status: "loading" | "loaded" | "error";
	commands: WorkspaceCommandView[];
	error?: string;
}

/** Plugin slash commands for one machine + workspace (`plugins.commands`). */
export interface PluginCommandsState {
	status: "loading" | "loaded" | "error";
	commands: PluginCommandView[];
	/** Transport/query error, or the hub's plugin catalog error when some plugins failed. */
	error?: string;
}

/** Plugins reported by the machine's hub (`plugins.list` / `plugins.reload`). */
export interface PluginsState {
	status: "loading" | "loaded" | "error";
	plugins: PluginStatusView[];
	error?: string;
}

/** Customisation snapshot (rules, skills, workflows, plugins, tools, MCP) for one machine + workspace. */
export interface SettingsState {
	status: "loading" | "loaded" | "error";
	snapshot?: CoreSettingsSnapshot;
	error?: string;
}

/** MCP servers configured on one machine (from `mcp.list`; secret values are never included). */
export interface McpState {
	status: "loading" | "loaded" | "error";
	servers: McpServerView[];
	settingsPath?: string;
	error?: string;
}

/** Chat connector channels on one machine (from `connectors.channels`; secret values never included). */
export interface ConnectorsState {
	status: "loading" | "loaded" | "error";
	channels: ConnectorChannel[];
	error?: string;
}

/** Provider edit-form detail for one machine + provider (`providers.detail`; secrets omitted). */
export interface ProviderDetailsState {
	status: "loading" | "loaded" | "error";
	provider?: ProviderSettingsView;
	error?: string;
}

/** Cline-account summary for one machine (`account.current`; tokens stripped). */
export interface AccountState {
	status: "loading" | "loaded" | "error";
	account?: AccountInfo;
	error?: string;
}

/** Cache key for {@link AppState.providerDetails}. */
export function providerDetailKey(machineId: string, providerId: string): string {
	return `${machineId}\u0000${providerId}`;
}

/** Local model runtimes (Ollama / LM Studio) on one machine (`local.status`). */
export interface LocalModelsState {
	status: "loading" | "loaded" | "error";
	statusView?: LocalModelsStatusView;
	/** Latest pull progress per `runtime:model` (in-flight, done and error states). */
	pulls: Record<string, LocalPullProgress>;
	error?: string;
}

/** Cache key for {@link LocalModelsState.pulls}. */
export function localPullKey(runtime: string, model: string): string {
	return `${runtime}\u0000${model}`;
}

/** Composer provider/model draft set by the local-models dialog's "Use this model" action. */
export interface ComposerModelDraft {
	machineId: string;
	providerId: string;
	modelId: string;
}

/** Schedules stored on the machine's Hub (list + active executions + upcoming runs). */
export interface SchedulesState {
	status: "loading" | "loaded" | "error";
	schedules: ScheduleView[];
	active: ScheduleExecutionView[];
	upcoming: ScheduleUpcomingRun[];
	error?: string;
}

/** Per-machine session content-search state (drives the sidebar search spinner). */
export type SessionSearchStatus = "idle" | "loading" | "error";

/** Cache key for {@link AppState.commandsByMachineWorkspace}. */
export function workspaceCommandsKey(machineId: string, workspaceRoot: string | undefined): string {
	return `${machineId}\u0000${workspaceRoot ?? ""}`;
}

/** Cache key for {@link AppState.settingsByMachineWorkspace} (same keying as workspace commands). */
export function settingsKey(machineId: string, workspaceRoot: string | undefined): string {
	return workspaceCommandsKey(machineId, workspaceRoot);
}

export interface AppActions {
	boot(): Promise<void>;
	login(username: string, password: string): Promise<void>;
	logout(): Promise<void>;
	selectMachine(id: string): Promise<void>;
	refreshMachines(): Promise<void>;
	refreshSessions(machineId: string): Promise<void>;
	/**
	 * Thin `sessions.search` call for the machine's hub content index. Returns `[]` (and toasts
	 * once) when the hub cannot search, so the sidebar falls back to the local filter.
	 */
	searchSessions(machineId: string, query: string): Promise<SessionSearchHit[]>;
	selectSession(machineId: string, sessionId: string): Promise<void>;
	newSession(): void;
	/** Clears the transcript and pre-selects `workspaceRoot` for the next session. */
	newSessionInWorkspace(workspaceRoot: string): void;
	/** Clears the workspace draft consumed by the composer. */
	consumeComposerWorkspaceDraft(): void;
	send(mode: SendMode, prompt: string, config: SendConfig): Promise<void>;
	/** Aborts the running turn; defaults to the active session. */
	abort(sessionId?: string): Promise<void>;
	/** Stops a session; defaults to the active session. */
	stopSession(sessionId?: string): Promise<void>;
	/** Refreshes the context meter data for a session (defaults to the active session). */
	refreshContext(sessionId?: string): Promise<void>;
	/** Persists compaction settings for a session; applied on the next turn. */
	setSessionCompaction(sessionId: string, settings: CompactionSettings): Promise<void>;
	/** Promotes a queued prompt to steer now; omit `promptId` to steer the queue head. */
	steerPendingPrompt(sessionId: string, promptId?: string): Promise<void>;
	/** Edits a queued prompt's text, mode or delivery. */
	updatePendingPrompt(
		sessionId: string,
		promptId: string,
		updates: { prompt?: string; mode?: SendMode; delivery?: SendParams["delivery"] },
	): Promise<void>;
	/** Removes a queued prompt before it runs. */
	removePendingPrompt(sessionId: string, promptId: string): Promise<void>;
	/** Reloads the pending-prompt queue for a session (defaults to the active session). */
	refreshPendingPrompts(sessionId?: string): Promise<void>;
	/** Adopts a mirrored session into the Cline hub; defaults to the active session. */
	takeOverSession(sessionId?: string): Promise<void>;
	/** Renames a session by persisting its `title` metadata. */
	renameSession(sessionId: string, title: string): Promise<void>;
	/** Forks a session (optionally up to a message anchor); refreshes the list and selects it. */
	forkSession(sessionId: string, upToMessageId?: string): Promise<string>;
	/** Edits title/prompt and merges metadata; refreshes the session summaries. */
	updateSession(
		sessionId: string,
		fields: {
			title?: string | null;
			prompt?: string | null;
			metadata?: Record<string, unknown> | null;
		},
	): Promise<void>;
	/** Loads a session's persisted transcript (`sessions.messages`) for HTML export. */
	fetchSessionMessages(sessionId: string): Promise<ChatMessage[]>;
	/** Loads a session's details (original prompt + raw metadata) via `sessions.get`. */
	fetchSessionDetails(sessionId: string): Promise<SessionSummary | undefined>;
	deleteSession(sessionId: string): Promise<void>;
	/** Lazy, dialog-scoped checkpoint compare for a session. */
	compareCheckpoint(
		sessionId: string,
		runCount: number,
	): Promise<AgentRpcResult<"sessions.compareCheckpoint">>;
	/**
	 * Restores files and/or the task from a checkpoint. A task restore forks a new session; the
	 * store switches to it. Otherwise the transcript is re-read and summaries are refreshed.
	 */
	restoreCheckpoint(
		sessionId: string,
		runCount: number,
		restore: { messages?: boolean; workspace?: boolean },
	): Promise<AgentRpcResult<"sessions.restoreCheckpoint">>;
	respondApproval(approvalId: string, approved: boolean, reason?: string): Promise<void>;
	/** Answers (or skips with `""`) a pending `ask_question` request. */
	respondQuestion(questionId: string, answer: string): Promise<void>;
	loadCatalog(machineId: string, force?: boolean): Promise<void>;
	loadModels(machineId: string, providerId: string): Promise<ProviderModelView[]>;
	/** Provider configuration detail for the edit form (secrets are write-only). */
	loadProviderDetail(
		machineId: string,
		providerId: string,
		force?: boolean,
	): Promise<ProviderSettingsView | undefined>;
	/** Saves provider settings (only changed fields), refreshes detail and the catalog. */
	saveProviderSettings(
		machineId: string,
		providerId: string,
		settings: Record<string, unknown>,
	): Promise<{ saved: boolean; enabled: boolean }>;
	/** Adds/enables a provider on the machine and refreshes the catalog. */
	addProvider(
		machineId: string,
		providerId: string,
	): Promise<{ providerId: string; modelsCount: number }>;
	/** Replaces a provider's model list and refreshes the catalog. */
	updateProviderModels(
		machineId: string,
		providerId: string,
		models: string[],
	): Promise<{ providerId: string; modelsCount: number }>;
	/** Cline recommended models feed (used by the "Load recommended" helper). */
	loadRecommendedModels(machineId: string): Promise<RecommendedModels>;
	/** Cline-account status for the account section (read-only). */
	loadAccount(machineId: string, force?: boolean): Promise<AccountInfo | undefined>;
	/** Local model runtimes (Ollama / LM Studio) on the machine (cached per machine). */
	loadLocalModels(machineId: string, force?: boolean): Promise<LocalModelsState | undefined>;
	/** Starts (or joins) a local model download; stores the returned progress in the cache. */
	pullLocalModel(
		machineId: string,
		runtime: LocalRuntimeId,
		model: string,
	): Promise<LocalPullProgress>;
	/** Polls an in-flight pull; refreshes the runtime status once it finishes/errors. */
	pollLocalPull(
		machineId: string,
		runtime: LocalRuntimeId,
		model: string,
	): Promise<LocalPullProgress>;
	/** Cancels an in-flight local model download. */
	cancelLocalPull(
		machineId: string,
		runtime: LocalRuntimeId,
		model: string,
	): Promise<LocalPullProgress>;
	/** Loads a local model into memory; refreshes the runtime status on success. */
	loadLocalModel(
		machineId: string,
		runtime: LocalRuntimeId,
		model: string,
		contextLength?: number,
	): Promise<{ ok: boolean; error?: string }>;
	/** Unloads a loaded local model from memory. */
	unloadLocalModel(
		machineId: string,
		runtime: LocalRuntimeId,
		model: string,
	): Promise<{ ok: boolean; error?: string }>;
	/** Deletes an installed local model from disk. */
	deleteLocalModel(
		machineId: string,
		runtime: LocalRuntimeId,
		model: string,
	): Promise<{ ok: boolean; error?: string }>;
	/** Saves a runtime's server URL / write-only API key; refreshes status and catalog. */
	setLocalModelServer(
		machineId: string,
		runtime: LocalRuntimeId,
		serverUrl?: string,
		apiKey?: string,
	): Promise<{ ok: boolean; error?: string }>;
	/** Sets the composer's provider/model to a local runtime model (via the existing catalog). */
	selectComposerModel(machineId: string, providerId: string, modelId: string): void;
	/** Clears the composer provider/model draft consumed by the composer. */
	consumeComposerModelDraft(): void;
	/** `@` mention autocomplete: workspace files filtered by `query`. */
	searchWorkspaceFiles(
		machineId: string,
		workspaceRoot: string | undefined,
		query: string,
	): Promise<string[]>;
	/** Folder picker: lists subdirectories of `path` on the agent machine. */
	listWorkspaceDirs(machineId: string, path?: string): Promise<WorkspaceDirsResult>;
	/** Creates a detached worktree from `workspaceRoot` under the machine's worktrees root. */
	createWorktree(
		machineId: string,
		workspaceRoot: string,
		name?: string,
	): Promise<{ path: string; baseCommit?: string }>;
	/** Removes a worktree under the machine's worktrees root (path-guarded agent-side). */
	removeWorktree(
		machineId: string,
		workspaceRoot: string,
		path: string,
		force?: boolean,
	): Promise<void>;
	/** `/` command palette: workspace skills/workflows (cached per machine + workspace). */
	loadWorkspaceCommands(
		machineId: string,
		workspaceRoot: string | undefined,
	): Promise<WorkspaceCommandView[]>;
	/** Customisation snapshot for a workspace (cached per machine + workspace). */
	loadSettings(
		machineId: string,
		workspaceRoot: string | undefined,
		force?: boolean,
	): Promise<CoreSettingsSnapshot | undefined>;
	/** Enables/disables one customisation item; updates the cached snapshot and invalidates `/`. */
	toggleSetting(
		machineId: string,
		workspaceRoot: string | undefined,
		input: Omit<AgentRpcParams<"settings.toggle">, "workspaceRoot">,
	): Promise<CoreSettingsMutationResult>;
	/** Creates a workspace rule/skill; invalidates the settings and `/` caches. */
	createSetting(
		machineId: string,
		workspaceRoot: string,
		input: Omit<AgentRpcParams<"settings.create">, "workspaceRoot">,
	): Promise<{ path: string }>;
	/** Plugin slash commands for a workspace (cached per machine + workspace). */
	loadPluginCommands(
		machineId: string,
		workspaceRoot: string | undefined,
		force?: boolean,
	): Promise<PluginCommandView[]>;
	/** Runs a plugin slash command; returns a direct reply and/or a prompt to submit next. */
	runPluginCommand(
		machineId: string,
		workspaceRoot: string | undefined,
		input: { prompt: string; sessionId?: string },
	): Promise<PluginCommandResult>;
	/** Plugins reported by the machine's hub (cached per machine). */
	loadPlugins(machineId: string, force?: boolean): Promise<PluginsState | undefined>;
	/** Reloads one plugin (or all loaded plugins) without restarting the hub. */
	reloadPlugins(machineId: string, name?: string): Promise<PluginStatusView[]>;
	/** MCP servers configured on the machine (cached per machine). */
	loadMcp(machineId: string, force?: boolean): Promise<McpState | undefined>;
	/** Creates or updates one MCP server; updates the cached server list. */
	upsertMcp(machineId: string, input: McpServerInput): Promise<McpServerView[]>;
	/** Enables/disables one MCP server; updates the cached server list. */
	setMcpDisabled(machineId: string, name: string, disabled: boolean): Promise<McpServerView[]>;
	/** Deletes one MCP server; updates the cached server list. */
	deleteMcp(machineId: string, name: string): Promise<McpServerView[]>;
	/** Connects to one MCP server and lists its tools (slow: up to 60 s). */
	inspectMcp(machineId: string, name: string): Promise<unknown>;
	/** Installs a server from the registry (`cline mcp add` args) and refreshes the list. */
	installMcp(
		machineId: string,
		args: string[],
	): Promise<{ name: string; transport: McpServerTransportView; warnings: string[] }>;
	/** Starts an OAuth login for a remote MCP server; returns the login id and browser URL. */
	startMcpOAuth(machineId: string, name: string): Promise<{ loginId: string; url?: string }>;
	/** Polls an in-flight OAuth login until `done`. */
	pollMcpOAuth(machineId: string, loginId: string): Promise<{ snapshot: unknown; done: boolean }>;
	/** Cancels an in-flight OAuth login. */
	cancelMcpOAuth(machineId: string, loginId: string): Promise<{ cancelled: boolean }>;
	/** Chat connector channels on the machine (cached per machine). */
	loadConnectors(machineId: string, force?: boolean): Promise<ConnectorsState | undefined>;
	/** Saves one connector channel's config (secrets write-only; empty secret keeps stored). */
	configureConnector(
		machineId: string,
		channel: string,
		config: Record<string, string>,
	): Promise<ConnectorChannel[]>;
	/** Deletes one connector channel's config; updates the cached channel list. */
	deleteConnectorConfig(machineId: string, channel: string): Promise<ConnectorChannel[]>;
	/** Starts one configured connector channel; updates the cached channel list. */
	startConnector(
		machineId: string,
		channel: string,
	): Promise<{ result: ConnectorStartResult; channels: ConnectorChannel[] }>;
	/** Stops one running connector channel; updates the cached channel list. */
	stopConnector(machineId: string, channel: string): Promise<ConnectorChannel[]>;
	/** Schedules stored on the machine's Hub (cached per machine). */
	loadSchedules(machineId: string, force?: boolean): Promise<SchedulesState | undefined>;
	/** Creates a schedule; refreshes the cached list. */
	createSchedule(machineId: string, input: ScheduleInput): Promise<ScheduleView>;
	/** Updates a schedule; refreshes the cached list. */
	updateSchedule(
		machineId: string,
		scheduleId: string,
		input: ScheduleUpdateInput,
	): Promise<ScheduleView>;
	/** Deletes a schedule; refreshes the cached list. */
	deleteSchedule(machineId: string, scheduleId: string): Promise<boolean>;
	/** Pauses or resumes a schedule; refreshes the cached list. */
	setScheduleEnabled(
		machineId: string,
		scheduleId: string,
		enabled: boolean,
	): Promise<ScheduleView>;
	/** Triggers a schedule immediately; refreshes the cached list. */
	triggerSchedule(
		machineId: string,
		scheduleId: string,
	): Promise<ScheduleExecutionView | undefined>;
	/** Execution history for one schedule. */
	loadScheduleExecutions(
		machineId: string,
		scheduleId: string,
		limit?: number,
	): Promise<ScheduleExecutionView[]>;
	/** Aggregate stats for one schedule. */
	loadScheduleStats(machineId: string, scheduleId: string): Promise<ScheduleStats>;
	/** Merges a patch into the app-wide settings defaults (persisted on this device). */
	updateSettings(patch: Partial<AppSettings>): void;
	/** Restores the built-in app-wide settings defaults. */
	resetSettings(): void;
	pushToast(level: ToastLevel, text: string): void;
	dismissToast(id: string): void;
	clearError(): void;
}

export interface AppState {
	auth: { status: "unknown" | "authed" | "anon"; user?: AuthUser };
	socketStatus: SocketStatus;
	/** App-wide UI defaults for new sessions (persisted per device). */
	appSettings: AppSettings;
	machines: MachineView[];
	selectedMachineId?: string;
	sessionsByMachine: Record<string, SessionSummary[]>;
	activeSessionId?: string;
	chat: ChatState;
	/** Context-meter data per session (`machine\0session` key) from `sessions.context`. */
	contextBySession: Record<string, SessionContext>;
	approvals: PendingApproval[];
	questions: PendingQuestion[];
	toasts: Toast[];
	catalogByMachine: Record<string, ProviderCatalogState>;
	commandsByMachineWorkspace: Record<string, WorkspaceCommandsState>;
	pluginCommandsByMachineWorkspace: Record<string, PluginCommandsState>;
	settingsByMachineWorkspace: Record<string, SettingsState>;
	pluginsByMachine: Record<string, PluginsState>;
	mcpByMachine: Record<string, McpState>;
	connectorsByMachine: Record<string, ConnectorsState>;
	providerDetails: Record<string, ProviderDetailsState>;
	accountByMachine: Record<string, AccountState>;
	localModelsByMachine: Record<string, LocalModelsState>;
	schedulesByMachine: Record<string, SchedulesState>;
	/** Content-search state per machine (view concern; not persisted). */
	searchStatusByMachine: Record<string, SessionSearchStatus>;
	/** Incremented by `newSession()` so the composer can grab focus. */
	composerFocusNonce: number;
	/** Workspace selected by "New session in this workspace"; consumed by the composer. */
	composerWorkspaceDraft?: string;
	/** Local model selected by the local-models dialog; consumed by the composer. */
	composerModelDraft?: ComposerModelDraft;
	actions: AppActions;
}

let socketInstance: BrowserSocket | undefined;
let bootPromise: Promise<void> | undefined;
let reconnectCheckTimer: ReturnType<typeof setTimeout> | undefined;
let localMessageCounter = 0;
let toastCounter = 0;
let lastSeqBySession = new Map<string, number>();
/** Relay epoch of the server this page is connected to (see `welcome.epoch`). */
let relayEpoch: string | undefined;
/** Session keys (`machine\0session`) whose list refresh has been requested already. */
const pendingSessionRefreshes = new Set<string>();
/** Machines whose session list needs a refresh (debounced). */
const sessionsRefreshMachines = new Set<string>();
let sessionsRefreshTimer: ReturnType<typeof setTimeout> | undefined;
/** Machines that already toasted "content search is unavailable" this session. */
const searchUnavailableMachines = new Set<string>();
/** Machines whose agent lacks pending-prompt support (toast the fallback once). */
const pendingUnsupportedMachines = new Set<string>();

interface HydratingSession {
	machineId: string;
	sessionId: string;
	events: Array<{ seq: number; event: ChatEvent }>;
}

/** While a session is being hydrated, incoming events are buffered instead of applied. */
let hydrating: HydratingSession | undefined;

function sessionKey(machineId: string, sessionId: string): string {
	return `${machineId}\u0000${sessionId}`;
}

/** Store key for {@link AppState.contextBySession} (exported for selector components). */
export function contextKey(machineId: string, sessionId: string): string {
	return sessionKey(machineId, sessionId);
}

function getSocket(): BrowserSocket {
	if (!socketInstance) {
		socketInstance = new BrowserSocket({ onFrame: handleFrame, onStatus: handleSocketStatus });
	}
	return socketInstance;
}

function toMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function createUserMessage(text: string, images?: string[]): ChatMessage {
	localMessageCounter += 1;
	return {
		id: `local_${Date.now().toString(36)}_${localMessageCounter}`,
		role: "user",
		text,
		createdAt: Date.now(),
		...(images !== undefined && images.length > 0 ? { images } : {}),
	};
}

function addToast(level: ToastLevel, text: string): void {
	toastCounter += 1;
	const toast: Toast = {
		id: `t_${Date.now().toString(36)}_${toastCounter}`,
		level,
		text,
		...(level === "error" ? { persistent: true } : {}),
	};
	useAppStore.setState((state) => ({ toasts: [...state.toasts, toast] }));
}

function clearReconnectCheck(): void {
	if (reconnectCheckTimer !== undefined) {
		clearTimeout(reconnectCheckTimer);
		reconnectCheckTimer = undefined;
	}
}

function resetToAnon(): void {
	clearReconnectCheck();
	lastSeqBySession = new Map();
	relayEpoch = undefined;
	hydrating = undefined;
	pendingSessionRefreshes.clear();
	sessionsRefreshMachines.clear();
	searchUnavailableMachines.clear();
	pendingUnsupportedMachines.clear();
	if (sessionsRefreshTimer !== undefined) {
		clearTimeout(sessionsRefreshTimer);
		sessionsRefreshTimer = undefined;
	}
	useAppStore.setState({
		auth: { status: "anon" },
		machines: [],
		selectedMachineId: undefined,
		sessionsByMachine: {},
		activeSessionId: undefined,
		chat: emptyChatState(),
		contextBySession: {},
		approvals: [],
		questions: [],
		toasts: [],
		catalogByMachine: {},
		commandsByMachineWorkspace: {},
		pluginCommandsByMachineWorkspace: {},
		settingsByMachineWorkspace: {},
		pluginsByMachine: {},
		mcpByMachine: {},
		connectorsByMachine: {},
		providerDetails: {},
		accountByMachine: {},
		localModelsByMachine: {},
		schedulesByMachine: {},
		searchStatusByMachine: {},
		composerWorkspaceDraft: undefined,
		composerModelDraft: undefined,
	});
}

/** Applies a fresh machine list; resets stale error catalogs when a machine comes online. */
function applyMachines(machines: MachineView[]): void {
	const current = useAppStore.getState();
	const previous = new Map(current.machines.map((machine) => [machine.id, machine]));
	const catalogByMachine = { ...current.catalogByMachine };
	for (const machine of machines) {
		const wasOnline = previous.get(machine.id)?.online ?? false;
		const stale = catalogByMachine[machine.id];
		if (machine.online && !wasOnline && stale?.status === "error") {
			catalogByMachine[machine.id] = { status: "idle", providers: [] };
		}
	}
	const selectedGone =
		current.selectedMachineId !== undefined &&
		!machines.some((machine) => machine.id === current.selectedMachineId);
	if (selectedGone) {
		useAppStore.setState({
			machines,
			catalogByMachine,
			selectedMachineId: undefined,
			activeSessionId: undefined,
			chat: emptyChatState(),
		});
		return;
	}
	useAppStore.setState({ machines, catalogByMachine });
}

const SESSION_STATUS_EVENTS: ReadonlySet<ChatEvent["type"]> = new Set<ChatEvent["type"]>([
	"session.status",
	"turn.done",
	"turn.error",
	"session.ended",
]);

/** Keeps `SessionSummary.status`/`updatedAt` in sync for status-bearing session events. */
function patchSessionFromEvent(
	sessionsByMachine: Record<string, SessionSummary[]>,
	machineId: string,
	sessionId: string,
	event: ChatEvent,
): Record<string, SessionSummary[]> | undefined {
	if (!SESSION_STATUS_EVENTS.has(event.type)) return undefined;
	const sessions = sessionsByMachine[machineId];
	if (!sessions) return undefined;
	const index = sessions.findIndex((session) => session.sessionId === sessionId);
	const current = index >= 0 ? sessions[index] : undefined;
	if (!current) return undefined;
	let status = current.status;
	switch (event.type) {
		case "session.status":
			status = event.status;
			break;
		case "turn.done":
			status = "idle";
			break;
		case "turn.error":
			status = "error";
			break;
		case "session.ended":
			status = "completed";
			break;
		default:
			break;
	}
	const next: SessionSummary = { ...current, status, updatedAt: Date.now() };
	return {
		...sessionsByMachine,
		[machineId]: [...sessions.slice(0, index), next, ...sessions.slice(index + 1)],
	};
}

/** Mirrors the composer's Act | Plan choice onto a session summary (takes effect on send). */
function patchSessionMode(
	sessionsByMachine: Record<string, SessionSummary[]>,
	machineId: string,
	sessionId: string,
	mode: SendMode,
): Record<string, SessionSummary[]> | undefined {
	const sessions = sessionsByMachine[machineId];
	if (!sessions) return undefined;
	const index = sessions.findIndex((session) => session.sessionId === sessionId);
	const current = index >= 0 ? sessions[index] : undefined;
	if (!current || current.mode === mode) return undefined;
	const next: SessionSummary = { ...current, mode };
	return {
		...sessionsByMachine,
		[machineId]: [...sessions.slice(0, index), next, ...sessions.slice(index + 1)],
	};
}

/** Mirrors the composer's auto-approve checkbox onto a session summary (takes effect on send). */
function patchSessionAutoApprove(
	sessionsByMachine: Record<string, SessionSummary[]>,
	machineId: string,
	sessionId: string,
	autoApproveTools: boolean,
): Record<string, SessionSummary[]> | undefined {
	const sessions = sessionsByMachine[machineId];
	if (!sessions) return undefined;
	const index = sessions.findIndex((session) => session.sessionId === sessionId);
	const current = index >= 0 ? sessions[index] : undefined;
	if (!current || current.autoApproveTools === autoApproveTools) return undefined;
	const next: SessionSummary = { ...current, autoApproveTools };
	return {
		...sessionsByMachine,
		[machineId]: [...sessions.slice(0, index), next, ...sessions.slice(index + 1)],
	};
}

/** Mirrors the composer's subagent/team checkboxes onto a session summary (takes effect on send). */
function patchSessionAgentFlags(
	sessionsByMachine: Record<string, SessionSummary[]>,
	machineId: string,
	sessionId: string,
	flags: { enableTeams?: boolean; enableSubagents?: boolean },
): Record<string, SessionSummary[]> | undefined {
	const sessions = sessionsByMachine[machineId];
	if (!sessions) return undefined;
	const index = sessions.findIndex((session) => session.sessionId === sessionId);
	const current = index >= 0 ? sessions[index] : undefined;
	if (!current) return undefined;
	const teamsChanged = flags.enableTeams !== undefined && current.enableTeams !== flags.enableTeams;
	const subagentsChanged =
		flags.enableSubagents !== undefined && current.enableSubagents !== flags.enableSubagents;
	if (!teamsChanged && !subagentsChanged) return undefined;
	const next: SessionSummary = {
		...current,
		...(teamsChanged && flags.enableTeams !== undefined ? { enableTeams: flags.enableTeams } : {}),
		...(subagentsChanged && flags.enableSubagents !== undefined
			? { enableSubagents: flags.enableSubagents }
			: {}),
	};
	return {
		...sessionsByMachine,
		[machineId]: [...sessions.slice(0, index), next, ...sessions.slice(index + 1)],
	};
}

/**
 * Events for a session that is not in the loaded list (e.g. a VS Code session that started while
 * the page was open) trigger a debounced `sessions.list` refresh so the sidebar picks it up.
 */
function maybeRefreshSessionsFor(state: AppState, machineId: string, sessionId: string): void {
	const sessions = state.sessionsByMachine[machineId];
	if (sessions === undefined) return;
	if (sessions.some((session) => session.sessionId === sessionId)) return;
	const key = sessionKey(machineId, sessionId);
	if (pendingSessionRefreshes.has(key)) return;
	pendingSessionRefreshes.add(key);
	sessionsRefreshMachines.add(machineId);
	if (sessionsRefreshTimer !== undefined) return;
	sessionsRefreshTimer = setTimeout(() => {
		sessionsRefreshTimer = undefined;
		const machines = [...sessionsRefreshMachines];
		sessionsRefreshMachines.clear();
		for (const id of machines) void loadSessions(id);
	}, SESSION_REFRESH_DEBOUNCE_MS);
}

function handleFrame(frame: ServerToBrowserFrame): void {
	switch (frame.t) {
		case "welcome": {
			// A new relay epoch means the server restarted and its per-session seq namespace
			// started over; drop our seq cursors so fresh events are not treated as already seen.
			const observed = observeEpoch(relayEpoch, frame.epoch);
			relayEpoch = observed.epoch;
			if (observed.changed) lastSeqBySession = new Map();
			const state = useAppStore.getState();
			if (state.auth.status === "authed") {
				useAppStore.setState({ auth: { status: "authed", user: frame.user } });
			}
			if (state.selectedMachineId !== undefined) {
				void loadPendingQuestions(state.selectedMachineId);
			}
			return;
		}
		case "machines":
			applyMachines(frame.machines);
			return;
		case "session.event": {
			if (
				hydrating &&
				hydrating.machineId === frame.machineId &&
				hydrating.sessionId === frame.sessionId
			) {
				hydrating.events.push({ seq: frame.seq, event: frame.event });
			} else {
				const key = sessionKey(frame.machineId, frame.sessionId);
				const prev = lastSeqBySession.get(key) ?? 0;
				if (frame.seq > prev) {
					lastSeqBySession.set(key, frame.seq);
					const latest = useAppStore.getState();
					if (
						latest.selectedMachineId === frame.machineId &&
						latest.activeSessionId === frame.sessionId
					) {
						useAppStore.setState({ chat: applyChatEvent(latest.chat, frame.event) });
					}
				}
			}
			const latest = useAppStore.getState();
			if (frame.event.type === "turn.done") {
				applyTurnDoneContext(frame.machineId, frame.sessionId, frame.event.context);
				void refreshContextFor(frame.machineId, frame.sessionId);
			}
			const sessionsByMachine = patchSessionFromEvent(
				latest.sessionsByMachine,
				frame.machineId,
				frame.sessionId,
				frame.event,
			);
			if (sessionsByMachine) useAppStore.setState({ sessionsByMachine });
			maybeRefreshSessionsFor(latest, frame.machineId, frame.sessionId);
			return;
		}
		case "approval.requested": {
			const latest = useAppStore.getState();
			if (latest.approvals.some((approval) => approval.approvalId === frame.approvalId)) return;
			useAppStore.setState({
				approvals: [
					...latest.approvals,
					{
						machineId: frame.machineId,
						approvalId: frame.approvalId,
						sessionId: frame.sessionId,
						request: frame.request,
						requestedAt: frame.requestedAt,
						expiresAt: frame.expiresAt,
					},
				],
			});
			return;
		}
		case "approval.resolved": {
			const latest = useAppStore.getState();
			const existing = latest.approvals.find(
				(approval) => approval.approvalId === frame.approvalId,
			);
			// Our own decisions are removed optimistically in `respondApproval`, so a pending
			// entry here means another browser (or the agent/timeout) resolved it.
			if (!existing) return;
			useAppStore.setState({
				approvals: latest.approvals.filter((approval) => approval.approvalId !== frame.approvalId),
			});
			if (frame.approved) {
				addToast(
					"info",
					frame.resolvedBy === "agent" ? "Approved by the agent." : "Approved by another session.",
				);
			} else if (frame.resolvedBy === "agent") {
				addToast(
					"warn",
					frame.reason !== undefined && frame.reason.length > 0
						? `Rejected by the agent: ${frame.reason}`
						: "Rejected by the agent.",
				);
			} else if (frame.reason === "expired") {
				addToast("warn", "Approval request expired.");
			} else if (frame.reason !== undefined && frame.reason.length > 0) {
				addToast("warn", `Rejected by another session: ${frame.reason}`);
			} else {
				addToast("warn", "Rejected by another session.");
			}
			return;
		}
		case "question.requested": {
			const latest = useAppStore.getState();
			if (latest.questions.some((question) => question.questionId === frame.questionId)) return;
			useAppStore.setState({
				questions: [...latest.questions, pendingQuestionFromView(frame.machineId, frame)],
			});
			return;
		}
		case "question.resolved": {
			const latest = useAppStore.getState();
			if (!latest.questions.some((question) => question.questionId === frame.questionId)) return;
			useAppStore.setState({
				questions: latest.questions.filter((question) => question.questionId !== frame.questionId),
			});
			return;
		}
		case "notify":
			addToast(frame.level, frame.text);
			return;
		case "error":
			addToast("error", frame.message);
			return;
		default:
			return;
	}
}

function handleSocketStatus(status: SocketStatus): void {
	useAppStore.setState({ socketStatus: status });
	if (status === "closed") void revalidateAfterClose();
}

function scheduleReconnectCheck(): void {
	clearReconnectCheck();
	reconnectCheckTimer = setTimeout(() => {
		reconnectCheckTimer = undefined;
		const state = useAppStore.getState();
		if (state.auth.status !== "authed") return;
		if (state.socketStatus !== "closed") return;
		getSocket().connect();
	}, 2_000);
}

/**
 * Called when the socket reports `closed` (a close before the first `welcome`, e.g. an expired
 * cookie). Re-checks `/api/auth/me`: 401 → back to the login screen; otherwise the server may have
 * restarted, so retry the connection shortly.
 */
async function revalidateAfterClose(): Promise<void> {
	if (useAppStore.getState().auth.status !== "authed") return;
	try {
		const me = await api.me();
		if (useAppStore.getState().auth.status !== "authed") return;
		useAppStore.setState({ auth: { status: "authed", user: me.user } });
	} catch (error) {
		if (error instanceof HttpError && error.status === 401) {
			getSocket().disconnect();
			resetToAnon();
			return;
		}
	}
	scheduleReconnectCheck();
}

/**
 * Hydrates pending `ask_question` requests from the agent shell (`questions.pending`). The relay
 * also re-sends pending questions on subscribe, so failures here are harmless.
 */
async function loadPendingQuestions(machineId: string): Promise<void> {
	try {
		const result = await getSocket().command<{ questions: QuestionRequestView[] }>(
			machineId,
			"questions.pending",
			{},
		);
		const latest = useAppStore.getState();
		const known = new Set(latest.questions.map((question) => question.questionId));
		const added = result.questions
			.filter((question) => !known.has(question.questionId))
			.map((question) => pendingQuestionFromView(machineId, question));
		if (added.length === 0) return;
		useAppStore.setState({ questions: [...latest.questions, ...added] });
	} catch {
		// Agents without the `questions.pending` RPC (or an offline machine) — the relay still
		// replays pending questions on subscribe.
	}
}

function isUnsupportedPendingPromptsError(error: unknown): boolean {
	const text = toMessage(error).toLowerCase();
	return (
		text.includes("unknown_method") ||
		text.includes("unsupported rpc") ||
		text.includes("not supported")
	);
}

/** Applies a pending-prompt queue snapshot to the chat when the session is still active. */
function applyPendingPromptsToActive(
	machineId: string,
	sessionId: string,
	prompts: PendingPromptView[],
): void {
	const latest = useAppStore.getState();
	if (latest.selectedMachineId !== machineId || latest.activeSessionId !== sessionId) return;
	useAppStore.setState({ chat: { ...latest.chat, pendingPrompts: prompts } });
}

/**
 * Fetches the pending-prompt queue for a session. Returns `undefined` (and toasts once) when the
 * agent/hub does not support pending prompts, so callers can fall back to wait-until-idle.
 */
async function fetchPendingPrompts(
	machineId: string,
	sessionId: string,
): Promise<PendingPromptView[] | undefined> {
	try {
		const result = await getSocket().command<{ prompts: PendingPromptView[] }>(
			machineId,
			"sessions.pendingPrompts",
			{ sessionId },
		);
		return result.prompts;
	} catch (error) {
		if (isUnsupportedPendingPromptsError(error) && !pendingUnsupportedMachines.has(machineId)) {
			pendingUnsupportedMachines.add(machineId);
			addToast(
				"warn",
				"This machine's agent does not support queued prompts; prompts run after the current turn.",
			);
		}
		return undefined;
	}
}

async function refreshPendingPromptsFor(machineId: string, sessionId: string): Promise<void> {
	const prompts = await fetchPendingPrompts(machineId, sessionId);
	if (prompts !== undefined) applyPendingPromptsToActive(machineId, sessionId, prompts);
}

/** Caches context-meter data for one session and keeps `usedTokens` across agent restarts. */
function applyContext(machineId: string, sessionId: string, context: SessionContext): void {
	useAppStore.setState((state) => ({
		contextBySession: {
			...state.contextBySession,
			[sessionKey(machineId, sessionId)]: context,
		},
	}));
}

/** Merges `turn.done.context` into the cached meter data so the meter moves before the refresh. */
function applyTurnDoneContext(
	machineId: string,
	sessionId: string,
	context: { usedTokens?: number; maxInputTokens?: number } | undefined,
): void {
	if (context === undefined) return;
	const key = sessionKey(machineId, sessionId);
	const existing = useAppStore.getState().contextBySession[key] ?? {};
	const merged: SessionContext = { ...existing };
	if (context.usedTokens !== undefined) merged.usedTokens = context.usedTokens;
	if (context.maxInputTokens !== undefined) merged.maxInputTokens = context.maxInputTokens;
	applyContext(machineId, sessionId, merged);
}

/** Pulls `sessions.context` for a session; older agents without it leave the meter hidden. */
async function refreshContextFor(machineId: string, sessionId: string): Promise<void> {
	let result: SessionContext;
	try {
		result = await getSocket().command<SessionContext>(machineId, "sessions.context", {
			sessionId,
		});
	} catch {
		return;
	}
	const previous = useAppStore.getState().contextBySession[sessionKey(machineId, sessionId)];
	const next: SessionContext = { ...result };
	// The agent only tracks the last request in memory; keep the last known value after a restart.
	if (next.usedTokens === undefined && previous?.usedTokens !== undefined) {
		next.usedTokens = previous.usedTokens;
	}
	applyContext(machineId, sessionId, next);
}

async function loadSessions(machineId: string): Promise<void> {
	try {
		const result = await getSocket().command<{ sessions: SessionSummary[] }>(
			machineId,
			"sessions.list",
			{ limit: 50 },
		);
		for (const session of result.sessions) {
			pendingSessionRefreshes.delete(sessionKey(machineId, session.sessionId));
		}
		useAppStore.setState((state) => ({
			sessionsByMachine: { ...state.sessionsByMachine, [machineId]: result.sessions },
		}));
	} catch (error) {
		console.warn(`Failed to load sessions for ${machineId}: ${toMessage(error)}`);
	}
}

async function loadCatalogFor(machineId: string, force: boolean): Promise<void> {
	const existing = useAppStore.getState().catalogByMachine[machineId];
	if (!force && (existing?.status === "loading" || existing?.status === "loaded")) return;
	useAppStore.setState((state) => ({
		catalogByMachine: {
			...state.catalogByMachine,
			[machineId]: { status: "loading", providers: [] },
		},
	}));
	try {
		const result = await getSocket().command<{
			providers: ProviderCatalogItem[];
			lastUsed?: { providerId?: string; modelId?: string };
			defaults?: ProviderCatalogDefaults;
		}>(machineId, "providers.catalog", {});
		useAppStore.setState((state) => ({
			catalogByMachine: {
				...state.catalogByMachine,
				[machineId]: {
					status: "loaded",
					providers: result.providers,
					...(result.lastUsed !== undefined ? { lastUsed: result.lastUsed } : {}),
					...(result.defaults !== undefined ? { defaults: result.defaults } : {}),
				},
			},
		}));
	} catch (error) {
		useAppStore.setState((state) => ({
			catalogByMachine: {
				...state.catalogByMachine,
				[machineId]: { status: "error", providers: [], error: toMessage(error) },
			},
		}));
	}
}

async function loadWorkspaceCommandsFor(
	machineId: string,
	workspaceRoot: string | undefined,
	force: boolean,
): Promise<WorkspaceCommandView[]> {
	const key = workspaceCommandsKey(machineId, workspaceRoot);
	const existing = useAppStore.getState().commandsByMachineWorkspace[key];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing.commands;
	}
	useAppStore.setState((state) => ({
		commandsByMachineWorkspace: {
			...state.commandsByMachineWorkspace,
			[key]: { status: "loading", commands: existing?.commands ?? [] },
		},
	}));
	try {
		const result = await getSocket().command<{ commands: WorkspaceCommandView[] }>(
			machineId,
			"workspace.commands",
			workspaceRoot !== undefined && workspaceRoot.length > 0 ? { workspaceRoot } : {},
		);
		useAppStore.setState((state) => ({
			commandsByMachineWorkspace: {
				...state.commandsByMachineWorkspace,
				[key]: { status: "loaded", commands: result.commands },
			},
		}));
		return result.commands;
	} catch (error) {
		useAppStore.setState((state) => ({
			commandsByMachineWorkspace: {
				...state.commandsByMachineWorkspace,
				[key]: { status: "error", commands: [], error: toMessage(error) },
			},
		}));
		return [];
	}
}

async function loadPluginCommandsFor(
	machineId: string,
	workspaceRoot: string | undefined,
	force: boolean,
): Promise<PluginCommandView[]> {
	const key = workspaceCommandsKey(machineId, workspaceRoot);
	const existing = useAppStore.getState().pluginCommandsByMachineWorkspace[key];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing.commands;
	}
	useAppStore.setState((state) => ({
		pluginCommandsByMachineWorkspace: {
			...state.pluginCommandsByMachineWorkspace,
			[key]: { status: "loading", commands: existing?.commands ?? [] },
		},
	}));
	try {
		const result = await getSocket().command<{
			status: "ready" | "error";
			commands: PluginCommandView[];
			error?: string;
		}>(
			machineId,
			"plugins.commands",
			workspaceRoot !== undefined && workspaceRoot.length > 0 ? { workspaceRoot } : {},
		);
		useAppStore.setState((state) => ({
			pluginCommandsByMachineWorkspace: {
				...state.pluginCommandsByMachineWorkspace,
				[key]: {
					status: "loaded",
					commands: result.commands,
					...(result.status === "error" && result.error !== undefined
						? { error: result.error }
						: {}),
				},
			},
		}));
		return result.commands;
	} catch (error) {
		useAppStore.setState((state) => ({
			pluginCommandsByMachineWorkspace: {
				...state.pluginCommandsByMachineWorkspace,
				[key]: { status: "error", commands: [], error: toMessage(error) },
			},
		}));
		return [];
	}
}

/** Replaces the cached plugin list for a machine after a list/reload call. */
function applyPlugins(machineId: string, plugins: PluginStatusView[]): void {
	useAppStore.setState((state) => ({
		pluginsByMachine: {
			...state.pluginsByMachine,
			[machineId]: { status: "loaded", plugins },
		},
	}));
}

async function loadPluginsFor(
	machineId: string,
	force: boolean,
): Promise<PluginsState | undefined> {
	const existing = useAppStore.getState().pluginsByMachine[machineId];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing;
	}
	useAppStore.setState((state) => ({
		pluginsByMachine: {
			...state.pluginsByMachine,
			[machineId]: { status: "loading", plugins: existing?.plugins ?? [] },
		},
	}));
	try {
		const result = await getSocket().command<{ plugins: PluginStatusView[] }>(
			machineId,
			"plugins.list",
			{},
		);
		useAppStore.setState((state) => ({
			pluginsByMachine: {
				...state.pluginsByMachine,
				[machineId]: { status: "loaded", plugins: result.plugins },
			},
		}));
		return useAppStore.getState().pluginsByMachine[machineId];
	} catch (error) {
		useAppStore.setState((state) => ({
			pluginsByMachine: {
				...state.pluginsByMachine,
				[machineId]: {
					status: "error",
					plugins: existing?.plugins ?? [],
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

/** Drops cached slash-command catalogs for one machine (plugin reload / settings changes). */
function invalidateCommandCachesFor(
	state: AppState,
	machineId: string,
): Pick<AppState, "commandsByMachineWorkspace" | "pluginCommandsByMachineWorkspace"> {
	const prefix = `${machineId}\u0000`;
	const commandsByMachineWorkspace = { ...state.commandsByMachineWorkspace };
	for (const key of Object.keys(commandsByMachineWorkspace)) {
		if (key.startsWith(prefix)) delete commandsByMachineWorkspace[key];
	}
	const pluginCommandsByMachineWorkspace = { ...state.pluginCommandsByMachineWorkspace };
	for (const key of Object.keys(pluginCommandsByMachineWorkspace)) {
		if (key.startsWith(prefix)) delete pluginCommandsByMachineWorkspace[key];
	}
	return { commandsByMachineWorkspace, pluginCommandsByMachineWorkspace };
}

async function loadSettingsFor(
	machineId: string,
	workspaceRoot: string | undefined,
	force: boolean,
): Promise<CoreSettingsSnapshot | undefined> {
	const key = settingsKey(machineId, workspaceRoot);
	const existing = useAppStore.getState().settingsByMachineWorkspace[key];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing.snapshot;
	}
	useAppStore.setState((state) => ({
		settingsByMachineWorkspace: {
			...state.settingsByMachineWorkspace,
			[key]: {
				status: "loading",
				...(existing?.snapshot !== undefined ? { snapshot: existing.snapshot } : {}),
			},
		},
	}));
	try {
		const result = await getSocket().command<{ snapshot: CoreSettingsSnapshot }>(
			machineId,
			"settings.list",
			workspaceRoot !== undefined && workspaceRoot.length > 0 ? { workspaceRoot } : {},
		);
		useAppStore.setState((state) => ({
			settingsByMachineWorkspace: {
				...state.settingsByMachineWorkspace,
				[key]: { status: "loaded", snapshot: result.snapshot },
			},
		}));
		return result.snapshot;
	} catch (error) {
		useAppStore.setState((state) => ({
			settingsByMachineWorkspace: {
				...state.settingsByMachineWorkspace,
				[key]: {
					status: "error",
					...(existing?.snapshot !== undefined ? { snapshot: existing.snapshot } : {}),
					error: toMessage(error),
				},
			},
		}));
		return existing?.snapshot;
	}
}

async function toggleSettingFor(
	machineId: string,
	workspaceRoot: string | undefined,
	input: Omit<AgentRpcParams<"settings.toggle">, "workspaceRoot">,
): Promise<CoreSettingsMutationResult> {
	const payload: AgentRpcParams<"settings.toggle"> = {
		...input,
		...(workspaceRoot !== undefined && workspaceRoot.length > 0 ? { workspaceRoot } : {}),
	};
	const result = await getSocket().command<CoreSettingsMutationResult>(
		machineId,
		"settings.toggle",
		payload,
	);
	const key = settingsKey(machineId, workspaceRoot);
	useAppStore.setState((state) => {
		const commandsByMachineWorkspace = { ...state.commandsByMachineWorkspace };
		delete commandsByMachineWorkspace[key];
		const pluginCommandsByMachineWorkspace = { ...state.pluginCommandsByMachineWorkspace };
		delete pluginCommandsByMachineWorkspace[key];
		return {
			settingsByMachineWorkspace: {
				...state.settingsByMachineWorkspace,
				[key]: { status: "loaded", snapshot: result.snapshot },
			},
			commandsByMachineWorkspace,
			pluginCommandsByMachineWorkspace,
		};
	});
	return result;
}

async function createSettingFor(
	machineId: string,
	workspaceRoot: string,
	input: Omit<AgentRpcParams<"settings.create">, "workspaceRoot">,
): Promise<{ path: string }> {
	const result = await getSocket().command<{ path: string }>(machineId, "settings.create", {
		...input,
		workspaceRoot,
	});
	const key = settingsKey(machineId, workspaceRoot);
	useAppStore.setState((state) => {
		const settingsByMachineWorkspace = { ...state.settingsByMachineWorkspace };
		delete settingsByMachineWorkspace[key];
		const commandsByMachineWorkspace = { ...state.commandsByMachineWorkspace };
		delete commandsByMachineWorkspace[key];
		const pluginCommandsByMachineWorkspace = { ...state.pluginCommandsByMachineWorkspace };
		delete pluginCommandsByMachineWorkspace[key];
		return {
			settingsByMachineWorkspace,
			commandsByMachineWorkspace,
			pluginCommandsByMachineWorkspace,
		};
	});
	return result;
}

/** Replaces the cached MCP server list for a machine after a mutating call. */
function applyMcpServers(machineId: string, servers: McpServerView[]): void {
	useAppStore.setState((state) => {
		const previous = state.mcpByMachine[machineId];
		return {
			mcpByMachine: {
				...state.mcpByMachine,
				[machineId]: {
					status: "loaded",
					servers,
					...(previous?.settingsPath !== undefined ? { settingsPath: previous.settingsPath } : {}),
				},
			},
		};
	});
}

async function loadMcpFor(machineId: string, force: boolean): Promise<McpState | undefined> {
	const existing = useAppStore.getState().mcpByMachine[machineId];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing;
	}
	useAppStore.setState((state) => ({
		mcpByMachine: {
			...state.mcpByMachine,
			[machineId]: {
				status: "loading",
				servers: existing?.servers ?? [],
				...(existing?.settingsPath !== undefined ? { settingsPath: existing.settingsPath } : {}),
			},
		},
	}));
	try {
		const result = await getSocket().command<{ servers: McpServerView[]; settingsPath?: string }>(
			machineId,
			"mcp.list",
			{},
		);
		useAppStore.setState((state) => ({
			mcpByMachine: {
				...state.mcpByMachine,
				[machineId]: {
					status: "loaded",
					servers: result.servers,
					...(result.settingsPath !== undefined ? { settingsPath: result.settingsPath } : {}),
				},
			},
		}));
		return useAppStore.getState().mcpByMachine[machineId];
	} catch (error) {
		useAppStore.setState((state) => ({
			mcpByMachine: {
				...state.mcpByMachine,
				[machineId]: {
					status: "error",
					servers: existing?.servers ?? [],
					...(existing?.settingsPath !== undefined ? { settingsPath: existing.settingsPath } : {}),
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

/** Replaces the cached connector channel list for a machine after a list/mutation call. */
function applyConnectors(machineId: string, channels: ConnectorChannel[]): void {
	useAppStore.setState((state) => ({
		connectorsByMachine: {
			...state.connectorsByMachine,
			[machineId]: { status: "loaded", channels },
		},
	}));
}

async function loadConnectorsFor(
	machineId: string,
	force: boolean,
): Promise<ConnectorsState | undefined> {
	const existing = useAppStore.getState().connectorsByMachine[machineId];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing;
	}
	useAppStore.setState((state) => ({
		connectorsByMachine: {
			...state.connectorsByMachine,
			[machineId]: { status: "loading", channels: existing?.channels ?? [] },
		},
	}));
	try {
		const result = await getSocket().command<{ channels: ConnectorChannel[] }>(
			machineId,
			"connectors.channels",
			{},
		);
		useAppStore.setState((state) => ({
			connectorsByMachine: {
				...state.connectorsByMachine,
				[machineId]: { status: "loaded", channels: result.channels },
			},
		}));
		return useAppStore.getState().connectorsByMachine[machineId];
	} catch (error) {
		useAppStore.setState((state) => ({
			connectorsByMachine: {
				...state.connectorsByMachine,
				[machineId]: {
					status: "error",
					channels: existing?.channels ?? [],
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

async function loadProviderDetailFor(
	machineId: string,
	providerId: string,
	force: boolean,
): Promise<ProviderSettingsView | undefined> {
	const key = providerDetailKey(machineId, providerId);
	const existing = useAppStore.getState().providerDetails[key];
	if (!force && (existing?.status === "loading" || existing?.status === "loaded")) {
		return existing.provider;
	}
	useAppStore.setState((state) => ({
		providerDetails: {
			...state.providerDetails,
			[key]: {
				status: "loading",
				...(existing?.provider !== undefined ? { provider: existing.provider } : {}),
			},
		},
	}));
	try {
		const result = await getSocket().command<{ provider: ProviderSettingsView }>(
			machineId,
			"providers.detail",
			{ providerId },
		);
		useAppStore.setState((state) => ({
			providerDetails: {
				...state.providerDetails,
				[key]: { status: "loaded", provider: result.provider },
			},
		}));
		return result.provider;
	} catch (error) {
		useAppStore.setState((state) => ({
			providerDetails: {
				...state.providerDetails,
				[key]: {
					status: "error",
					...(existing?.provider !== undefined ? { provider: existing.provider } : {}),
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

async function loadAccountFor(machineId: string, force: boolean): Promise<AccountInfo | undefined> {
	const existing = useAppStore.getState().accountByMachine[machineId];
	if (!force && (existing?.status === "loading" || existing?.status === "loaded")) {
		return existing.account;
	}
	useAppStore.setState((state) => ({
		accountByMachine: {
			...state.accountByMachine,
			[machineId]: {
				status: "loading",
				...(existing?.account !== undefined ? { account: existing.account } : {}),
			},
		},
	}));
	try {
		const result = await getSocket().command<{ account: AccountInfo }>(
			machineId,
			"account.current",
			{},
		);
		useAppStore.setState((state) => ({
			accountByMachine: {
				...state.accountByMachine,
				[machineId]: { status: "loaded", account: result.account },
			},
		}));
		return result.account;
	} catch (error) {
		useAppStore.setState((state) => ({
			accountByMachine: {
				...state.accountByMachine,
				[machineId]: {
					status: "error",
					...(existing?.account !== undefined ? { account: existing.account } : {}),
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

async function loadRecommendedFor(machineId: string): Promise<RecommendedModels> {
	const result = await getSocket().command<{ recommended: RecommendedModels }>(
		machineId,
		"providers.recommended",
		{},
	);
	return result.recommended;
}

/** Stores one pull progress entry in the per-machine local-models cache. */
function setLocalPullProgress(machineId: string, progress: LocalPullProgress): void {
	const key = localPullKey(progress.runtime, progress.model);
	useAppStore.setState((state) => {
		const existing = state.localModelsByMachine[machineId];
		return {
			localModelsByMachine: {
				...state.localModelsByMachine,
				[machineId]: {
					status: existing?.status ?? "loading",
					...(existing?.statusView !== undefined ? { statusView: existing.statusView } : {}),
					...(existing?.error !== undefined ? { error: existing.error } : {}),
					pulls: { ...(existing?.pulls ?? {}), [key]: progress },
				},
			},
		};
	});
}

function applyLocalModelsStatus(machineId: string, statusView: LocalModelsStatusView): void {
	useAppStore.setState((state) => {
		const existing = state.localModelsByMachine[machineId];
		return {
			localModelsByMachine: {
				...state.localModelsByMachine,
				[machineId]: {
					status: "loaded",
					statusView,
					pulls: existing?.pulls ?? {},
				},
			},
		};
	});
}

async function loadLocalModelsFor(
	machineId: string,
	force: boolean,
): Promise<LocalModelsState | undefined> {
	const existing = useAppStore.getState().localModelsByMachine[machineId];
	if (!force && existing !== undefined && existing.status === "loaded") return existing;
	useAppStore.setState((state) => ({
		localModelsByMachine: {
			...state.localModelsByMachine,
			[machineId]: {
				status: "loading",
				...(existing?.statusView !== undefined ? { statusView: existing.statusView } : {}),
				...(existing?.error !== undefined ? { error: existing.error } : {}),
				pulls: existing?.pulls ?? {},
			},
		},
	}));
	try {
		const result = await getSocket().command<{ status: LocalModelsStatusView }>(
			machineId,
			"local.status",
			{},
		);
		applyLocalModelsStatus(machineId, result.status);
		return useAppStore.getState().localModelsByMachine[machineId];
	} catch (error) {
		useAppStore.setState((state) => ({
			localModelsByMachine: {
				...state.localModelsByMachine,
				[machineId]: {
					status: "error",
					...(existing?.statusView !== undefined ? { statusView: existing.statusView } : {}),
					pulls: existing?.pulls ?? {},
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

async function loadSchedulesFor(
	machineId: string,
	force: boolean,
): Promise<SchedulesState | undefined> {
	const existing = useAppStore.getState().schedulesByMachine[machineId];
	if (
		!force &&
		existing !== undefined &&
		(existing.status === "loading" || existing.status === "loaded")
	) {
		return existing;
	}
	useAppStore.setState((state) => ({
		schedulesByMachine: {
			...state.schedulesByMachine,
			[machineId]: {
				status: "loading",
				schedules: existing?.schedules ?? [],
				active: existing?.active ?? [],
				upcoming: existing?.upcoming ?? [],
			},
		},
	}));
	try {
		const [list, active, upcoming] = await Promise.all([
			getSocket().command<{ schedules: ScheduleView[] }>(machineId, "schedules.list", {
				limit: 100,
			}),
			getSocket().command<{ executions: ScheduleExecutionView[] }>(
				machineId,
				"schedules.active",
				{},
			),
			getSocket().command<{ runs: ScheduleUpcomingRun[] }>(machineId, "schedules.upcoming", {
				limit: 10,
			}),
		]);
		useAppStore.setState((state) => ({
			schedulesByMachine: {
				...state.schedulesByMachine,
				[machineId]: {
					status: "loaded",
					schedules: list.schedules,
					active: active.executions,
					upcoming: upcoming.runs,
				},
			},
		}));
		return useAppStore.getState().schedulesByMachine[machineId];
	} catch (error) {
		useAppStore.setState((state) => ({
			schedulesByMachine: {
				...state.schedulesByMachine,
				[machineId]: {
					status: "error",
					schedules: existing?.schedules ?? [],
					active: existing?.active ?? [],
					upcoming: existing?.upcoming ?? [],
					error: toMessage(error),
				},
			},
		}));
		return undefined;
	}
}

interface DeepLinkTarget {
	approvalId?: string;
	sessionId?: string;
	machineId?: string;
}

/** Reads `?approval=`, `?session=` and optional `?machine=` from the page URL. */
function readDeepLink(): DeepLinkTarget | undefined {
	if (typeof window === "undefined") return undefined;
	const params = new URLSearchParams(window.location.search);
	const approvalId = params.get("approval") ?? undefined;
	const sessionId = params.get("session") ?? undefined;
	const machineId = params.get("machine") ?? undefined;
	if (approvalId === undefined && sessionId === undefined) return undefined;
	return {
		...(approvalId !== undefined ? { approvalId } : {}),
		...(sessionId !== undefined ? { sessionId } : {}),
		...(machineId !== undefined ? { machineId } : {}),
	};
}

/** Removes deep-link query parameters so a reload doesn't re-open the notification target. */
function clearDeepLinkFromUrl(): void {
	if (typeof window === "undefined") return;
	const url = new URL(window.location.href);
	url.searchParams.delete("approval");
	url.searchParams.delete("session");
	url.searchParams.delete("machine");
	const search = url.searchParams.toString();
	window.history.replaceState(
		{},
		"",
		`${url.pathname}${search.length > 0 ? `?${search}` : ""}${url.hash}`,
	);
}

function waitForSocketOpen(timeoutMs = 8_000): Promise<boolean> {
	if (useAppStore.getState().socketStatus === "open") return Promise.resolve(true);
	return new Promise((resolve) => {
		let settled = false;
		let unsub = () => {};
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			unsub();
			resolve(value);
		};
		unsub = useAppStore.subscribe((state) => {
			if (state.socketStatus === "open") finish(true);
		});
		timer = setTimeout(() => finish(false), timeoutMs);
	});
}

/** Finds which machine owns a session by querying the online machines' session lists. */
async function findMachineForSession(sessionId: string): Promise<string | undefined> {
	const ordered = [...useAppStore.getState().machines].sort(
		(a, b) => Number(b.online) - Number(a.online),
	);
	for (const machine of ordered) {
		try {
			const result = await getSocket().command<{ sessions: SessionSummary[] }>(
				machine.id,
				"sessions.list",
				{ limit: 50 },
			);
			if (result.sessions.some((session) => session.sessionId === sessionId)) return machine.id;
		} catch {
			// Offline / unsupported machine: try the next one.
		}
	}
	return undefined;
}

/** Finds which machine has a pending approval (`approvals.pending` on each online agent). */
async function findMachineForApproval(
	approvalId: string,
): Promise<{ machineId: string; sessionId?: string } | undefined> {
	const ordered = [...useAppStore.getState().machines].sort(
		(a, b) => Number(b.online) - Number(a.online),
	);
	for (const machine of ordered) {
		try {
			const result = await getSocket().command<{ approvals: ApprovalRequestView[] }>(
				machine.id,
				"approvals.pending",
				{},
			);
			const approval = result.approvals.find((item) => item.approvalId === approvalId);
			if (approval) return { machineId: machine.id, sessionId: approval.sessionId };
		} catch {
			// Offline / unsupported machine: try the next one.
		}
	}
	return undefined;
}

function waitForApproval(approvalId: string, timeoutMs = 5_000): Promise<boolean> {
	const hasApproval = (state: AppState) =>
		state.approvals.some((approval) => approval.approvalId === approvalId);
	if (hasApproval(useAppStore.getState())) return Promise.resolve(true);
	return new Promise((resolve) => {
		let settled = false;
		let unsub = () => {};
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			unsub();
			resolve(value);
		};
		unsub = useAppStore.subscribe((state) => {
			if (hasApproval(state)) finish(true);
		});
		timer = setTimeout(() => finish(false), timeoutMs);
	});
}

/**
 * Opens the session/machine targeted by a notification deep link (`?approval=<id>&session=<id>`).
 * The relay re-sends pending approvals on subscribe; the matching approval is moved to the front
 * so the approval modal shows it immediately.
 */
async function applyDeepLink(): Promise<void> {
	const link = readDeepLink();
	if (!link) return;
	clearDeepLinkFromUrl();
	if (!(await waitForSocketOpen())) return;

	let machineId = link.machineId;
	let sessionId = link.sessionId;

	if (link.approvalId !== undefined) {
		if (machineId === undefined) {
			const found = await findMachineForApproval(link.approvalId);
			if (found) {
				machineId = found.machineId;
				if (sessionId === undefined) sessionId = found.sessionId;
			}
		}
	} else if (sessionId !== undefined && machineId === undefined) {
		machineId = await findMachineForSession(sessionId);
	}

	if (machineId === undefined) return;
	const actions = useAppStore.getState().actions;
	if (sessionId !== undefined) {
		await actions.selectSession(machineId, sessionId);
	} else {
		await actions.selectMachine(machineId);
	}

	if (link.approvalId !== undefined) {
		await waitForApproval(link.approvalId);
		const state = useAppStore.getState();
		const targetIndex = state.approvals.findIndex(
			(approval) => approval.approvalId === link.approvalId,
		);
		if (targetIndex > 0) {
			const approvals = [...state.approvals];
			const [match] = approvals.splice(targetIndex, 1);
			if (match) useAppStore.setState({ approvals: [match, ...approvals] });
		}
	}
}

async function connectAndLoad(): Promise<void> {
	const socket = getSocket();
	socket.connect();
	try {
		const { machines } = await api.listMachines();
		useAppStore.setState({ machines });
	} catch (error) {
		if (error instanceof HttpError && error.status === 401) {
			socket.disconnect();
			resetToAnon();
			return;
		}
	}
	void applyDeepLink();
}

async function doBoot(): Promise<void> {
	try {
		const me = await api.me();
		useAppStore.setState({ auth: { status: "authed", user: me.user } });
	} catch {
		useAppStore.setState({ auth: { status: "anon" } });
		return;
	}
	await connectAndLoad();
}

export const useAppStore = create<AppState>()((set, get) => ({
	auth: { status: "unknown" },
	socketStatus: "idle",
	appSettings: loadSettings(),
	machines: [],
	sessionsByMachine: {},
	chat: emptyChatState(),
	contextBySession: {},
	approvals: [],
	questions: [],
	toasts: [],
	catalogByMachine: {},
	commandsByMachineWorkspace: {},
	pluginCommandsByMachineWorkspace: {},
	settingsByMachineWorkspace: {},
	pluginsByMachine: {},
	mcpByMachine: {},
	connectorsByMachine: {},
	providerDetails: {},
	accountByMachine: {},
	localModelsByMachine: {},
	schedulesByMachine: {},
	searchStatusByMachine: {},
	composerFocusNonce: 0,
	actions: {
		boot: () => {
			if (!bootPromise) bootPromise = doBoot();
			return bootPromise;
		},

		login: async (username, password) => {
			const { user } = await api.login(username, password);
			set({ auth: { status: "authed", user } });
			await connectAndLoad();
		},

		logout: async () => {
			try {
				await api.logout();
			} catch {
				// Best effort: logging out locally must work even if the server is unreachable.
			}
			clearReconnectCheck();
			getSocket().disconnect();
			resetToAnon();
		},

		selectMachine: async (id) => {
			const previous = get().selectedMachineId;
			const socket = getSocket();
			if (previous !== undefined && previous !== id) {
				const activeSessionId = get().activeSessionId;
				if (activeSessionId !== undefined) socket.unsubscribe(previous, activeSessionId);
				socket.unsubscribe(previous);
			}
			set({ selectedMachineId: id, activeSessionId: undefined, chat: emptyChatState() });
			socket.subscribe(id);
			void loadPendingQuestions(id);
			await loadSessions(id);
		},

		refreshMachines: async () => {
			try {
				const { machines } = await api.listMachines();
				applyMachines(machines);
			} catch (error) {
				if (error instanceof HttpError && error.status === 401) {
					getSocket().disconnect();
					resetToAnon();
				}
				throw error;
			}
		},

		refreshSessions: (machineId) => loadSessions(machineId),

		searchSessions: async (machineId, query) => {
			const trimmed = query.trim();
			if (trimmed.length === 0) return [];
			useAppStore.setState((state) => ({
				searchStatusByMachine: { ...state.searchStatusByMachine, [machineId]: "loading" },
			}));
			try {
				const result = await getSocket().command<{ hits: SessionSearchHit[] }>(
					machineId,
					"sessions.search",
					{ query: trimmed, limit: 50 },
				);
				searchUnavailableMachines.delete(machineId);
				useAppStore.setState((state) => ({
					searchStatusByMachine: { ...state.searchStatusByMachine, [machineId]: "idle" },
				}));
				return result.hits;
			} catch (error) {
				useAppStore.setState((state) => ({
					searchStatusByMachine: { ...state.searchStatusByMachine, [machineId]: "error" },
				}));
				if (isSearchUnavailableError(error) && !searchUnavailableMachines.has(machineId)) {
					searchUnavailableMachines.add(machineId);
					addToast("warn", SEARCH_UNAVAILABLE_TOAST);
				}
				return [];
			}
		},

		selectSession: async (machineId, sessionId) => {
			const socket = getSocket();
			const before = get();
			if (before.selectedMachineId !== machineId) {
				if (before.selectedMachineId !== undefined && before.activeSessionId !== undefined) {
					socket.unsubscribe(before.selectedMachineId, before.activeSessionId);
				}
				set({ selectedMachineId: machineId });
				socket.subscribe(machineId);
				void loadSessions(machineId);
			} else if (before.activeSessionId !== undefined && before.activeSessionId !== sessionId) {
				socket.unsubscribe(machineId, before.activeSessionId);
			}

			const key = sessionKey(machineId, sessionId);
			lastSeqBySession.set(key, 0);
			hydrating = { machineId, sessionId, events: [] };
			set({
				selectedMachineId: machineId,
				activeSessionId: sessionId,
				chat: emptyChatState(),
			});
			void refreshContextFor(machineId, sessionId);

			let result: { messages: ChatMessage[] } | undefined;
			let hydrateError: string | undefined;
			try {
				result = await socket.command<{ messages: ChatMessage[] }>(machineId, "sessions.messages", {
					sessionId,
				});
			} catch (error) {
				hydrateError = toMessage(error);
			}
			const buffered =
				hydrating && hydrating.machineId === machineId && hydrating.sessionId === sessionId
					? hydrating.events
					: [];
			hydrating = undefined;
			const latest = get();
			if (latest.selectedMachineId !== machineId || latest.activeSessionId !== sessionId) return;

			if (!result) {
				set({
					chat: { ...emptyChatState(), lastError: hydrateError ?? "Failed to load session." },
				});
				socket.subscribe(machineId, sessionId);
				void refreshPendingPromptsFor(machineId, sessionId);
				return;
			}

			const { messages } = result;
			if (messages.length === 0) {
				// No persisted transcript: replay the relay's event buffer for this session.
				lastSeqBySession.set(key, 0);
				set({ chat: hydrate([]) });
				socket.subscribe(machineId, sessionId, { [sessionId]: 0 });
				void refreshPendingPromptsFor(machineId, sessionId);
				return;
			}

			let chat = hydrate(messages);
			let maxSeq = 0;
			for (const bufferedEvent of buffered) {
				chat = applyChatEvent(chat, bufferedEvent.event);
				if (bufferedEvent.seq > maxSeq) maxSeq = bufferedEvent.seq;
			}
			lastSeqBySession.set(key, maxSeq);
			set({ chat });
			socket.subscribe(machineId, sessionId);
			void loadPendingQuestions(machineId);
			void refreshPendingPromptsFor(machineId, sessionId);
		},

		newSession: () => {
			set({
				activeSessionId: undefined,
				chat: emptyChatState(),
				composerWorkspaceDraft: undefined,
				composerFocusNonce: get().composerFocusNonce + 1,
			});
		},

		newSessionInWorkspace: (workspaceRoot) => {
			set({
				activeSessionId: undefined,
				chat: emptyChatState(),
				composerWorkspaceDraft: workspaceRoot,
				composerFocusNonce: get().composerFocusNonce + 1,
			});
		},

		consumeComposerWorkspaceDraft: () => {
			if (get().composerWorkspaceDraft === undefined) return;
			set({ composerWorkspaceDraft: undefined });
		},

		send: async (mode, prompt, config) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const text = prompt.trim();
			if (!machineId) throw new Error("No machine selected.");
			if (text.length === 0) return;
			const socket = getSocket();
			const userMessage = createUserMessage(text, config.userImages);
			const delivery = config.delivery;

			if (state.activeSessionId !== undefined) {
				const sessionId = state.activeSessionId;
				let sessionsByMachine = patchSessionMode(
					state.sessionsByMachine,
					machineId,
					sessionId,
					mode,
				);
				if (config.autoApproveTools !== undefined) {
					sessionsByMachine =
						patchSessionAutoApprove(
							sessionsByMachine ?? state.sessionsByMachine,
							machineId,
							sessionId,
							config.autoApproveTools,
						) ?? sessionsByMachine;
				}
				if (config.enableTeams !== undefined || config.enableSubagents !== undefined) {
					sessionsByMachine =
						patchSessionAgentFlags(
							sessionsByMachine ?? state.sessionsByMachine,
							machineId,
							sessionId,
							{
								...(config.enableTeams !== undefined ? { enableTeams: config.enableTeams } : {}),
								...(config.enableSubagents !== undefined
									? { enableSubagents: config.enableSubagents }
									: {}),
							},
						) ?? sessionsByMachine;
				}
				const queued = delivery !== undefined;
				if (queued) {
					// A queued prompt lives in the pending-prompt strip until the hub submits it; it
					// must not be appended to the transcript mid-turn (it would split the streaming
					// assistant message). When submitted it arrives as a user message (message.upsert).
					if (state.chat.lastError !== undefined) {
						set({ chat: { ...state.chat, lastError: undefined } });
					}
					if (sessionsByMachine !== undefined) set({ sessionsByMachine });
				} else {
					set({
						chat: {
							...state.chat,
							messages: [...state.chat.messages, userMessage],
							streaming: true,
							lastError: undefined,
						},
						...(sessionsByMachine !== undefined ? { sessionsByMachine } : {}),
					});
				}
				const params: SendParams = {
					sessionId,
					prompt: text,
					mode,
					...(delivery !== undefined ? { delivery } : {}),
					...(config.autoApproveTools !== undefined
						? { autoApproveTools: config.autoApproveTools }
						: {}),
					...(config.enableTeams !== undefined ? { enableTeams: config.enableTeams } : {}),
					...(config.enableSubagents !== undefined
						? { enableSubagents: config.enableSubagents }
						: {}),
					...(config.userImages !== undefined && config.userImages.length > 0
						? { userImages: config.userImages }
						: {}),
					...(config.providerId !== undefined && config.providerId.length > 0
						? { providerId: config.providerId }
						: {}),
					...(config.modelId !== undefined && config.modelId.length > 0
						? { modelId: config.modelId }
						: {}),
					...(config.reasonLevel !== undefined ? { reasonLevel: config.reasonLevel } : {}),
				};
				try {
					await socket.command<{ accepted: true }>(machineId, "sessions.send", params);
				} catch (error) {
					const latest = get();
					const isActive =
						latest.selectedMachineId === machineId && latest.activeSessionId === sessionId;
					if (isActive) {
						set({
							chat: {
								...latest.chat,
								...(queued ? {} : { streaming: false }),
								lastError: toMessage(error),
							},
						});
					} else {
						addToast("error", toMessage(error));
					}
					throw error;
				}
				if (queued) {
					// Pull the authoritative queue snapshot. On an agent/hub without pending-prompt
					// support this returns undefined and warns once; the prompt still reached the hub.
					const prompts = await fetchPendingPrompts(machineId, sessionId);
					if (prompts !== undefined) applyPendingPromptsToActive(machineId, sessionId, prompts);
				}
				return;
			}

			const { delivery: _delivery, ...startConfig } = config;
			const params: StartSessionParams = { prompt: text, mode, ...startConfig };
			try {
				const result = await socket.command<{
					sessionId: string;
					pluginIssues?: SessionPluginIssue[];
				}>(machineId, "sessions.create", params);
				lastSeqBySession.set(sessionKey(machineId, result.sessionId), 0);
				for (const issue of result.pluginIssues ?? []) {
					addToast("warn", `Plugin ${issue.plugin} is unavailable: ${issue.reason}`);
				}
				void loadSessions(machineId);
				// The user may have opened another session (or machine) while the session was being
				// created; don't yank them back — the new session still appears in the session list.
				const latest = get();
				if (latest.selectedMachineId !== machineId || latest.activeSessionId !== undefined) {
					return;
				}
				set({
					activeSessionId: result.sessionId,
					chat: { ...emptyChatState(), messages: [userMessage], streaming: true },
				});
				// Replay the relay buffer from 0: the first events of the turn (e.g. the opening
				// reasoning chunk) can arrive before the `sessions.create` reply and were dropped
				// while `activeSessionId` was still unset.
				socket.subscribe(machineId, result.sessionId, { [result.sessionId]: 0 });
			} catch (error) {
				set({ chat: { ...get().chat, lastError: toMessage(error) } });
				throw error;
			}
		},

		refreshPendingPrompts: async (targetSessionId) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const sessionId = targetSessionId ?? state.activeSessionId;
			if (machineId === undefined || sessionId === undefined) return;
			await refreshPendingPromptsFor(machineId, sessionId);
		},

		steerPendingPrompt: async (sessionId, promptId) => {
			const machineId = get().selectedMachineId;
			if (machineId === undefined) return;
			try {
				const result = await getSocket().command<{ prompts: PendingPromptView[] }>(
					machineId,
					"sessions.steerPendingPrompt",
					{ sessionId, ...(promptId !== undefined ? { promptId } : {}) },
				);
				applyPendingPromptsToActive(machineId, sessionId, result.prompts);
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
		},

		updatePendingPrompt: async (sessionId, promptId, updates) => {
			const machineId = get().selectedMachineId;
			if (machineId === undefined) return;
			try {
				const result = await getSocket().command<{ prompts: PendingPromptView[] }>(
					machineId,
					"sessions.updatePendingPrompt",
					{
						sessionId,
						promptId,
						...(updates.prompt !== undefined ? { prompt: updates.prompt } : {}),
						...(updates.mode !== undefined ? { mode: updates.mode } : {}),
						...(updates.delivery !== undefined ? { delivery: updates.delivery } : {}),
					},
				);
				applyPendingPromptsToActive(machineId, sessionId, result.prompts);
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
		},

		removePendingPrompt: async (sessionId, promptId) => {
			const machineId = get().selectedMachineId;
			if (machineId === undefined) return;
			try {
				const result = await getSocket().command<{ prompts: PendingPromptView[] }>(
					machineId,
					"sessions.removePendingPrompt",
					{ sessionId, promptId },
				);
				applyPendingPromptsToActive(machineId, sessionId, result.prompts);
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
		},

		abort: async (targetSessionId) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const sessionId = targetSessionId ?? state.activeSessionId;
			if (!machineId || !sessionId) return;
			const isActive = sessionId === state.activeSessionId;
			try {
				await getSocket().command(machineId, "sessions.abort", {
					sessionId,
				});
				if (!isActive) addToast("info", "Aborted the running turn.");
				void refreshPendingPromptsFor(machineId, sessionId);
			} catch (error) {
				if (isActive) set({ chat: { ...get().chat, lastError: toMessage(error) } });
				else addToast("error", toMessage(error));
			}
		},

		stopSession: async (targetSessionId) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const sessionId = targetSessionId ?? state.activeSessionId;
			if (!machineId || !sessionId) return;
			const isActive = sessionId === state.activeSessionId;
			try {
				await getSocket().command(machineId, "sessions.stop", {
					sessionId,
				});
				if (isActive) set({ chat: { ...get().chat, streaming: false } });
				else addToast("info", "Session stopped.");
				void refreshPendingPromptsFor(machineId, sessionId);
			} catch (error) {
				if (isActive) set({ chat: { ...get().chat, lastError: toMessage(error) } });
				else addToast("error", toMessage(error));
			}
		},

		refreshContext: async (targetSessionId) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const sessionId = targetSessionId ?? state.activeSessionId;
			if (machineId === undefined || sessionId === undefined) return;
			await refreshContextFor(machineId, sessionId);
		},

		setSessionCompaction: async (sessionId, settings) => {
			const machineId = get().selectedMachineId;
			if (machineId === undefined) return;
			try {
				await getSocket().command<{ ok: true }>(machineId, "sessions.setCompaction", {
					sessionId,
					...(settings.enabled !== undefined ? { enabled: settings.enabled } : {}),
					...(settings.strategy !== undefined ? { strategy: settings.strategy } : {}),
				});
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
			// Mirror the persisted settings onto the session summary so the select reflects them
			// before the next `sessions.list` refresh.
			const sessions = get().sessionsByMachine[machineId];
			const index = sessions?.findIndex((session) => session.sessionId === sessionId) ?? -1;
			const current = sessions !== undefined && index >= 0 ? sessions[index] : undefined;
			if (sessions !== undefined && current !== undefined) {
				const compaction: CompactionSettings = { ...(current.compaction ?? {}) };
				if (settings.enabled !== undefined) compaction.enabled = settings.enabled;
				if (settings.strategy !== undefined) compaction.strategy = settings.strategy;
				const patched = [...sessions];
				patched[index] = { ...current, compaction };
				set({
					sessionsByMachine: { ...get().sessionsByMachine, [machineId]: patched },
				});
			}
		},

		takeOverSession: async (targetSessionId) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const sessionId = targetSessionId ?? state.activeSessionId;
			if (machineId === undefined || sessionId === undefined) return;
			const isActive = sessionId === state.activeSessionId;
			try {
				await getSocket().command<{ ok: true }>(machineId, "sessions.takeOver", { sessionId });
				addToast("info", "Session taken over by the Cline hub — new turns stream live.");
				void loadSessions(machineId);
			} catch (error) {
				if (isActive) set({ chat: { ...get().chat, lastError: toMessage(error) } });
				else addToast("error", toMessage(error));
			}
		},

		renameSession: async (sessionId, title) => {
			const state = get();
			const machineId = state.selectedMachineId;
			if (!machineId) throw new Error("No machine selected.");
			const trimmed = title.trim();
			if (trimmed.length === 0) throw new Error("A session title cannot be empty.");
			await getSocket().command(machineId, "sessions.updateMetadata", {
				sessionId,
				metadata: { title: trimmed },
			});
			await loadSessions(machineId);
		},

		forkSession: async (sessionId, upToMessageId) => {
			const machineId = get().selectedMachineId;
			if (!machineId) throw new Error("No machine selected.");
			const result = await getSocket().command<{ sessionId: string }>(machineId, "sessions.fork", {
				sessionId,
				...(upToMessageId !== undefined ? { upToMessageId } : {}),
			});
			await loadSessions(machineId);
			await get().actions.selectSession(machineId, result.sessionId);
			addToast(
				"info",
				upToMessageId !== undefined
					? "Forked session from the selected message."
					: "Forked session.",
			);
			return result.sessionId;
		},

		updateSession: async (sessionId, fields) => {
			const machineId = get().selectedMachineId;
			if (!machineId) throw new Error("No machine selected.");
			await getSocket().command(machineId, "sessions.update", {
				sessionId,
				...(fields.title !== undefined ? { title: fields.title } : {}),
				...(fields.prompt !== undefined ? { prompt: fields.prompt } : {}),
				...(fields.metadata !== undefined ? { metadata: fields.metadata } : {}),
			});
			await loadSessions(machineId);
		},

		fetchSessionMessages: async (sessionId) => {
			const machineId = get().selectedMachineId;
			if (!machineId) throw new Error("No machine selected.");
			const result = await getSocket().command<{ messages: ChatMessage[] }>(
				machineId,
				"sessions.messages",
				{ sessionId },
			);
			return result.messages;
		},

		fetchSessionDetails: async (sessionId) => {
			const machineId = get().selectedMachineId;
			if (!machineId) throw new Error("No machine selected.");
			const result = await getSocket().command<{ session?: SessionSummary }>(
				machineId,
				"sessions.get",
				{ sessionId },
			);
			return result.session;
		},

		deleteSession: async (sessionId) => {
			const state = get();
			const machineId = state.selectedMachineId;
			if (!machineId) throw new Error("No machine selected.");
			await getSocket().command(machineId, "sessions.delete", { sessionId });
			const latest = get();
			if (latest.selectedMachineId === machineId && latest.activeSessionId === sessionId) {
				set({ activeSessionId: undefined, chat: emptyChatState() });
			}
			getSocket().unsubscribe(machineId, sessionId);
			lastSeqBySession.delete(sessionKey(machineId, sessionId));
			await loadSessions(machineId);
		},

		compareCheckpoint: async (sessionId, runCount) => {
			const machineId = get().selectedMachineId;
			if (machineId === undefined) throw new Error("No machine selected.");
			return getSocket().command<AgentRpcResult<"sessions.compareCheckpoint">>(
				machineId,
				"sessions.compareCheckpoint",
				{ sessionId, runCount },
			);
		},

		restoreCheckpoint: async (sessionId, runCount, restore) => {
			const machineId = get().selectedMachineId;
			if (machineId === undefined) throw new Error("No machine selected.");
			const socket = getSocket();
			const result = await socket.command<AgentRpcResult<"sessions.restoreCheckpoint">>(
				machineId,
				"sessions.restoreCheckpoint",
				{ sessionId, runCount, restore },
			);
			const targetSessionId = result.sessionId ?? sessionId;
			const forked = targetSessionId !== sessionId;
			if (forked) {
				// Task restores fork: switch to the new session and reload its messages.
				await get().actions.selectSession(machineId, targetSessionId);
			} else {
				// Re-read the transcript so a message restore (and cleared streaming state) show up.
				let messages = result.messages;
				try {
					const reloaded = await socket.command<{ messages: ChatMessage[] }>(
						machineId,
						"sessions.messages",
						{ sessionId },
					);
					messages = reloaded.messages;
				} catch {
					// Fall back to the messages returned by the restore call (if any).
				}
				const latest = get();
				if (latest.selectedMachineId === machineId && latest.activeSessionId === sessionId) {
					set({
						chat:
							messages !== undefined
								? hydrate(messages)
								: { ...latest.chat, streaming: false, streamingContent: false },
					});
				}
			}
			await loadSessions(machineId);
			const parts: string[] = [];
			if (restore.workspace === true) parts.push("files");
			if (restore.messages === true) parts.push("task");
			const what = parts.length > 0 ? parts.join(" & ") : "checkpoint";
			addToast(
				"info",
				forked
					? `Restored ${what} from checkpoint #${runCount} into a new session.`
					: `Restored ${what} from checkpoint #${runCount}.`,
			);
			return result;
		},

		respondApproval: async (approvalId, approved, reason) => {
			const approval = get().approvals.find((item) => item.approvalId === approvalId);
			if (!approval) return;
			getSocket().respondApproval(approval.machineId, approvalId, approved, reason);
			set({
				approvals: get().approvals.filter((item) => item.approvalId !== approvalId),
			});
		},

		respondQuestion: async (questionId, answer) => {
			const question = get().questions.find((item) => item.questionId === questionId);
			if (!question) return;
			getSocket().respondQuestion(question.machineId, questionId, answer);
			set({
				questions: get().questions.filter((item) => item.questionId !== questionId),
			});
		},

		loadCatalog: (machineId, force = false) => loadCatalogFor(machineId, force),

		loadModels: async (machineId, providerId) => {
			const result = await getSocket().command<{ models: ProviderModelView[] }>(
				machineId,
				"providers.models",
				{ providerId },
			);
			return result.models;
		},

		loadProviderDetail: (machineId, providerId, force) =>
			loadProviderDetailFor(machineId, providerId, force === true),

		saveProviderSettings: async (machineId, providerId, settings) => {
			const result = await getSocket().command<{ saved: boolean; enabled: boolean }>(
				machineId,
				"providers.saveSettings",
				{ providerId, settings },
			);
			await Promise.all([
				loadProviderDetailFor(machineId, providerId, true),
				loadCatalogFor(machineId, true),
			]);
			return result;
		},

		addProvider: async (machineId, providerId) => {
			const result = await getSocket().command<{ providerId: string; modelsCount: number }>(
				machineId,
				"providers.add",
				{ providerId },
			);
			await loadCatalogFor(machineId, true);
			return result;
		},

		updateProviderModels: async (machineId, providerId, models) => {
			const result = await getSocket().command<{ providerId: string; modelsCount: number }>(
				machineId,
				"providers.updateModels",
				{ providerId, models },
			);
			await loadCatalogFor(machineId, true);
			return result;
		},

		loadRecommendedModels: (machineId) => loadRecommendedFor(machineId),

		loadAccount: (machineId, force) => loadAccountFor(machineId, force === true),

		loadLocalModels: (machineId, force) => loadLocalModelsFor(machineId, force === true),

		pullLocalModel: async (machineId, runtime, model) => {
			const result = await getSocket().command<{ progress: LocalPullProgress }>(
				machineId,
				"local.pull",
				{ runtime, model },
			);
			setLocalPullProgress(machineId, result.progress);
			return result.progress;
		},

		pollLocalPull: async (machineId, runtime, model) => {
			const result = await getSocket().command<{ progress: LocalPullProgress }>(
				machineId,
				"local.pullProgress",
				{ runtime, model },
			);
			setLocalPullProgress(machineId, result.progress);
			if (result.progress.status !== "downloading") {
				await loadLocalModelsFor(machineId, true);
			}
			return result.progress;
		},

		cancelLocalPull: async (machineId, runtime, model) => {
			const result = await getSocket().command<{ ok: boolean; error?: string }>(
				machineId,
				"local.cancelPull",
				{ runtime, model },
			);
			const progress: LocalPullProgress = {
				runtime,
				model,
				status: "error",
				error: result.error ?? "Download cancelled.",
			};
			setLocalPullProgress(machineId, progress);
			return progress;
		},

		loadLocalModel: async (machineId, runtime, model, contextLength) => {
			const result = await getSocket().command<{ ok: boolean; error?: string }>(
				machineId,
				"local.load",
				{
					runtime,
					model,
					...(contextLength !== undefined && contextLength > 0 ? { contextLength } : {}),
				},
				{ timeoutMs: 125_000 },
			);
			if (result.ok) await loadLocalModelsFor(machineId, true);
			return result;
		},

		unloadLocalModel: async (machineId, runtime, model) => {
			const result = await getSocket().command<{ ok: boolean; error?: string }>(
				machineId,
				"local.unload",
				{ runtime, model },
			);
			if (result.ok) await loadLocalModelsFor(machineId, true);
			return result;
		},

		deleteLocalModel: async (machineId, runtime, model) => {
			const result = await getSocket().command<{ ok: boolean; error?: string }>(
				machineId,
				"local.delete",
				{ runtime, model },
				{ timeoutMs: 65_000 },
			);
			if (result.ok) await loadLocalModelsFor(machineId, true);
			return result;
		},

		setLocalModelServer: async (machineId, runtime, serverUrl, apiKey) => {
			const url = serverUrl?.trim();
			const key = apiKey?.trim();
			const result = await getSocket().command<{ ok: boolean; error?: string }>(
				machineId,
				"local.setServer",
				{
					runtime,
					...(url !== undefined && url.length > 0 ? { serverUrl: url } : {}),
					...(key !== undefined && key.length > 0 ? { apiKey: key } : {}),
				},
			);
			if (result.ok) {
				await Promise.all([loadLocalModelsFor(machineId, true), loadCatalogFor(machineId, true)]);
			}
			return result;
		},

		selectComposerModel: (machineId, providerId, modelId) => {
			set({ composerModelDraft: { machineId, providerId, modelId } });
		},

		consumeComposerModelDraft: () => {
			if (get().composerModelDraft === undefined) return;
			set({ composerModelDraft: undefined });
		},

		searchWorkspaceFiles: async (machineId, workspaceRoot, query) => {
			const result = await getSocket().command<{ files: string[] }>(machineId, "workspace.files", {
				...(workspaceRoot !== undefined && workspaceRoot.length > 0 ? { workspaceRoot } : {}),
				query,
				limit: 50,
			});
			return result.files;
		},

		listWorkspaceDirs: (machineId, path) =>
			getSocket().command<WorkspaceDirsResult>(machineId, "workspace.dirs", {
				...(path !== undefined && path.length > 0 ? { path } : {}),
			}),

		createWorktree: (machineId, workspaceRoot, name) =>
			getSocket().command<{ path: string; baseCommit?: string }>(
				machineId,
				"workspace.createWorktree",
				{
					workspaceRoot,
					...(name !== undefined && name.trim().length > 0 ? { name: name.trim() } : {}),
				},
				{ timeoutMs: 35_000 },
			),

		removeWorktree: async (machineId, workspaceRoot, path, force) => {
			try {
				await getSocket().command<{ ok: true }>(
					machineId,
					"workspace.removeWorktree",
					{
						workspaceRoot,
						path,
						...(force === true ? { force: true } : {}),
					},
					{ timeoutMs: 35_000 },
				);
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
		},

		loadWorkspaceCommands: (machineId, workspaceRoot) =>
			loadWorkspaceCommandsFor(machineId, workspaceRoot, false),

		loadSettings: (machineId, workspaceRoot, force) =>
			loadSettingsFor(machineId, workspaceRoot, force === true),

		toggleSetting: (machineId, workspaceRoot, input) =>
			toggleSettingFor(machineId, workspaceRoot, input),

		createSetting: (machineId, workspaceRoot, input) =>
			createSettingFor(machineId, workspaceRoot, input),

		loadPluginCommands: (machineId, workspaceRoot, force) =>
			loadPluginCommandsFor(machineId, workspaceRoot, force === true),

		runPluginCommand: async (machineId, workspaceRoot, input) => {
			try {
				return await getSocket().command<PluginCommandResult>(
					machineId,
					"plugins.runCommand",
					{
						...(workspaceRoot !== undefined && workspaceRoot.length > 0 ? { workspaceRoot } : {}),
						...(input.sessionId !== undefined && input.sessionId.length > 0
							? { sessionId: input.sessionId }
							: {}),
						prompt: input.prompt,
					},
					{ timeoutMs: 65_000 },
				);
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
		},

		loadPlugins: (machineId, force) => loadPluginsFor(machineId, force === true),

		reloadPlugins: async (machineId, name) => {
			try {
				const result = await getSocket().command<{ plugins: PluginStatusView[] }>(
					machineId,
					"plugins.reload",
					name !== undefined && name.length > 0 ? { name } : {},
					{ timeoutMs: 65_000 },
				);
				applyPlugins(machineId, result.plugins);
				useAppStore.setState((state) => invalidateCommandCachesFor(state, machineId));
				return result.plugins;
			} catch (error) {
				addToast("error", toMessage(error));
				throw error;
			}
		},

		loadMcp: (machineId, force) => loadMcpFor(machineId, force === true),

		upsertMcp: async (machineId, input) => {
			const result = await getSocket().command<{ servers: McpServerView[] }>(
				machineId,
				"mcp.upsert",
				{ server: input },
			);
			applyMcpServers(machineId, result.servers);
			return result.servers;
		},

		setMcpDisabled: async (machineId, name, disabled) => {
			const result = await getSocket().command<{ servers: McpServerView[] }>(
				machineId,
				"mcp.setDisabled",
				{ name, disabled },
			);
			applyMcpServers(machineId, result.servers);
			return result.servers;
		},

		deleteMcp: async (machineId, name) => {
			const result = await getSocket().command<{ servers: McpServerView[] }>(
				machineId,
				"mcp.delete",
				{ name },
			);
			applyMcpServers(machineId, result.servers);
			return result.servers;
		},

		inspectMcp: async (machineId, name) => {
			const result = await getSocket().command<{ inspection: unknown }>(
				machineId,
				"mcp.inspect",
				{ name },
				{ timeoutMs: 65_000 },
			);
			return result.inspection;
		},

		installMcp: async (machineId, args) => {
			const result = await getSocket().command<{
				name: string;
				transport: McpServerTransportView;
				warnings: string[];
			}>(machineId, "mcp.install", { args }, { timeoutMs: 65_000 });
			await loadMcpFor(machineId, true);
			return result;
		},

		startMcpOAuth: (machineId, name) =>
			getSocket().command<{ loginId: string; url?: string }>(machineId, "mcp.oauthStart", {
				name,
			}),

		pollMcpOAuth: (machineId, loginId) =>
			getSocket().command<{ snapshot: unknown; done: boolean }>(machineId, "mcp.oauthNext", {
				loginId,
			}),

		cancelMcpOAuth: (machineId, loginId) =>
			getSocket().command<{ cancelled: boolean }>(machineId, "mcp.oauthCancel", { loginId }),

		loadConnectors: (machineId, force) => loadConnectorsFor(machineId, force === true),

		configureConnector: async (machineId, channel, config) => {
			const result = await getSocket().command<{ channels: ConnectorChannel[] }>(
				machineId,
				"connectors.configure",
				{ channel, config },
			);
			applyConnectors(machineId, result.channels);
			return result.channels;
		},

		deleteConnectorConfig: async (machineId, channel) => {
			const result = await getSocket().command<{ channels: ConnectorChannel[] }>(
				machineId,
				"connectors.delete",
				{ channel },
			);
			applyConnectors(machineId, result.channels);
			return result.channels;
		},

		startConnector: async (machineId, channel) => {
			const result = await getSocket().command<{
				result: ConnectorStartResult;
				channels: ConnectorChannel[];
			}>(machineId, "connectors.start", { channel }, { timeoutMs: 65_000 });
			applyConnectors(machineId, result.channels);
			return result;
		},

		stopConnector: async (machineId, channel) => {
			const result = await getSocket().command<{ channels: ConnectorChannel[] }>(
				machineId,
				"connectors.stop",
				{ channel },
			);
			applyConnectors(machineId, result.channels);
			return result.channels;
		},

		loadSchedules: (machineId, force) => loadSchedulesFor(machineId, force === true),

		createSchedule: async (machineId, input) => {
			const result = await getSocket().command<{ schedule: ScheduleView }>(
				machineId,
				"schedules.create",
				{ input },
			);
			await loadSchedulesFor(machineId, true);
			return result.schedule;
		},

		updateSchedule: async (machineId, scheduleId, input) => {
			const result = await getSocket().command<{ schedule: ScheduleView }>(
				machineId,
				"schedules.update",
				{ scheduleId, input },
			);
			await loadSchedulesFor(machineId, true);
			return result.schedule;
		},

		deleteSchedule: async (machineId, scheduleId) => {
			const result = await getSocket().command<{ deleted: boolean }>(
				machineId,
				"schedules.delete",
				{ scheduleId },
			);
			await loadSchedulesFor(machineId, true);
			return result.deleted;
		},

		setScheduleEnabled: async (machineId, scheduleId, enabled) => {
			const result = await getSocket().command<{ schedule: ScheduleView }>(
				machineId,
				"schedules.setEnabled",
				{ scheduleId, enabled },
			);
			await loadSchedulesFor(machineId, true);
			return result.schedule;
		},

		triggerSchedule: async (machineId, scheduleId) => {
			const result = await getSocket().command<{ execution?: ScheduleExecutionView }>(
				machineId,
				"schedules.trigger",
				{ scheduleId },
				{ timeoutMs: 35_000 },
			);
			await loadSchedulesFor(machineId, true);
			return result.execution;
		},

		loadScheduleExecutions: async (machineId, scheduleId, limit) => {
			const result = await getSocket().command<{ executions: ScheduleExecutionView[] }>(
				machineId,
				"schedules.executions",
				{
					scheduleId,
					...(limit !== undefined ? { limit } : {}),
				},
			);
			return result.executions;
		},

		loadScheduleStats: async (machineId, scheduleId) => {
			const result = await getSocket().command<{ stats: ScheduleStats }>(
				machineId,
				"schedules.stats",
				{ scheduleId },
			);
			return result.stats;
		},

		updateSettings: (patch) => {
			set({ appSettings: saveSettings({ ...get().appSettings, ...patch }) });
		},

		resetSettings: () => {
			set({ appSettings: saveSettings({ ...DEFAULT_SETTINGS }) });
		},

		pushToast: (level, text) => addToast(level, text),

		dismissToast: (id) => {
			set({ toasts: get().toasts.filter((toast) => toast.id !== id) });
		},

		clearError: () => {
			const chat = get().chat;
			if (chat.lastError === undefined) return;
			set({ chat: { ...chat, lastError: undefined } });
		},
	},
}));
