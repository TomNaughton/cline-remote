import type {
	CompactionSettings,
	PluginCommandView,
	ProviderModelView,
	ReasonLevel,
	SessionSummary,
	WorkspaceCommandView,
} from "@cline-remote/protocol";
import {
	type ClipboardEvent,
	type DragEvent,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	fileToDataUrl,
	IMAGE_ACCEPT_ATTRIBUTE,
	imageDataUrlSize,
	isImageFile,
	MAX_IMAGE_DATA_URL_LENGTH,
	MAX_IMAGES_PER_MESSAGE,
	MAX_TOTAL_IMAGE_DATA_URL_LENGTH,
	validateImageFiles,
} from "../lib/attachments";
import {
	applySelectionPreference,
	autoApproveForSession,
	resolveActiveSessionSelection,
	resolveNewSessionSelection,
} from "../lib/composer-selection";
import {
	applyCompletion,
	type CompletionToken,
	filterSlashCompletions,
	findMentionQuery,
	findSlashQuery,
	mergeSlashCompletions,
	type SlashCompletion,
} from "../lib/mention";
import { can } from "../lib/roles";
import { workspaceLabels, workspacePickerOptions } from "../lib/session-groups";
import {
	loadSessionOptions,
	preferenceForMode,
	type SessionOptions,
	saveSessionOptions,
} from "../lib/session-options";
import type { CompactionChoice } from "../lib/settings";
import { contextKey, type SendConfig, useAppStore, workspaceCommandsKey } from "../lib/store";
import { useCoarsePointer } from "../lib/use-coarse-pointer";
import { pathBasename } from "../lib/workspace-browse";
import { ContextMeter } from "./ContextMeter";
import { WorkspaceBrowserDialog } from "./WorkspaceBrowserDialog";

const CUSTOM_WORKSPACE = "__custom__";
const NEW_WORKTREE = "__worktree__";
const MENTION_DEBOUNCE_MS = 150;
const EMPTY_COMMANDS: WorkspaceCommandView[] = [];
const EMPTY_PLUGIN_COMMANDS: PluginCommandView[] = [];
const EMPTY_WORKSPACES: string[] = [];
const EMPTY_SESSIONS: SessionSummary[] = [];
/** Textarea auto-grow cap: shorter on touch screens so the composer leaves room for the chat. */
const TEXTAREA_MAX_PX = 220;
const TEXTAREA_MAX_PX_COARSE = 120;

interface MentionState {
	token: CompletionToken;
	items: string[];
	index: number;
	loading: boolean;
}

interface SlashState {
	token: CompletionToken;
	items: SlashCompletion[];
	index: number;
}

const REASON_LEVELS: Array<{ value: ReasonLevel; label: string }> = [
	{ value: "none", label: "No reasoning" },
	{ value: "low", label: "Reasoning: low" },
	{ value: "medium", label: "Reasoning: medium" },
	{ value: "high", label: "Reasoning: high" },
	{ value: "xhigh", label: "Reasoning: xhigh" },
	{ value: "max", label: "Reasoning: max" },
];

const SELECT_CLASS =
	"max-w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-mint-500 disabled:opacity-50 pointer-coarse:min-h-11";

const COMPACTION_OPTIONS: Array<{ value: CompactionChoice; label: string }> = [
	{ value: "off", label: "Compaction: off" },
	{ value: "basic", label: "Compaction: basic" },
	{ value: "agentic", label: "Compaction: agentic" },
];

/** Maps persisted compaction settings onto the Off / Basic / Agentic select (default: agentic). */
function compactionChoiceOf(settings: CompactionSettings | undefined): CompactionChoice {
	if (settings?.enabled === false) return "off";
	if (settings?.strategy === "basic") return "basic";
	return "agentic";
}

function compactionSettingsFor(choice: CompactionChoice): CompactionSettings {
	if (choice === "off") return { enabled: false };
	return { enabled: true, strategy: choice };
}

/** Prompt composer: mode/provider/model/reasoning/auto-approve controls + send/abort/stop. */
export function Composer() {
	const selectedMachineId = useAppStore((state) => state.selectedMachineId);
	const role = useAppStore((state) => state.auth.user?.role);
	/** App-wide defaults from the settings pane (new sessions only; sessions keep their metadata). */
	const appSettings = useAppStore((state) => state.appSettings);
	const readOnly = !can(role, "session.send");
	const machine = useAppStore((state) =>
		state.machines.find((item) => item.id === state.selectedMachineId),
	);
	const activeSessionId = useAppStore((state) => state.activeSessionId);
	const activeSession = useAppStore((state) =>
		state.activeSessionId !== undefined && state.selectedMachineId !== undefined
			? state.sessionsByMachine[state.selectedMachineId]?.find(
					(session) => session.sessionId === state.activeSessionId,
				)
			: undefined,
	);
	const streaming = useAppStore((state) => state.chat.streaming);
	const pendingPrompts = useAppStore((state) => state.chat.pendingPrompts);
	const lastError = useAppStore((state) => state.chat.lastError);
	const catalog = useAppStore((state) =>
		state.selectedMachineId !== undefined
			? state.catalogByMachine[state.selectedMachineId]
			: undefined,
	);
	const composerFocusNonce = useAppStore((state) => state.composerFocusNonce);
	const composerWorkspaceDraft = useAppStore((state) => state.composerWorkspaceDraft);
	const composerModelDraft = useAppStore((state) => state.composerModelDraft);
	const consumeComposerWorkspaceDraft = useAppStore(
		(state) => state.actions.consumeComposerWorkspaceDraft,
	);
	const consumeComposerModelDraft = useAppStore((state) => state.actions.consumeComposerModelDraft);
	const send = useAppStore((state) => state.actions.send);
	const abort = useAppStore((state) => state.actions.abort);
	const stopSession = useAppStore((state) => state.actions.stopSession);
	const steerPendingPrompt = useAppStore((state) => state.actions.steerPendingPrompt);
	const updatePendingPrompt = useAppStore((state) => state.actions.updatePendingPrompt);
	const removePendingPrompt = useAppStore((state) => state.actions.removePendingPrompt);
	const takeOverSession = useAppStore((state) => state.actions.takeOverSession);
	const setSessionCompaction = useAppStore((state) => state.actions.setSessionCompaction);
	const context = useAppStore((state) =>
		state.selectedMachineId !== undefined && state.activeSessionId !== undefined
			? state.contextBySession[contextKey(state.selectedMachineId, state.activeSessionId)]
			: undefined,
	);
	const clearError = useAppStore((state) => state.actions.clearError);
	const loadCatalog = useAppStore((state) => state.actions.loadCatalog);
	const loadModels = useAppStore((state) => state.actions.loadModels);
	const searchWorkspaceFiles = useAppStore((state) => state.actions.searchWorkspaceFiles);
	const loadWorkspaceCommands = useAppStore((state) => state.actions.loadWorkspaceCommands);
	const loadPluginCommands = useAppStore((state) => state.actions.loadPluginCommands);
	const runPluginCommand = useAppStore((state) => state.actions.runPluginCommand);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const coarsePointer = useCoarsePointer();
	const [prompt, setPrompt] = useState("");
	/** Inline image attachments (data URLs) queued for the next send. */
	const [attachments, setAttachments] = useState<string[]>([]);
	const [draggingFiles, setDraggingFiles] = useState(false);
	const attachmentsRef = useRef<string[]>([]);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const [mode, setMode] = useState<"act" | "plan">(() => appSettings.defaultMode);
	/** Per-machine preferences (per-mode models, system prompt, max iterations). */
	const [sessionOptions, setSessionOptions] = useState<SessionOptions>(() =>
		loadSessionOptions(selectedMachineId),
	);
	/** Text form of `sessionOptions.maxIterations` so the field can be cleared while typing. */
	const [maxIterationsInput, setMaxIterationsInput] = useState(() => {
		const options = loadSessionOptions(selectedMachineId);
		return options.maxIterations !== undefined ? String(options.maxIterations) : "";
	});
	const [providerId, setProviderId] = useState("");
	const [modelId, setModelId] = useState("");
	const [models, setModels] = useState<ProviderModelView[]>([]);
	// Defaults come from the settings pane: auto-approve on, subagents/teams off unless changed.
	const [autoApproveTools, setAutoApproveTools] = useState(() => appSettings.autoApproveTools);
	const [enableSubagents, setEnableSubagents] = useState(() => appSettings.enableSubagents);
	const [enableTeams, setEnableTeams] = useState(
		() => appSettings.enableTeams && !appSettings.autoApproveTools,
	);
	const [reasonLevel, setReasonLevel] = useState<ReasonLevel>("none");
	const [compactionChoice, setCompactionChoice] = useState<CompactionChoice>(
		() => appSettings.defaultCompaction,
	);
	const [submitting, setSubmitting] = useState(false);
	const [takingOver, setTakingOver] = useState(false);
	/** Queued prompt loaded back into the composer for inline editing. */
	const [editingPromptId, setEditingPromptId] = useState<string | undefined>(undefined);
	const [workspaceChoice, setWorkspaceChoice] = useState("");
	const [customWorkspace, setCustomWorkspace] = useState("");
	/** New-session worktree flag: run the session in a fresh worktree of the selected workspace. */
	const [worktreeEnabled, setWorktreeEnabled] = useState(false);
	const [worktreeName, setWorktreeName] = useState("");
	const [browseOpen, setBrowseOpen] = useState(false);
	const [mention, setMention] = useState<MentionState | undefined>(undefined);
	const [slash, setSlash] = useState<SlashState | undefined>(undefined);
	const pendingCaretRef = useRef<number | undefined>(undefined);
	const mentionRequestRef = useRef(0);
	const mentionTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	/** Session whose provider/model/reasoning is currently reflected by the dropdowns. */
	const syncedSessionRef = useRef<string | undefined>(undefined);
	/** `sessionId:mode` key of the active session's mode last reflected by the Act | Plan toggle. */
	const syncedModeRef = useRef<string | undefined>(undefined);
	/** `sessionId:autoApproveTools` key last reflected by the auto-approve checkbox. */
	const syncedAutoApproveRef = useRef<string | undefined>(undefined);
	/** `sessionId:enableTeams:enableSubagents` key last reflected by the subagent/team checkboxes. */
	const syncedAgentFlagsRef = useRef<string | undefined>(undefined);
	/** `sessionId:enabled:strategy` key last reflected by the compaction select. */
	const syncedCompactionRef = useRef<string | undefined>(undefined);
	/** Monotonic token of the in-flight `submit()`; bumped when the composer context resets. */
	const submissionRef = useRef(0);
	/** Identity of the context the draft belongs to: switching resets the prompt and `Sending…`. */
	const composerKey = `${selectedMachineId ?? ""}\u0000${activeSessionId ?? ""}`;

	const machineOnline = machine?.online ?? false;
	const catalogStatus = catalog?.status ?? "idle";

	// Workspace for a new session: the agent's configured workspaces plus workspaces already used
	// by sessions on this machine, or a validated custom path. The PC connection itself is not
	// tied to a workspace; every session records its own.
	const machineWorkspaces = machine?.workspaces ?? EMPTY_WORKSPACES;
	const sessions = useAppStore((state) =>
		state.selectedMachineId !== undefined
			? (state.sessionsByMachine[state.selectedMachineId] ?? EMPTY_SESSIONS)
			: EMPTY_SESSIONS,
	);
	const workspaceOptions = useMemo(() => {
		const options = workspacePickerOptions(machineWorkspaces, sessions);
		if (workspaceChoice.length === 0 || workspaceChoice === CUSTOM_WORKSPACE) return options;
		return options.includes(workspaceChoice) ? options : [...options, workspaceChoice];
	}, [machineWorkspaces, sessions, workspaceChoice]);
	const workspaceOptionLabels = useMemo(
		() => workspaceLabels(workspaceOptions),
		[workspaceOptions],
	);
	const workspaceSelectValue =
		workspaceChoice.length > 0 ? workspaceChoice : (workspaceOptions[0] ?? CUSTOM_WORKSPACE);
	const isCustomWorkspace = workspaceSelectValue === CUSTOM_WORKSPACE;
	const activeWorkspaceRoot = activeSession?.workspaceRoot;
	const selectedWorkspaceRoot = isCustomWorkspace
		? customWorkspace.trim().length > 0
			? customWorkspace.trim()
			: undefined
		: workspaceSelectValue;
	/** Workspace the `@` and `/` completions operate on (active session's, else the picker's). */
	const scopeWorkspaceRoot = activeWorkspaceRoot ?? selectedWorkspaceRoot;
	const workspaceReady = !isCustomWorkspace || customWorkspace.trim().length > 0;
	const workspaceCommandState = useAppStore((state) =>
		state.selectedMachineId !== undefined
			? state.commandsByMachineWorkspace[
					workspaceCommandsKey(state.selectedMachineId, scopeWorkspaceRoot)
				]
			: undefined,
	);
	const workspaceCommands = workspaceCommandState?.commands ?? EMPTY_COMMANDS;
	const pluginCommandState = useAppStore((state) =>
		state.selectedMachineId !== undefined
			? state.pluginCommandsByMachineWorkspace[
					workspaceCommandsKey(state.selectedMachineId, scopeWorkspaceRoot)
				]
			: undefined,
	);
	const pluginCommands = pluginCommandState?.commands ?? EMPTY_PLUGIN_COMMANDS;
	const slashCompletions = useMemo<SlashCompletion[]>(
		() => mergeSlashCompletions(workspaceCommands, pluginCommands),
		[workspaceCommands, pluginCommands],
	);

	// Focus the textarea after "New session".
	useEffect(() => {
		if (composerFocusNonce === 0) return;
		textareaRef.current?.focus();
	}, [composerFocusNonce]);

	// Apply a workspace picked from a sidebar group's "New session in this workspace" action.
	useEffect(() => {
		if (composerWorkspaceDraft === undefined) return;
		setWorkspaceChoice(composerWorkspaceDraft);
		consumeComposerWorkspaceDraft();
	}, [composerWorkspaceDraft, consumeComposerWorkspaceDraft]);

	// Apply a local model picked from the local-models dialog's "Use this model" action.
	useEffect(() => {
		if (composerModelDraft === undefined) return;
		if (composerModelDraft.machineId !== selectedMachineId) return;
		setProviderId(composerModelDraft.providerId);
		setModelId(composerModelDraft.modelId);
		consumeComposerModelDraft();
	}, [composerModelDraft, selectedMachineId, consumeComposerModelDraft]);

	// Restore the caret after a completion is applied and the prompt state updates.
	// biome-ignore lint/correctness/useExhaustiveDependencies: prompt re-runs the effect after the state update.
	useEffect(() => {
		const caret = pendingCaretRef.current;
		if (caret === undefined) return;
		pendingCaretRef.current = undefined;
		const node = textareaRef.current;
		if (!node) return;
		node.focus();
		node.setSelectionRange(caret, caret);
	}, [prompt]);

	// Reset provider/model/workspace selections when switching machines.
	useEffect(() => {
		setProviderId("");
		setModelId("");
		setModels([]);
		syncedSessionRef.current = undefined;
		syncedCompactionRef.current = undefined;
		const options = loadSessionOptions(selectedMachineId);
		setSessionOptions(options);
		setMaxIterationsInput(options.maxIterations !== undefined ? String(options.maxIterations) : "");
		setWorkspaceChoice("");
		setCustomWorkspace("");
		setWorktreeEnabled(false);
		setWorktreeName("");
		setBrowseOpen(false);
		setMention(undefined);
		setSlash(undefined);
		attachmentsRef.current = [];
		setAttachments([]);
		setDraggingFiles(false);
	}, [selectedMachineId]);

	// Switching sessions (or machines) starts a fresh draft: clear any leftover prompt and
	// invalidate the in-flight send so its completion can't touch the new session's composer.
	// biome-ignore lint/correctness/useExhaustiveDependencies: composerKey is the reset trigger.
	useEffect(() => {
		submissionRef.current += 1;
		setSubmitting(false);
		setEditingPromptId(undefined);
		setPrompt("");
		setMention(undefined);
		setSlash(undefined);
		setWorktreeEnabled(false);
		setWorktreeName("");
		attachmentsRef.current = [];
		setAttachments([]);
		setDraggingFiles(false);
	}, [composerKey]);

	// Drop inline edit mode when the edited queued prompt is submitted or removed.
	useEffect(() => {
		if (editingPromptId === undefined) return;
		if (!pendingPrompts.some((item) => item.promptId === editingPromptId)) {
			setEditingPromptId(undefined);
		}
	}, [pendingPrompts, editingPromptId]);

	// Clear a pending mention fetch when the composer unmounts.
	useEffect(
		() => () => {
			if (mentionTimerRef.current !== undefined) clearTimeout(mentionTimerRef.current);
		},
		[],
	);

	// Load the provider catalog once the machine is online.
	useEffect(() => {
		if (selectedMachineId === undefined || !machineOnline) return;
		if (catalogStatus === "idle") void loadCatalog(selectedMachineId);
	}, [selectedMachineId, machineOnline, catalogStatus, loadCatalog]);

	// Reflect the active session's provider/model/reasoning (sessions run by other clients, e.g.
	// the VS Code extension, never update the catalog's `lastUsed`), or seed a new session from
	// Cline's own current selection (catalog `defaults` → `lastUsed` → first configured provider).
	useEffect(() => {
		if (catalogStatus !== "loaded" || !catalog) return;
		const usable = catalog.providers.filter((provider) => provider.configured !== false);
		if (usable.length === 0) return;

		if (activeSession !== undefined) {
			const sessionKey = `${activeSession.sessionId}:${activeSession.providerId ?? ""}:${activeSession.modelId ?? ""}:${activeSession.reasonLevel ?? ""}`;
			if (syncedSessionRef.current === sessionKey) return;
			syncedSessionRef.current = sessionKey;
			const selection = resolveActiveSessionSelection(activeSession, usable, catalog);
			const nextProviderId = selection.providerId ?? providerId;
			if (nextProviderId.length === 0) return;
			const provider = usable.find((item) => item.id === nextProviderId);
			const embedded = provider?.models ?? [];
			const nextModelId =
				selection.modelId ?? provider?.currentModelId ?? embedded[0]?.id ?? modelId;
			const nextReasonLevel = selection.reasonLevel ?? reasonLevel;
			if (nextProviderId !== providerId) setProviderId(nextProviderId);
			if (nextModelId !== modelId) setModelId(nextModelId);
			if (nextReasonLevel !== reasonLevel) setReasonLevel(nextReasonLevel);
			return;
		}

		// New session: keep an explicit valid provider choice; otherwise apply the mode's stored
		// preference (when present) over the catalog defaults.
		if (providerId.length > 0 && usable.some((provider) => provider.id === providerId)) return;
		const baseSelection = resolveNewSessionSelection(usable, catalog);
		const selection = applySelectionPreference(
			baseSelection,
			preferenceForMode(sessionOptions, mode),
			usable,
		);
		const preferredProviderId = selection.providerId ?? usable[0]?.id ?? "";
		const provider = usable.find((item) => item.id === preferredProviderId);
		const embedded = provider?.models ?? [];
		setProviderId(preferredProviderId);
		setModelId(selection.modelId ?? embedded[0]?.id ?? "");
		setReasonLevel(selection.reasonLevel ?? reasonLevel);
		// `catalog` identity changes only when the catalog state is replaced.
	}, [
		activeSession,
		catalog,
		catalogStatus,
		mode,
		modelId,
		providerId,
		reasonLevel,
		sessionOptions,
	]);

	// Reflect the active session's recorded interaction mode in the Act | Plan toggle. Keyed on
	// `sessionId:mode` so a session list refresh cannot clobber a pending toggle, while session
	// switches and a completed mode switch (new recorded mode) update the toggle. A new session
	// uses the settings-pane default mode.
	useEffect(() => {
		if (activeSession === undefined) {
			syncedModeRef.current = undefined;
			setMode(appSettings.defaultMode);
			return;
		}
		const sessionModeKey = `${activeSession.sessionId}:${activeSession.mode ?? ""}`;
		if (syncedModeRef.current === sessionModeKey) return;
		syncedModeRef.current = sessionModeKey;
		setMode(activeSession.mode ?? "act");
	}, [activeSession, appSettings.defaultMode]);

	// Reflect the active session's recorded auto-approve policy in the checkbox. Keyed like the
	// mode toggle so a session list refresh cannot clobber a pending toggle; a new session uses
	// the settings-pane default (auto-approve on unless the user turns it off).
	useEffect(() => {
		if (activeSession === undefined) {
			syncedAutoApproveRef.current = undefined;
			setAutoApproveTools(appSettings.autoApproveTools);
			return;
		}
		const sessionAutoApproveKey = `${activeSession.sessionId}:${activeSession.autoApproveTools ?? ""}`;
		if (syncedAutoApproveRef.current === sessionAutoApproveKey) return;
		syncedAutoApproveRef.current = sessionAutoApproveKey;
		setAutoApproveTools(autoApproveForSession(activeSession, appSettings.autoApproveTools));
	}, [activeSession, appSettings.autoApproveTools]);

	// Reflect the active session's subagent/team flags in the checkboxes. Keyed like the mode
	// toggle so a session list refresh cannot clobber a pending change; a new session uses the
	// settings-pane defaults (subagents off, teams off unless changed).
	useEffect(() => {
		if (activeSession === undefined) {
			syncedAgentFlagsRef.current = undefined;
			setEnableSubagents(appSettings.enableSubagents);
			setEnableTeams(appSettings.autoApproveTools ? false : appSettings.enableTeams);
			return;
		}
		const sessionFlagsKey = `${activeSession.sessionId}:${activeSession.enableTeams ?? ""}:${activeSession.enableSubagents ?? ""}`;
		if (syncedAgentFlagsRef.current === sessionFlagsKey) return;
		syncedAgentFlagsRef.current = sessionFlagsKey;
		setEnableTeams(activeSession.enableTeams === true);
		setEnableSubagents(activeSession.enableSubagents === true);
	}, [
		activeSession,
		appSettings.autoApproveTools,
		appSettings.enableSubagents,
		appSettings.enableTeams,
	]);

	// Agent teams are unavailable in yolo/auto-approve mode; keep the flag consistent when the
	// user turns auto-approval on (the settings pane does the same for its default).
	useEffect(() => {
		if (autoApproveTools) setEnableTeams(false);
	}, [autoApproveTools]);

	// Reflect the active session's compaction settings in the select (settings default when the
	// session has none). Keyed like the mode toggle so a session list refresh cannot clobber a
	// pending change.
	useEffect(() => {
		if (activeSession === undefined) {
			syncedCompactionRef.current = undefined;
			setCompactionChoice(appSettings.defaultCompaction);
			return;
		}
		const compaction = activeSession.compaction;
		const sessionCompactionKey = `${activeSession.sessionId}:${compaction?.enabled ?? ""}:${compaction?.strategy ?? ""}`;
		if (syncedCompactionRef.current === sessionCompactionKey) return;
		syncedCompactionRef.current = sessionCompactionKey;
		setCompactionChoice(
			compaction === undefined ? appSettings.defaultCompaction : compactionChoiceOf(compaction),
		);
	}, [activeSession, appSettings.defaultCompaction]);

	// Fetch model lists for providers without embedded catalog models.
	useEffect(() => {
		if (selectedMachineId === undefined || providerId.length === 0) {
			setModels([]);
			return;
		}
		const provider = catalog?.providers.find((item) => item.id === providerId);
		const embedded = provider?.models ?? [];
		if (embedded.length > 0) {
			setModels(embedded);
			return;
		}
		if (catalogStatus !== "loaded") return;
		let cancelled = false;
		loadModels(selectedMachineId, providerId).then(
			(list) => {
				if (cancelled) return;
				setModels(list);
				setModelId((current) => current || list[0]?.id || "");
			},
			() => {
				if (!cancelled) setModels([]);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [selectedMachineId, providerId, catalog, catalogStatus, loadModels]);

	// Auto-grow the textarea up to a max height (shorter cap on touch screens).
	// biome-ignore lint/correctness/useExhaustiveDependencies: prompt and coarsePointer are the resize triggers.
	useEffect(() => {
		const node = textareaRef.current;
		if (!node) return;
		node.style.height = "auto";
		node.style.height = `${Math.min(node.scrollHeight, coarsePointer ? TEXTAREA_MAX_PX_COARSE : TEXTAREA_MAX_PX)}px`;
	}, [prompt, coarsePointer]);

	/**
	 * Recomputes the active `@` mention / `/` command token for the caret position. Mentions
	 * fetch matching workspace files (debounced); commands filter the built-in + workspace
	 * palette and lazily load the workspace's skills/workflows.
	 */
	const updateCompletions = useCallback(
		(value: string, caret: number) => {
			if (!machineOnline || selectedMachineId === undefined) {
				setMention(undefined);
				setSlash(undefined);
				return;
			}
			const slashToken = findSlashQuery(value, caret);
			if (slashToken !== undefined) {
				setMention(undefined);
				const items = filterSlashCompletions(slashToken.query, slashCompletions);
				setSlash((previous) => {
					const keepSelection =
						previous !== undefined &&
						previous.token.start === slashToken.start &&
						previous.token.query === slashToken.query;
					return {
						token: slashToken,
						items,
						index: keepSelection ? Math.min(previous.index, Math.max(items.length - 1, 0)) : 0,
					};
				});
				void loadWorkspaceCommands(selectedMachineId, scopeWorkspaceRoot);
				void loadPluginCommands(selectedMachineId, scopeWorkspaceRoot);
				return;
			}
			setSlash(undefined);
			const mentionToken = findMentionQuery(value, caret);
			if (mentionToken === undefined) {
				setMention(undefined);
				return;
			}
			setMention((previous) => {
				const keepResults =
					previous !== undefined &&
					previous.token.start === mentionToken.start &&
					previous.token.query === mentionToken.query;
				return {
					token: mentionToken,
					items: keepResults && previous !== undefined ? previous.items : [],
					index: keepResults && previous !== undefined ? previous.index : 0,
					loading: true,
				};
			});
			if (mentionTimerRef.current !== undefined) clearTimeout(mentionTimerRef.current);
			mentionTimerRef.current = setTimeout(() => {
				mentionTimerRef.current = undefined;
				const seq = ++mentionRequestRef.current;
				void searchWorkspaceFiles(selectedMachineId, scopeWorkspaceRoot, mentionToken.query)
					.then((files) => {
						if (seq !== mentionRequestRef.current) return;
						setMention((previous) => {
							if (
								previous === undefined ||
								previous.token.start !== mentionToken.start ||
								previous.token.query !== mentionToken.query
							) {
								return previous;
							}
							return { token: mentionToken, items: files, index: 0, loading: false };
						});
					})
					.catch(() => {
						if (seq !== mentionRequestRef.current) return;
						setMention((previous) => {
							if (
								previous === undefined ||
								previous.token.start !== mentionToken.start ||
								previous.token.query !== mentionToken.query
							) {
								return previous;
							}
							return { ...previous, items: [], loading: false };
						});
					});
			}, MENTION_DEBOUNCE_MS);
		},
		[
			machineOnline,
			selectedMachineId,
			slashCompletions,
			loadWorkspaceCommands,
			loadPluginCommands,
			searchWorkspaceFiles,
			scopeWorkspaceRoot,
		],
	);

	// Apply a completion chosen from the popup (click or Enter/Tab).
	const applyMentionAt = (file: string | undefined): void => {
		if (file === undefined || mention === undefined) return;
		const result = applyCompletion(prompt, mention.token, `@${file}`);
		pendingCaretRef.current = result.caret;
		setPrompt(result.text);
		setMention(undefined);
		setSlash(undefined);
	};

	const applySlashAt = (item: SlashCompletion | undefined): void => {
		if (item === undefined || slash === undefined) return;
		const result = applyCompletion(prompt, slash.token, `/${item.name}`);
		pendingCaretRef.current = result.caret;
		setPrompt(result.text);
		if (item.name === "plan" || item.name === "deep-planning") handleModeChange("plan");
		if (item.name === "act") handleModeChange("act");
		setSlash(undefined);
		setMention(undefined);
	};

	const applyActiveCompletion = (): void => {
		if (slash !== undefined) {
			applySlashAt(slash.items[slash.index]);
			return;
		}
		if (mention !== undefined) applyMentionAt(mention.items[mention.index]);
	};

	const usableProviders = (catalog?.providers ?? []).filter(
		(provider) => provider.configured !== false,
	);
	// Keep the selects able to display values that are not present in the fetched lists (e.g. a
	// session's recorded provider/model when the machine's catalog does not include them).
	const providerOptions =
		providerId.length === 0 || usableProviders.some((provider) => provider.id === providerId)
			? usableProviders
			: [...usableProviders, { id: providerId, name: providerId, configured: true }];
	const modelOptions =
		modelId.length === 0 || models.some((model) => model.id === modelId)
			? models
			: [{ id: modelId, name: modelId }, ...models];
	const catalogUnavailable =
		catalogStatus === "error" || (catalogStatus === "loaded" && usableProviders.length === 0);
	const baseCanSubmit =
		!readOnly &&
		prompt.trim().length > 0 &&
		selectedMachineId !== undefined &&
		machineOnline &&
		workspaceReady &&
		providerId.length > 0 &&
		modelId.length > 0 &&
		usableProviders.length > 0 &&
		!catalogUnavailable;
	const canSend = !submitting && !streaming && baseCanSubmit;
	// While a turn streams the composer stays usable: Enter queues the prompt for the hub.
	const canQueue = !submitting && streaming && activeSessionId !== undefined && baseCanSubmit;
	const canSaveEdit =
		!readOnly && editingPromptId !== undefined && !submitting && prompt.trim().length > 0;

	// Sessions another client drives (e.g. the VS Code extension) can be adopted into the hub for
	// token-level streaming; hidden for hub-created sessions and while a turn is running.
	const canTakeOver =
		activeSession !== undefined &&
		activeSession.source !== undefined &&
		activeSession.source !== "web" &&
		!streaming;

	const handleTakeOver = async () => {
		setTakingOver(true);
		try {
			await takeOverSession();
		} finally {
			setTakingOver(false);
		}
	};

	const handleCompactionChange = (choice: CompactionChoice) => {
		setCompactionChoice(choice);
		if (activeSessionId === undefined) return;
		void setSessionCompaction(activeSessionId, compactionSettingsFor(choice)).catch(
			() => undefined,
		);
	};

	const updateSessionOptions = (next: SessionOptions) => {
		setSessionOptions(next);
		if (selectedMachineId !== undefined) saveSessionOptions(selectedMachineId, next);
	};

	/**
	 * Act/Plan toggle: remember the provider/model/reasoning of the mode being left and, when the
	 * target mode has a stored preference, switch the selects to it (catalog defaults only seed a
	 * fresh new session; an active session's recorded connection still wins until the next send).
	 */
	const handleModeChange = (nextMode: "act" | "plan") => {
		if (nextMode === mode) return;
		if (selectedMachineId === undefined || providerId.length === 0 || modelId.length === 0) {
			setMode(nextMode);
			return;
		}
		const remembered: SessionOptions = {
			...sessionOptions,
			[mode]: { providerId, modelId, reasonLevel },
		};
		updateSessionOptions(remembered);
		const selection = applySelectionPreference(
			{ providerId, modelId, reasonLevel },
			preferenceForMode(remembered, nextMode),
			usableProviders,
		);
		const nextProviderId = selection.providerId ?? providerId;
		if (nextProviderId !== providerId) {
			setProviderId(nextProviderId);
			const provider = usableProviders.find((item) => item.id === nextProviderId);
			setModels(provider?.models ?? []);
			setModelId(selection.modelId ?? "");
		} else if (selection.modelId !== undefined && selection.modelId !== modelId) {
			setModelId(selection.modelId);
		}
		if (selection.reasonLevel !== undefined && selection.reasonLevel !== reasonLevel) {
			setReasonLevel(selection.reasonLevel);
		}
		setMode(nextMode);
	};

	const handleProviderChange = (id: string) => {
		setProviderId(id);
		const provider = usableProviders.find((item) => item.id === id);
		const embedded = provider?.models ?? [];
		setModels(embedded);
		setModelId(embedded[0]?.id ?? "");
	};

	const replaceAttachments = (next: string[]) => {
		attachmentsRef.current = next;
		setAttachments(next);
	};

	/** Validates new files (type/size/count/total) and reads them into data URLs. */
	const addImageFiles = async (files: File[]) => {
		const { accepted, rejected } = validateImageFiles(files, attachmentsRef.current);
		for (const item of rejected) pushToast("error", `${item.name}: ${item.reason}`);
		for (const file of accepted) {
			let dataUrl: string;
			try {
				dataUrl = await fileToDataUrl(file);
			} catch (error) {
				pushToast(
					"error",
					`${file.name}: ${error instanceof Error ? error.message : String(error)}`,
				);
				continue;
			}
			// Re-check against the live list: another add may have landed while reading.
			const current = attachmentsRef.current;
			if (current.length >= MAX_IMAGES_PER_MESSAGE) {
				pushToast("error", `${file.name}: at most ${MAX_IMAGES_PER_MESSAGE} images per message`);
				continue;
			}
			if (imageDataUrlSize(dataUrl) > MAX_IMAGE_DATA_URL_LENGTH) {
				pushToast("error", `${file.name}: image is larger than 4 MiB`);
				continue;
			}
			const total =
				current.reduce((sum, url) => sum + imageDataUrlSize(url), 0) + imageDataUrlSize(dataUrl);
			if (total > MAX_TOTAL_IMAGE_DATA_URL_LENGTH) {
				pushToast("error", `${file.name}: images exceed the 10 MiB total limit`);
				continue;
			}
			replaceAttachments([...current, dataUrl]);
		}
	};

	const removeAttachment = (index: number) => {
		replaceAttachments(attachmentsRef.current.filter((_, itemIndex) => itemIndex !== index));
	};

	const hasDraggedFiles = (dataTransfer: DataTransfer | null): boolean =>
		dataTransfer !== null && Array.from(dataTransfer.types ?? []).includes("Files");

	const onDragOver = (event: DragEvent<HTMLDivElement>) => {
		if (!hasDraggedFiles(event.dataTransfer) || !machineOnline) return;
		event.preventDefault();
		setDraggingFiles(true);
	};

	const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
		if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
		setDraggingFiles(false);
	};

	const onDrop = (event: DragEvent<HTMLDivElement>) => {
		if (!hasDraggedFiles(event.dataTransfer)) return;
		event.preventDefault();
		setDraggingFiles(false);
		if (!machineOnline) return;
		const images = Array.from(event.dataTransfer.files ?? []).filter(isImageFile);
		if (images.length > 0) void addImageFiles(images);
	};

	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const images = Array.from(event.clipboardData?.files ?? []).filter(isImageFile);
		if (images.length === 0) return;
		event.preventDefault();
		void addImageFiles(images);
	};

	const clearDraft = () => {
		setPrompt("");
		setMention(undefined);
		setSlash(undefined);
		replaceAttachments([]);
	};

	const buildSendConfig = (queue: boolean, includeAttachments: boolean): SendConfig => {
		const systemPrompt = sessionOptions.systemPrompt;
		return {
			providerId,
			modelId,
			...(scopeWorkspaceRoot !== undefined ? { workspaceRoot: scopeWorkspaceRoot } : {}),
			...(activeSession === undefined && worktreeEnabled ? { worktree: true } : {}),
			...(activeSession === undefined && worktreeEnabled && worktreeName.trim().length > 0
				? { worktreeName: worktreeName.trim() }
				: {}),
			autoApproveTools,
			reasonLevel,
			enableTeams: enableTeams && !autoApproveTools,
			enableSubagents,
			compaction: compactionSettingsFor(compactionChoice),
			...(systemPrompt !== undefined && systemPrompt.trim().length > 0 ? { systemPrompt } : {}),
			...(sessionOptions.maxIterations !== undefined
				? { maxIterations: sessionOptions.maxIterations }
				: {}),
			...(queue ? { delivery: "queue" as const } : {}),
			...(includeAttachments && attachments.length > 0 ? { userImages: attachments } : {}),
		};
	};

	/** Returns the plugin command name when the message starts with a known `/plugin-command`. */
	const pluginCommandNameFor = (text: string): string | undefined => {
		const match = /^\s*\/([^\s/]+)/.exec(text);
		const name = match?.[1];
		if (name === undefined) return undefined;
		return pluginCommands.some((command) => command.name === name) ? name : undefined;
	};

	const submit = async () => {
		if (selectedMachineId === undefined) return;
		if (editingPromptId !== undefined) {
			if (!canSaveEdit || activeSessionId === undefined) return;
			const token = ++submissionRef.current;
			setSubmitting(true);
			try {
				await updatePendingPrompt(activeSessionId, editingPromptId, {
					prompt: prompt.trim(),
					mode,
				});
				if (submissionRef.current !== token) return;
				setEditingPromptId(undefined);
				clearDraft();
			} catch {
				// The store toasts the failure; keep the draft so the user can retry.
			} finally {
				if (submissionRef.current === token) setSubmitting(false);
			}
			return;
		}
		const queue = streaming;
		if (queue ? !canQueue : !canSend) return;
		if (pluginCommandNameFor(prompt) !== undefined) {
			const token = ++submissionRef.current;
			setSubmitting(true);
			try {
				const result = await runPluginCommand(selectedMachineId, scopeWorkspaceRoot, {
					prompt: prompt.trim(),
					...(activeSessionId !== undefined ? { sessionId: activeSessionId } : {}),
				});
				// `reply` is a direct answer; `submitPrompt` becomes the next user turn (single
				// level — the runtime owns the command semantics, so it goes through normal send).
				if (result.reply !== undefined) pushToast("info", result.reply);
				if (result.submitPrompt !== undefined && result.submitPrompt.trim().length > 0) {
					await send(mode, result.submitPrompt, buildSendConfig(streaming, false));
				}
				if (submissionRef.current !== token) return;
				clearDraft();
			} catch {
				// The store toasts the failure; keep the draft so the user can retry.
			} finally {
				if (submissionRef.current === token) setSubmitting(false);
			}
			return;
		}
		const token = ++submissionRef.current;
		setSubmitting(true);
		try {
			await send(mode, prompt, buildSendConfig(queue, true));
			// The user may have switched sessions while the send was in flight; the reset effect
			// already cleared this draft, so don't touch the composer of the newly selected session.
			if (submissionRef.current !== token) return;
			clearDraft();
		} catch {
			// Send failures are surfaced through `chat.lastError` (banner above the composer).
		} finally {
			if (submissionRef.current === token) setSubmitting(false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (mention !== undefined || slash !== undefined) {
			const mentionCount = mention?.items.length ?? 0;
			const slashCount = slash?.items.length ?? 0;
			const count = mention !== undefined ? mentionCount : slashCount;
			if (event.key === "ArrowDown" && count > 0) {
				event.preventDefault();
				if (mention !== undefined) {
					setMention({ ...mention, index: (mention.index + 1) % count });
				} else if (slash !== undefined) {
					setSlash({ ...slash, index: (slash.index + 1) % count });
				}
				return;
			}
			if (event.key === "ArrowUp" && count > 0) {
				event.preventDefault();
				if (mention !== undefined) {
					setMention({ ...mention, index: (mention.index - 1 + count) % count });
				} else if (slash !== undefined) {
					setSlash({ ...slash, index: (slash.index - 1 + count) % count });
				}
				return;
			}
			if (
				(event.key === "Enter" || event.key === "Tab") &&
				count > 0 &&
				!event.nativeEvent.isComposing
			) {
				event.preventDefault();
				applyActiveCompletion();
				return;
			}
			if (event.key === "Escape") {
				event.preventDefault();
				setMention(undefined);
				setSlash(undefined);
				return;
			}
		}
		if (event.key === "Enter" && !event.nativeEvent.isComposing) {
			// Desktop: Enter sends (unless the user turned that off in Settings), Shift+Enter
			// inserts a newline. Touch keyboards have no Shift, so Enter inserts a newline there
			// and the Send button (or Ctrl/Cmd+Enter) sends.
			const send =
				event.metaKey ||
				event.ctrlKey ||
				(!coarsePointer && appSettings.sendOnEnter && !event.shiftKey);
			if (send) {
				event.preventDefault();
				void submit();
			}
		}
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop target for image attachments; the paperclip picker and paste are the keyboard/touch paths.
		<div
			className="relative shrink-0 border-t border-slate-800 bg-slate-900/60"
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
		>
			{draggingFiles && (
				<div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center border-2 border-dashed border-mint-500 bg-mint-950/60 text-sm font-medium text-mint-200">
					Drop images to attach
				</div>
			)}
			<div className="mx-auto w-full max-w-3xl px-3 py-2 sm:px-5 sm:py-3">
				{lastError !== undefined && (
					<div
						role="alert"
						className="mb-2 flex items-start gap-2 rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300"
					>
						<p className="min-w-0 flex-1 break-words">{lastError}</p>
						<button
							type="button"
							onClick={clearError}
							aria-label="Dismiss error"
							className="shrink-0 rounded px-1 opacity-70 hover:opacity-100"
						>
							×
						</button>
					</div>
				)}
				{catalogUnavailable && selectedMachineId !== undefined && (
					<p className="mb-2 text-xs text-amber-400">
						No provider configured on this machine — run{" "}
						<code className="rounded bg-slate-800 px-1 py-0.5 text-[11px]">cline auth</code> there.
						{catalog?.status === "error" && catalog.error !== undefined
							? ` (${catalog.error})`
							: ""}
						<button
							type="button"
							onClick={() => void loadCatalog(selectedMachineId, true)}
							className="ml-2 font-medium text-mint-400 hover:underline"
						>
							Retry
						</button>
					</p>
				)}

				<div className="mb-2 flex flex-wrap items-center gap-2">
					<div className="inline-flex overflow-hidden rounded-md border border-slate-700">
						{(["act", "plan"] as const).map((value) => (
							<button
								key={value}
								type="button"
								onClick={() => handleModeChange(value)}
								disabled={streaming}
								aria-pressed={mode === value}
								className={`inline-flex items-center justify-center px-2.5 py-1 text-xs font-medium pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${
									mode === value
										? "bg-mint-400 text-on-mint"
										: "bg-slate-900 text-slate-300 hover:bg-slate-800"
								} disabled:opacity-50`}
							>
								{value === "act" ? "Act" : "Plan"}
							</button>
						))}
					</div>

					{activeSession !== undefined ? (
						activeWorkspaceRoot !== undefined && (
							<span
								title={`Workspace: ${activeWorkspaceRoot}`}
								className="inline-flex max-w-44 items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-xs text-slate-400 max-sm:min-w-0 max-sm:flex-1"
							>
								<span aria-hidden="true">📁</span>
								<span className="truncate font-mono">{pathBasename(activeWorkspaceRoot)}</span>
							</span>
						)
					) : (
						<>
							<select
								aria-label="Workspace"
								value={workspaceSelectValue}
								onChange={(event) => {
									const value = event.target.value;
									if (value === NEW_WORKTREE) {
										setWorktreeEnabled(true);
										return;
									}
									setWorkspaceChoice(value);
								}}
								disabled={streaming}
								className={`${SELECT_CLASS} max-sm:min-w-0 max-sm:flex-1`}
							>
								{workspaceOptions.map((workspace, index) => (
									<option key={workspace} value={workspace} title={workspace}>
										{workspaceOptionLabels[index] ?? (pathBasename(workspace) || workspace)}
									</option>
								))}
								<option value={CUSTOM_WORKSPACE}>Custom path…</option>
								<option value={NEW_WORKTREE} title="Run this session in a fresh git worktree">
									New worktree from “{pathBasename(workspaceSelectValue) || workspaceSelectValue}”…
								</option>
							</select>
							{worktreeEnabled && (
								<span
									title={`Creates a git worktree from ${selectedWorkspaceRoot ?? "the selected workspace"} for this session`}
									className="inline-flex items-center gap-1 rounded-md border border-emerald-800 bg-emerald-950/60 px-2 py-1 text-xs text-emerald-200"
								>
									<span aria-hidden="true">🌿</span>
									<span>worktree</span>
									<input
										aria-label="Worktree name"
										value={worktreeName}
										onChange={(event) => setWorktreeName(event.target.value)}
										disabled={streaming}
										placeholder="name (optional)"
										maxLength={64}
										className="w-32 rounded border border-emerald-900 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none placeholder:text-slate-500 focus:border-emerald-500 disabled:opacity-50 pointer-coarse:min-h-11"
									/>
									<button
										type="button"
										aria-label="Cancel worktree"
										title="Cancel worktree"
										onClick={() => {
											setWorktreeEnabled(false);
											setWorktreeName("");
										}}
										disabled={streaming}
										className="rounded px-1 text-emerald-300 hover:bg-emerald-900/60 disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
									>
										×
									</button>
								</span>
							)}
							{isCustomWorkspace && (
								<span className="inline-flex items-center gap-1 max-sm:w-full">
									<input
										aria-label="Custom workspace path"
										value={customWorkspace}
										onChange={(event) => setCustomWorkspace(event.target.value)}
										disabled={streaming}
										placeholder="/path/on/machine"
										className="w-56 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-50 max-sm:min-w-0 max-sm:flex-1 pointer-coarse:min-h-11"
									/>
									<button
										type="button"
										onClick={() => setBrowseOpen(true)}
										disabled={streaming || !machineOnline || selectedMachineId === undefined}
										title="Browse folders on the machine"
										className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
									>
										Browse…
									</button>
								</span>
							)}
						</>
					)}

					<button
						type="button"
						onClick={() => setSettingsOpen((open) => !open)}
						aria-expanded={settingsOpen}
						aria-controls="composer-settings"
						className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11 sm:hidden"
					>
						<svg
							viewBox="0 0 24 24"
							width="12"
							height="12"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							aria-hidden="true"
							className={`transition-transform ${settingsOpen ? "rotate-180" : ""}`}
						>
							<path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
						Options
					</button>

					<div id="composer-settings" className={settingsOpen ? "contents" : "hidden sm:contents"}>
						<select
							aria-label="Provider"
							value={providerId}
							onChange={(event) => handleProviderChange(event.target.value)}
							disabled={streaming || providerOptions.length === 0}
							className={SELECT_CLASS}
						>
							{providerId.length === 0 && <option value="">Provider…</option>}
							{providerOptions.map((provider) => (
								<option key={provider.id} value={provider.id}>
									{provider.name}
								</option>
							))}
						</select>

						<select
							aria-label="Model"
							value={modelId}
							onChange={(event) => setModelId(event.target.value)}
							disabled={streaming || modelOptions.length === 0}
							className={SELECT_CLASS}
						>
							{modelId.length === 0 && <option value="">Model…</option>}
							{modelOptions.map((model) => (
								<option key={model.id} value={model.id}>
									{model.name}
								</option>
							))}
						</select>

						<select
							aria-label="Reasoning level"
							value={reasonLevel}
							onChange={(event) => setReasonLevel(event.target.value as ReasonLevel)}
							disabled={streaming}
							className={SELECT_CLASS}
						>
							{REASON_LEVELS.map((level) => (
								<option key={level.value} value={level.value}>
									{level.label}
								</option>
							))}
						</select>

						<select
							aria-label="Compaction strategy"
							title="Auto-compaction strategy for this session; applies from the next message (one-time runtime rebuild when changed)."
							value={compactionChoice}
							onChange={(event) => handleCompactionChange(event.target.value as CompactionChoice)}
							className={SELECT_CLASS}
						>
							{COMPACTION_OPTIONS.map((option) => (
								<option key={option.value} value={option.value}>
									{option.label}
								</option>
							))}
						</select>

						<label
							title="Applies from the next message; Cline will run tools without asking you in the browser."
							className={`inline-flex cursor-pointer items-center gap-1.5 text-xs pointer-coarse:min-h-11 ${
								autoApproveTools ? "text-amber-300" : "text-slate-300"
							}`}
						>
							<input
								type="checkbox"
								checked={autoApproveTools}
								onChange={(event) => setAutoApproveTools(event.target.checked)}
								disabled={streaming}
								className={`h-4 w-4 ${autoApproveTools ? "accent-amber-500" : "accent-mint-500"}`}
							/>
							Auto-approve tools (skip approval prompts)
						</label>

						<label
							title="Allow Cline to spawn subagents for parallel or delegated work. Applies from the next message."
							className={`inline-flex cursor-pointer items-center gap-1.5 text-xs pointer-coarse:min-h-11 ${
								enableSubagents ? "text-mint-300" : "text-slate-300"
							}`}
						>
							<input
								type="checkbox"
								checked={enableSubagents}
								onChange={(event) => setEnableSubagents(event.target.checked)}
								disabled={streaming}
								className={`h-4 w-4 ${enableSubagents ? "accent-mint-500" : "accent-slate-500"}`}
							/>
							Allow subagents
						</label>

						<label
							title={
								autoApproveTools
									? "Agent teams are unavailable while auto-approve (yolo) is enabled."
									: streaming
										? "Agent teams can be changed once the current turn finishes."
										: "Experimental Cline agent teams (/team): a coordinator and teammates share a task board, mailbox and mission log. Applies from the next message."
							}
							className={`inline-flex cursor-pointer items-center gap-1.5 text-xs pointer-coarse:min-h-11 ${
								autoApproveTools || streaming
									? "cursor-not-allowed text-slate-500"
									: enableTeams
										? "text-emerald-300"
										: "text-slate-300"
							}`}
						>
							<input
								type="checkbox"
								checked={enableTeams && !autoApproveTools}
								onChange={(event) => setEnableTeams(event.target.checked)}
								disabled={streaming || autoApproveTools}
								className={`h-4 w-4 ${enableTeams ? "accent-emerald-500" : "accent-mint-500"}`}
							/>
							Enable agent teams (experimental)
							{autoApproveTools && (
								<span className="text-[11px] text-slate-500">— unavailable with auto-approve</span>
							)}
						</label>

						<button
							type="button"
							onClick={() => setAdvancedOpen((open) => !open)}
							aria-expanded={advancedOpen}
							aria-controls="composer-advanced"
							title="System prompt override and max iterations for new sessions"
							className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
						>
							<svg
								viewBox="0 0 24 24"
								width="12"
								height="12"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								aria-hidden="true"
								className={`transition-transform ${advancedOpen ? "rotate-180" : ""}`}
							>
								<path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
							</svg>
							Advanced
							{(sessionOptions.systemPrompt !== undefined ||
								sessionOptions.maxIterations !== undefined) && (
								<span className="rounded-full bg-amber-900/60 px-1.5 py-0.5 text-[10px] text-amber-300">
									set
								</span>
							)}
						</button>

						{advancedOpen && (
							<div
								id="composer-advanced"
								className="w-full space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300"
							>
								<p className="text-[11px] text-slate-500">
									System prompt and max iterations apply to <strong>new</strong> sessions; existing
									sessions keep the values they were created with.
								</p>
								<details className="rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1.5">
									<summary className="cursor-pointer select-none text-xs font-medium text-slate-300 pointer-coarse:min-h-11">
										System prompt override
										{sessionOptions.systemPrompt !== undefined && (
											<span className="ml-1 rounded-full bg-amber-900/60 px-1.5 py-0.5 text-[10px] text-amber-300">
												custom
											</span>
										)}
									</summary>
									<div className="mt-2 space-y-1.5">
										<p className="text-[11px] text-amber-400">
											Replaces Cline's default system prompt entirely — including its Plan/Act
											instructions.
										</p>
										<textarea
											aria-label="System prompt override"
											value={sessionOptions.systemPrompt ?? ""}
											onChange={(event) => {
												const value = event.target.value;
												const next: SessionOptions = { ...sessionOptions };
												if (value.length > 0) next.systemPrompt = value;
												else delete next.systemPrompt;
												updateSessionOptions(next);
											}}
											placeholder="Use Cline's default system prompt"
											rows={4}
											className="w-full resize-y rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500"
										/>
									</div>
								</details>
								<label className="flex flex-wrap items-center gap-2 text-xs">
									<span>Max iterations</span>
									<input
										type="number"
										min={1}
										step={1}
										inputMode="numeric"
										aria-label="Max iterations"
										value={maxIterationsInput}
										onChange={(event) => {
											const value = event.target.value;
											setMaxIterationsInput(value);
											const parsed = Number.parseInt(value, 10);
											const next: SessionOptions = { ...sessionOptions };
											if (Number.isFinite(parsed) && parsed >= 1) next.maxIterations = parsed;
											else delete next.maxIterations;
											updateSessionOptions(next);
										}}
										placeholder="Cline default"
										className="w-28 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
									/>
									<span className="text-[11px] text-slate-500">
										Empty = Cline's default iteration limit.
									</span>
								</label>
							</div>
						)}

						{canTakeOver && (
							<button
								type="button"
								onClick={() => void handleTakeOver()}
								disabled={takingOver}
								title="Adopt this session into the Cline hub so new turns stream live (thinking included)"
								className="ml-auto rounded-md border border-mint-800 bg-mint-950/50 px-2 py-1 text-xs font-medium text-mint-300 hover:bg-mint-900/60 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{takingOver ? "Taking over…" : "Take over in Hub"}
							</button>
						)}
					</div>
				</div>

				<div className="relative">
					{mention !== undefined && (
						<div
							role="listbox"
							aria-label="File suggestions"
							className="absolute inset-x-0 bottom-full z-40 mb-2 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 shadow-xl"
						>
							<div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5 text-[11px] text-slate-500">
								<span>Workspace files</span>
								{mention.loading && <span>Searching…</span>}
							</div>
							{mention.items.length === 0 ? (
								<p className="px-3 py-2 text-xs text-slate-500">
									{mention.loading
										? "Searching…"
										: mention.token.query.length > 0
											? `No files match “${mention.token.query}”.`
											: "No files in this workspace."}
								</p>
							) : (
								<div className="max-h-64 overflow-y-auto py-1">
									{mention.items.map((file, index) => (
										<button
											key={file}
											type="button"
											role="option"
											aria-selected={index === mention.index}
											onMouseDown={(event) => {
												event.preventDefault();
												applyMentionAt(file);
											}}
											className={`block w-full truncate px-3 py-1 text-left font-mono text-xs ${
												index === mention.index
													? "bg-mint-900/60 text-mint-200"
													: "text-slate-300 hover:bg-slate-800"
											}`}
										>
											{file}
										</button>
									))}
								</div>
							)}
						</div>
					)}
					{slash !== undefined && (
						<div
							role="listbox"
							aria-label="Command suggestions"
							className="absolute inset-x-0 bottom-full z-40 mb-2 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 shadow-xl"
						>
							<div className="border-b border-slate-800 px-3 py-1.5 text-[11px] text-slate-500">
								Commands — Enter/Tab to insert
							</div>
							{slash.items.length === 0 ? (
								<p className="px-3 py-2 text-xs text-slate-500">
									No commands match “/{slash.token.query}”.
								</p>
							) : (
								<div className="max-h-64 overflow-y-auto py-1">
									{slash.items.map((item, index) => (
										<button
											key={`${item.kind}:${item.name}`}
											type="button"
											role="option"
											aria-selected={index === slash.index}
											onMouseDown={(event) => {
												event.preventDefault();
												applySlashAt(item);
											}}
											className={`flex w-full items-baseline gap-2 px-3 py-1 text-left text-xs ${
												index === slash.index
													? "bg-mint-900/60 text-mint-200"
													: "text-slate-300 hover:bg-slate-800"
											}`}
										>
											<span className="shrink-0 font-mono">/{item.name}</span>
											{item.kind !== "builtin" && (
												<span className="shrink-0 rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
													{item.kind}
												</span>
											)}
											{item.description !== undefined && (
												<span className="min-w-0 flex-1 truncate text-slate-500">
													{item.description}
												</span>
											)}
										</button>
									))}
								</div>
							)}
						</div>
					)}
					{pendingPrompts.length > 0 && (
						<section className="mb-2 space-y-1" aria-label="Queued prompts">
							{pendingPrompts.map((item, index) => {
								const isEditing = editingPromptId === item.promptId;
								return (
									<div
										key={item.promptId}
										className={`flex items-start gap-2 rounded-lg border px-2 py-1.5 text-xs ${
											isEditing
												? "border-mint-700 bg-mint-950/40 text-mint-100"
												: "border-slate-800 bg-slate-950/60 text-slate-300"
										}`}
									>
										<span className="mt-0.5 shrink-0 rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-400">
											{item.delivery === "steer" ? "steer" : "queued"}
										</span>
										<p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{item.prompt}</p>
										<div className="flex shrink-0 items-center gap-1">
											<button
												type="button"
												onClick={() => {
													if (activeSessionId === undefined) return;
													void steerPendingPrompt(
														activeSessionId,
														index === 0 ? undefined : item.promptId,
													).catch(() => undefined);
												}}
												title="Steer this prompt now"
												aria-label="Steer now"
												className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
											>
												↑
											</button>
											<button
												type="button"
												onClick={() => {
													setEditingPromptId(item.promptId);
													setPrompt(item.prompt);
													if (item.mode === "act" || item.mode === "plan") setMode(item.mode);
													setMention(undefined);
													setSlash(undefined);
													textareaRef.current?.focus();
												}}
												title="Edit this prompt"
												aria-label="Edit queued prompt"
												className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
											>
												Edit
											</button>
											<button
												type="button"
												onClick={() => {
													if (activeSessionId === undefined) return;
													if (editingPromptId === item.promptId) setEditingPromptId(undefined);
													void removePendingPrompt(activeSessionId, item.promptId).catch(
														() => undefined,
													);
												}}
												title="Remove this prompt"
												aria-label="Remove queued prompt"
												className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
											>
												×
											</button>
										</div>
									</div>
								);
							})}
						</section>
					)}
					{attachments.length > 0 && (
						<div className="mb-2">
							<div className="flex flex-wrap items-center gap-2">
								<span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
									{attachments.length}/{MAX_IMAGES_PER_MESSAGE} images
								</span>
								{attachments.map((dataUrl, index) => (
									<div
										// biome-ignore lint/suspicious/noArrayIndexKey: identical images share a data URL; the index disambiguates them.
										key={`${index}:${dataUrl.length}:${dataUrl.slice(-16)}`}
										className="relative"
									>
										<img
											src={dataUrl}
											alt={`Attachment ${index + 1}`}
											className="h-14 w-14 rounded-lg border border-slate-700 object-cover"
										/>
										<button
											type="button"
											onClick={() => removeAttachment(index)}
											aria-label={`Remove image ${index + 1}`}
											className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-xs text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:-right-2 pointer-coarse:-top-2 pointer-coarse:h-8 pointer-coarse:w-8"
										>
											×
										</button>
									</div>
								))}
							</div>
							{modelId.length > 0 && (
								<p className="mt-1 text-[11px] text-slate-500">
									Images are forwarded as-is — use a vision-capable model.
								</p>
							)}
						</div>
					)}
					<div className="flex items-end gap-2">
						<input
							ref={fileInputRef}
							type="file"
							accept={IMAGE_ACCEPT_ATTRIBUTE}
							multiple
							className="hidden"
							onChange={(event) => {
								const files = Array.from(event.target.files ?? []);
								event.target.value = "";
								if (files.length > 0) void addImageFiles(files);
							}}
						/>
						<button
							type="button"
							onClick={() => fileInputRef.current?.click()}
							disabled={readOnly || !machineOnline || attachments.length >= MAX_IMAGES_PER_MESSAGE}
							title="Attach images (PNG, JPEG, WebP, GIF)"
							aria-label="Attach images"
							className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
						>
							<svg
								viewBox="0 0 24 24"
								width="18"
								height="18"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								aria-hidden="true"
							>
								<path
									d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
									strokeLinecap="round"
									strokeLinejoin="round"
								/>
							</svg>
						</button>
						<textarea
							ref={textareaRef}
							value={prompt}
							onChange={(event) => {
								const value = event.target.value;
								setPrompt(value);
								updateCompletions(value, event.target.selectionStart ?? value.length);
							}}
							onPaste={onPaste}
							onSelect={(event) => {
								const target = event.currentTarget;
								updateCompletions(target.value, target.selectionStart ?? target.value.length);
							}}
							onBlur={() => {
								setMention(undefined);
								setSlash(undefined);
							}}
							onKeyDown={onKeyDown}
							disabled={readOnly || !machineOnline}
							rows={1}
							enterKeyHint={coarsePointer || !appSettings.sendOnEnter ? "enter" : "send"}
							placeholder={
								readOnly
									? "Viewer role — read only"
									: !machineOnline
										? "Machine offline"
										: editingPromptId !== undefined
											? "Edit the queued prompt…"
											: streaming
												? appSettings.sendOnEnter
													? "Queue a message… (Enter to queue, Shift+Enter for newline)"
													: "Queue a message… (Ctrl/⌘+Enter to queue)"
												: coarsePointer
													? "Message Cline…"
													: appSettings.sendOnEnter
														? "Message Cline… (@ files, / commands, Enter to send)"
														: "Message Cline… (@ files, / commands, Ctrl/⌘+Enter to send)"
							}
							className="max-h-[220px] min-h-[42px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60"
						/>
						<div className="flex shrink-0 flex-col items-stretch gap-1">
							<button
								type="button"
								onClick={() => void submit()}
								disabled={
									editingPromptId !== undefined ? !canSaveEdit : streaming ? !canQueue : !canSend
								}
								className="shrink-0 rounded-xl bg-mint-400 px-4 py-2.5 text-sm font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{submitting
									? editingPromptId !== undefined
										? "Saving…"
										: streaming
											? "Queueing…"
											: "Sending…"
									: editingPromptId !== undefined
										? "Save"
										: streaming
											? "Queue"
											: "Send"}
							</button>
							{editingPromptId !== undefined && (
								<button
									type="button"
									onClick={() => {
										setEditingPromptId(undefined);
										clearDraft();
									}}
									className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
								>
									Cancel edit
								</button>
							)}
							{!readOnly && streaming && (
								<button
									type="button"
									onClick={() => void abort()}
									className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500 pointer-coarse:min-h-11"
								>
									Abort
								</button>
							)}
							{!readOnly && streaming && activeSessionId !== undefined && (
								<button
									type="button"
									onClick={() => void stopSession()}
									className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
								>
									Stop session
								</button>
							)}
						</div>
					</div>
				</div>
				{activeSession !== undefined && context !== undefined && (
					<div className="mt-1.5 flex items-center justify-end">
						<ContextMeter context={context} />
					</div>
				)}
				{selectedMachineId !== undefined && (
					<WorkspaceBrowserDialog
						open={browseOpen}
						machineId={selectedMachineId}
						initialPath={customWorkspace.trim() || undefined}
						onClose={() => setBrowseOpen(false)}
						onSelect={(path) => {
							setWorkspaceChoice(CUSTOM_WORKSPACE);
							setCustomWorkspace(path);
							setBrowseOpen(false);
						}}
					/>
				)}
			</div>
		</div>
	);
}
