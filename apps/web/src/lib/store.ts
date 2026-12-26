import type {
	ApprovalRequestView,
	ChatEvent,
	ChatMessage,
	MachineView,
	ProviderCatalogDefaults,
	ProviderCatalogItem,
	ProviderModelView,
	SendParams,
	ServerToBrowserFrame,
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

/** Everything `sessions.create` needs besides `prompt` and `mode`. */
export type SendConfig = Omit<StartSessionParams, "prompt" | "mode">;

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

/** Cache key for {@link AppState.commandsByMachineWorkspace}. */
export function workspaceCommandsKey(machineId: string, workspaceRoot: string | undefined): string {
	return `${machineId}\u0000${workspaceRoot ?? ""}`;
}

export interface AppActions {
	boot(): Promise<void>;
	login(password: string): Promise<void>;
	logout(): Promise<void>;
	selectMachine(id: string): Promise<void>;
	refreshMachines(): Promise<void>;
	refreshSessions(machineId: string): Promise<void>;
	selectSession(machineId: string, sessionId: string): Promise<void>;
	newSession(): void;
	send(mode: SendMode, prompt: string, config: SendConfig): Promise<void>;
	abort(): Promise<void>;
	stopSession(): Promise<void>;
	takeOverSession(): Promise<void>;
	deleteSession(sessionId: string): Promise<void>;
	respondApproval(approvalId: string, approved: boolean, reason?: string): Promise<void>;
	loadCatalog(machineId: string, force?: boolean): Promise<void>;
	loadModels(machineId: string, providerId: string): Promise<ProviderModelView[]>;
	/** `@` mention autocomplete: workspace files filtered by `query`. */
	searchWorkspaceFiles(
		machineId: string,
		workspaceRoot: string | undefined,
		query: string,
	): Promise<string[]>;
	/** Folder picker: lists subdirectories of `path` on the agent machine. */
	listWorkspaceDirs(machineId: string, path?: string): Promise<WorkspaceDirsResult>;
	/** `/` command palette: workspace skills/workflows (cached per machine + workspace). */
	loadWorkspaceCommands(
		machineId: string,
		workspaceRoot: string | undefined,
	): Promise<WorkspaceCommandView[]>;
	pushToast(level: ToastLevel, text: string): void;
	dismissToast(id: string): void;
	clearError(): void;
}

export interface AppState {
	auth: { status: "unknown" | "authed" | "anon"; user?: { name: string } };
	socketStatus: SocketStatus;
	machines: MachineView[];
	selectedMachineId?: string;
	sessionsByMachine: Record<string, SessionSummary[]>;
	activeSessionId?: string;
	chat: ChatState;
	approvals: PendingApproval[];
	toasts: Toast[];
	catalogByMachine: Record<string, ProviderCatalogState>;
	commandsByMachineWorkspace: Record<string, WorkspaceCommandsState>;
	/** Incremented by `newSession()` so the composer can grab focus. */
	composerFocusNonce: number;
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

function getSocket(): BrowserSocket {
	if (!socketInstance) {
		socketInstance = new BrowserSocket({ onFrame: handleFrame, onStatus: handleSocketStatus });
	}
	return socketInstance;
}

function toMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function createUserMessage(text: string): ChatMessage {
	localMessageCounter += 1;
	return {
		id: `local_${Date.now().toString(36)}_${localMessageCounter}`,
		role: "user",
		text,
		createdAt: Date.now(),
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
		approvals: [],
		toasts: [],
		catalogByMachine: {},
		commandsByMachineWorkspace: {},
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
		}
	}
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
	machines: [],
	sessionsByMachine: {},
	chat: emptyChatState(),
	approvals: [],
	toasts: [],
	catalogByMachine: {},
	commandsByMachineWorkspace: {},
	composerFocusNonce: 0,
	actions: {
		boot: () => {
			if (!bootPromise) bootPromise = doBoot();
			return bootPromise;
		},

		login: async (password) => {
			const { user } = await api.login(password);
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
				return;
			}

			const { messages } = result;
			if (messages.length === 0) {
				// No persisted transcript: replay the relay's event buffer for this session.
				lastSeqBySession.set(key, 0);
				set({ chat: hydrate([]) });
				socket.subscribe(machineId, sessionId, { [sessionId]: 0 });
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
		},

		newSession: () => {
			set({
				activeSessionId: undefined,
				chat: emptyChatState(),
				composerFocusNonce: get().composerFocusNonce + 1,
			});
		},

		send: async (mode, prompt, config) => {
			const state = get();
			const machineId = state.selectedMachineId;
			const text = prompt.trim();
			if (!machineId) throw new Error("No machine selected.");
			if (text.length === 0) return;
			const socket = getSocket();
			const userMessage = createUserMessage(text);

			if (state.activeSessionId !== undefined) {
				const sessionId = state.activeSessionId;
				const sessionsByMachine = patchSessionMode(
					state.sessionsByMachine,
					machineId,
					sessionId,
					mode,
				);
				set({
					chat: {
						...state.chat,
						messages: [...state.chat.messages, userMessage],
						streaming: true,
						lastError: undefined,
					},
					...(sessionsByMachine !== undefined ? { sessionsByMachine } : {}),
				});
				const params: SendParams = {
					sessionId,
					prompt: text,
					mode,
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
					set({ chat: { ...get().chat, streaming: false, lastError: toMessage(error) } });
					throw error;
				}
				return;
			}

			const params: StartSessionParams = { prompt: text, mode, ...config };
			try {
				const result = await socket.command<{ sessionId: string }>(
					machineId,
					"sessions.create",
					params,
				);
				lastSeqBySession.set(sessionKey(machineId, result.sessionId), 0);
				set({
					activeSessionId: result.sessionId,
					chat: { messages: [userMessage], streaming: true },
				});
				// Replay the relay buffer from 0: the first events of the turn (e.g. the opening
				// reasoning chunk) can arrive before the `sessions.create` reply and were dropped
				// while `activeSessionId` was still unset.
				socket.subscribe(machineId, result.sessionId, { [result.sessionId]: 0 });
				void loadSessions(machineId);
			} catch (error) {
				set({ chat: { ...get().chat, lastError: toMessage(error) } });
				throw error;
			}
		},

		abort: async () => {
			const state = get();
			if (!state.selectedMachineId || !state.activeSessionId) return;
			try {
				await getSocket().command(state.selectedMachineId, "sessions.abort", {
					sessionId: state.activeSessionId,
				});
			} catch (error) {
				set({ chat: { ...get().chat, lastError: toMessage(error) } });
			}
		},

		stopSession: async () => {
			const state = get();
			if (!state.selectedMachineId || !state.activeSessionId) return;
			try {
				await getSocket().command(state.selectedMachineId, "sessions.stop", {
					sessionId: state.activeSessionId,
				});
				set({ chat: { ...get().chat, streaming: false } });
			} catch (error) {
				set({ chat: { ...get().chat, lastError: toMessage(error) } });
			}
		},

		takeOverSession: async () => {
			const state = get();
			const machineId = state.selectedMachineId;
			const sessionId = state.activeSessionId;
			if (machineId === undefined || sessionId === undefined) return;
			try {
				await getSocket().command<{ ok: true }>(machineId, "sessions.takeOver", { sessionId });
				addToast("info", "Session taken over by the Cline hub — new turns stream live.");
				void loadSessions(machineId);
			} catch (error) {
				set({ chat: { ...get().chat, lastError: toMessage(error) } });
			}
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

		respondApproval: async (approvalId, approved, reason) => {
			const approval = get().approvals.find((item) => item.approvalId === approvalId);
			if (!approval) return;
			getSocket().respondApproval(approval.machineId, approvalId, approved, reason);
			set({
				approvals: get().approvals.filter((item) => item.approvalId !== approvalId),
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

		loadWorkspaceCommands: (machineId, workspaceRoot) =>
			loadWorkspaceCommandsFor(machineId, workspaceRoot, false),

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
