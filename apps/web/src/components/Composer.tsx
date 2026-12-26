import type {
	ProviderModelView,
	ReasonLevel,
	SessionSummary,
	WorkspaceCommandView,
} from "@cline-remote/protocol";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	resolveActiveSessionSelection,
	resolveNewSessionSelection,
} from "../lib/composer-selection";
import {
	applyCompletion,
	BUILTIN_SLASH_COMPLETIONS,
	type CompletionToken,
	filterSlashCompletions,
	findMentionQuery,
	findSlashQuery,
	type SlashCompletion,
} from "../lib/mention";
import { workspaceLabels, workspacePickerOptions } from "../lib/session-groups";
import { useAppStore, workspaceCommandsKey } from "../lib/store";
import { useCoarsePointer } from "../lib/use-coarse-pointer";
import { pathBasename } from "../lib/workspace-browse";
import { WorkspaceBrowserDialog } from "./WorkspaceBrowserDialog";

const CUSTOM_WORKSPACE = "__custom__";
const MENTION_DEBOUNCE_MS = 150;
const EMPTY_COMMANDS: WorkspaceCommandView[] = [];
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
	"max-w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-sky-500 disabled:opacity-50 pointer-coarse:min-h-11";

/** Prompt composer: mode/provider/model/reasoning/auto-approve controls + send/abort/stop. */
export function Composer() {
	const selectedMachineId = useAppStore((state) => state.selectedMachineId);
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
	const lastError = useAppStore((state) => state.chat.lastError);
	const catalog = useAppStore((state) =>
		state.selectedMachineId !== undefined
			? state.catalogByMachine[state.selectedMachineId]
			: undefined,
	);
	const composerFocusNonce = useAppStore((state) => state.composerFocusNonce);
	const send = useAppStore((state) => state.actions.send);
	const abort = useAppStore((state) => state.actions.abort);
	const stopSession = useAppStore((state) => state.actions.stopSession);
	const takeOverSession = useAppStore((state) => state.actions.takeOverSession);
	const clearError = useAppStore((state) => state.actions.clearError);
	const loadCatalog = useAppStore((state) => state.actions.loadCatalog);
	const loadModels = useAppStore((state) => state.actions.loadModels);
	const searchWorkspaceFiles = useAppStore((state) => state.actions.searchWorkspaceFiles);
	const loadWorkspaceCommands = useAppStore((state) => state.actions.loadWorkspaceCommands);

	const coarsePointer = useCoarsePointer();
	const [prompt, setPrompt] = useState("");
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [mode, setMode] = useState<"act" | "plan">("act");
	const [providerId, setProviderId] = useState("");
	const [modelId, setModelId] = useState("");
	const [models, setModels] = useState<ProviderModelView[]>([]);
	const [autoApproveTools, setAutoApproveTools] = useState(false);
	const [reasonLevel, setReasonLevel] = useState<ReasonLevel>("none");
	const [submitting, setSubmitting] = useState(false);
	const [takingOver, setTakingOver] = useState(false);
	const [workspaceChoice, setWorkspaceChoice] = useState("");
	const [customWorkspace, setCustomWorkspace] = useState("");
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
	const slashCompletions = useMemo<SlashCompletion[]>(
		() => [
			...BUILTIN_SLASH_COMPLETIONS,
			...workspaceCommands.map((command) => ({
				name: command.name,
				kind: command.kind,
				...(command.description !== undefined ? { description: command.description } : {}),
			})),
		],
		[workspaceCommands],
	);

	// Focus the textarea after "New session".
	useEffect(() => {
		if (composerFocusNonce === 0) return;
		textareaRef.current?.focus();
	}, [composerFocusNonce]);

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
	// biome-ignore lint/correctness/useExhaustiveDependencies: selectedMachineId is the reset trigger.
	useEffect(() => {
		setProviderId("");
		setModelId("");
		setModels([]);
		syncedSessionRef.current = undefined;
		setWorkspaceChoice("");
		setCustomWorkspace("");
		setBrowseOpen(false);
		setMention(undefined);
		setSlash(undefined);
	}, [selectedMachineId]);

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

		// New session: keep an explicit valid provider choice; otherwise apply the defaults.
		if (providerId.length > 0 && usable.some((provider) => provider.id === providerId)) return;
		const selection = resolveNewSessionSelection(usable, catalog);
		const preferredProviderId = selection.providerId ?? usable[0]?.id ?? "";
		const provider = usable.find((item) => item.id === preferredProviderId);
		const embedded = provider?.models ?? [];
		setProviderId(preferredProviderId);
		setModelId(selection.modelId ?? embedded[0]?.id ?? "");
		setReasonLevel(selection.reasonLevel ?? reasonLevel);
		// `catalog` identity changes only when the catalog state is replaced.
	}, [activeSession, catalog, catalogStatus, modelId, providerId, reasonLevel]);

	// Reflect the active session's recorded interaction mode in the Act | Plan toggle. Keyed on
	// `sessionId:mode` so a session list refresh cannot clobber a pending toggle, while session
	// switches and a completed mode switch (new recorded mode) update the toggle. A new session
	// keeps the last toggle choice.
	useEffect(() => {
		if (activeSession === undefined) {
			syncedModeRef.current = undefined;
			return;
		}
		const sessionModeKey = `${activeSession.sessionId}:${activeSession.mode ?? ""}`;
		if (syncedModeRef.current === sessionModeKey) return;
		syncedModeRef.current = sessionModeKey;
		setMode(activeSession.mode ?? "act");
	}, [activeSession]);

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
			if (streaming || !machineOnline || selectedMachineId === undefined) {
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
			streaming,
			machineOnline,
			selectedMachineId,
			slashCompletions,
			loadWorkspaceCommands,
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
		if (item.name === "plan" || item.name === "deep-planning") setMode("plan");
		if (item.name === "act") setMode("act");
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
	const canSend =
		!submitting &&
		!streaming &&
		prompt.trim().length > 0 &&
		selectedMachineId !== undefined &&
		machineOnline &&
		workspaceReady &&
		providerId.length > 0 &&
		modelId.length > 0 &&
		usableProviders.length > 0 &&
		!catalogUnavailable;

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

	const handleProviderChange = (id: string) => {
		setProviderId(id);
		const provider = usableProviders.find((item) => item.id === id);
		const embedded = provider?.models ?? [];
		setModels(embedded);
		setModelId(embedded[0]?.id ?? "");
	};

	const submit = async () => {
		if (!canSend || selectedMachineId === undefined) return;
		setSubmitting(true);
		try {
			await send(mode, prompt, {
				providerId,
				modelId,
				...(scopeWorkspaceRoot !== undefined ? { workspaceRoot: scopeWorkspaceRoot } : {}),
				autoApproveTools,
				reasonLevel,
			});
			setPrompt("");
			setMention(undefined);
			setSlash(undefined);
		} catch {
			// Send failures are surfaced through `chat.lastError` (banner above the composer).
		} finally {
			setSubmitting(false);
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
			// Desktop: Enter sends, Shift+Enter inserts a newline. Touch keyboards have no Shift,
			// so Enter inserts a newline there and the Send button (or Ctrl/Cmd+Enter) sends.
			const send = event.metaKey || event.ctrlKey || (!coarsePointer && !event.shiftKey);
			if (send) {
				event.preventDefault();
				void submit();
			}
		}
	};

	return (
		<div className="shrink-0 border-t border-slate-800 bg-slate-900/60">
			<div className="mx-auto w-full max-w-3xl px-3 py-3 sm:px-5">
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
							className="ml-2 font-medium text-sky-400 hover:underline"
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
								onClick={() => setMode(value)}
								disabled={streaming}
								aria-pressed={mode === value}
								className={`inline-flex items-center justify-center px-2.5 py-1 text-xs font-medium pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${
									mode === value
										? "bg-sky-600 text-white"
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
								className="inline-flex max-w-44 items-center gap-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-xs text-slate-400"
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
								onChange={(event) => setWorkspaceChoice(event.target.value)}
								disabled={streaming}
								className={SELECT_CLASS}
							>
								{workspaceOptions.map((workspace, index) => (
									<option key={workspace} value={workspace} title={workspace}>
										{workspaceOptionLabels[index] ?? (pathBasename(workspace) || workspace)}
									</option>
								))}
								<option value={CUSTOM_WORKSPACE}>Custom path…</option>
							</select>
							{isCustomWorkspace && (
								<span className="inline-flex items-center gap-1">
									<input
										aria-label="Custom workspace path"
										value={customWorkspace}
										onChange={(event) => setCustomWorkspace(event.target.value)}
										disabled={streaming}
										placeholder="/path/on/machine"
										className="w-56 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-sky-500 disabled:opacity-50 pointer-coarse:min-h-11"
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
						className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-3 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11 sm:hidden"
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

						<label
							title="Skip tool approval prompts for this session (risky)"
							className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300 pointer-coarse:min-h-11"
						>
							<input
								type="checkbox"
								checked={autoApproveTools}
								onChange={(event) => setAutoApproveTools(event.target.checked)}
								disabled={streaming}
								className="h-4 w-4 accent-sky-500"
							/>
							Auto-approve tools
						</label>

						{canTakeOver && (
							<button
								type="button"
								onClick={() => void handleTakeOver()}
								disabled={takingOver}
								title="Adopt this session into the Cline hub so new turns stream live (thinking included)"
								className="ml-auto rounded-md border border-sky-800 bg-sky-950/50 px-2 py-1 text-xs font-medium text-sky-300 hover:bg-sky-900/60 disabled:opacity-50 pointer-coarse:min-h-11"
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
													? "bg-sky-900/60 text-sky-200"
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
													? "bg-sky-900/60 text-sky-200"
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
					<div className="flex items-end gap-2">
						<textarea
							ref={textareaRef}
							value={prompt}
							onChange={(event) => {
								const value = event.target.value;
								setPrompt(value);
								updateCompletions(value, event.target.selectionStart ?? value.length);
							}}
							onSelect={(event) => {
								const target = event.currentTarget;
								updateCompletions(target.value, target.selectionStart ?? target.value.length);
							}}
							onBlur={() => {
								setMention(undefined);
								setSlash(undefined);
							}}
							onKeyDown={onKeyDown}
							disabled={streaming || !machineOnline}
							rows={1}
							enterKeyHint={coarsePointer ? "enter" : "send"}
							placeholder={
								streaming
									? "Streaming…"
									: machineOnline
										? coarsePointer
											? "Message Cline…"
											: "Message Cline… (@ files, / commands, Enter to send)"
										: "Machine offline"
							}
							className="max-h-[220px] min-h-[42px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 disabled:opacity-60"
						/>
						{streaming ? (
							<div className="flex shrink-0 flex-col items-stretch gap-1">
								<button
									type="button"
									onClick={() => void abort()}
									className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500 pointer-coarse:min-h-11"
								>
									Abort
								</button>
								{activeSessionId !== undefined && (
									<button
										type="button"
										onClick={() => void stopSession()}
										className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
									>
										Stop session
									</button>
								)}
							</div>
						) : (
							<button
								type="button"
								onClick={() => void submit()}
								disabled={!canSend}
								className="shrink-0 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{submitting ? "Sending…" : "Send"}
							</button>
						)}
					</div>
				</div>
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
