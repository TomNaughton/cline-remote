import type { ProviderModelView, ReasonLevel } from "@cline-remote/protocol";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
	resolveActiveSessionSelection,
	resolveNewSessionSelection,
} from "../lib/composer-selection";
import { useAppStore } from "../lib/store";

const REASON_LEVELS: Array<{ value: ReasonLevel; label: string }> = [
	{ value: "none", label: "No reasoning" },
	{ value: "low", label: "Reasoning: low" },
	{ value: "medium", label: "Reasoning: medium" },
	{ value: "high", label: "Reasoning: high" },
	{ value: "xhigh", label: "Reasoning: xhigh" },
	{ value: "max", label: "Reasoning: max" },
];

const SELECT_CLASS =
	"max-w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-sky-500 disabled:opacity-50";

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

	const [prompt, setPrompt] = useState("");
	const [mode, setMode] = useState<"act" | "plan">("act");
	const [providerId, setProviderId] = useState("");
	const [modelId, setModelId] = useState("");
	const [models, setModels] = useState<ProviderModelView[]>([]);
	const [autoApproveTools, setAutoApproveTools] = useState(false);
	const [reasonLevel, setReasonLevel] = useState<ReasonLevel>("none");
	const [submitting, setSubmitting] = useState(false);
	const [takingOver, setTakingOver] = useState(false);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	/** Session whose provider/model/reasoning is currently reflected by the dropdowns. */
	const syncedSessionRef = useRef<string | undefined>(undefined);

	const machineOnline = machine?.online ?? false;
	const catalogStatus = catalog?.status ?? "idle";

	// Focus the textarea after "New session".
	useEffect(() => {
		if (composerFocusNonce === 0) return;
		textareaRef.current?.focus();
	}, [composerFocusNonce]);

	// Reset provider/model selections when switching machines.
	// biome-ignore lint/correctness/useExhaustiveDependencies: selectedMachineId is the reset trigger.
	useEffect(() => {
		setProviderId("");
		setModelId("");
		setModels([]);
		syncedSessionRef.current = undefined;
	}, [selectedMachineId]);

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

	// Auto-grow the textarea up to a max height.
	// biome-ignore lint/correctness/useExhaustiveDependencies: prompt is the resize trigger.
	useEffect(() => {
		const node = textareaRef.current;
		if (!node) return;
		node.style.height = "auto";
		node.style.height = `${Math.min(node.scrollHeight, 220)}px`;
	}, [prompt]);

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
				...(machine?.workspaces[0] !== undefined ? { workspaceRoot: machine.workspaces[0] } : {}),
				autoApproveTools,
				reasonLevel,
			});
			setPrompt("");
		} catch {
			// Send failures are surfaced through `chat.lastError` (banner above the composer).
		} finally {
			setSubmitting(false);
		}
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			void submit();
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
								className={`px-2.5 py-1 text-xs font-medium ${
									mode === value
										? "bg-sky-600 text-white"
										: "bg-slate-900 text-slate-300 hover:bg-slate-800"
								} disabled:opacity-50`}
							>
								{value === "act" ? "Act" : "Plan"}
							</button>
						))}
					</div>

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
						className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300"
					>
						<input
							type="checkbox"
							checked={autoApproveTools}
							onChange={(event) => setAutoApproveTools(event.target.checked)}
							disabled={streaming}
							className="h-3.5 w-3.5 accent-sky-500"
						/>
						Auto-approve tools
					</label>

					{canTakeOver && (
						<button
							type="button"
							onClick={() => void handleTakeOver()}
							disabled={takingOver}
							title="Adopt this session into the Cline hub so new turns stream live (thinking included)"
							className="ml-auto rounded-md border border-sky-800 bg-sky-950/50 px-2 py-1 text-xs font-medium text-sky-300 hover:bg-sky-900/60 disabled:opacity-50"
						>
							{takingOver ? "Taking over…" : "Take over in Hub"}
						</button>
					)}
				</div>

				<div className="flex items-end gap-2">
					<textarea
						ref={textareaRef}
						value={prompt}
						onChange={(event) => setPrompt(event.target.value)}
						onKeyDown={onKeyDown}
						disabled={streaming || !machineOnline}
						rows={1}
						placeholder={
							streaming
								? "Streaming…"
								: machineOnline
									? "Message Cline… (Enter to send, Shift+Enter for a new line)"
									: "Machine offline"
						}
						className="max-h-[220px] min-h-[42px] flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 disabled:opacity-60"
					/>
					{streaming ? (
						<div className="flex shrink-0 flex-col items-stretch gap-1">
							<button
								type="button"
								onClick={() => void abort()}
								className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500"
							>
								Abort
							</button>
							{activeSessionId !== undefined && (
								<button
									type="button"
									onClick={() => void stopSession()}
									className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100"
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
							className="shrink-0 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
						>
							{submitting ? "Sending…" : "Send"}
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
