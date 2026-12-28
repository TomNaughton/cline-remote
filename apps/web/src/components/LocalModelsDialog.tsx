import type {
	LocalModelView,
	LocalPullProgress,
	LocalRuntimeId,
	LocalRuntimeView,
	MachineView,
} from "@cline-remote/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

const RUNTIME_LABELS: Record<string, string> = {
	ollama: "Ollama",
	lmstudio: "LM Studio",
};

const RUNTIME_PLACEHOLDERS: Record<string, string> = {
	ollama: "http://localhost:11434",
	lmstudio: "http://localhost:1234/v1",
};

/** Poll cadence for in-flight downloads (see `local.pullProgress`). */
const POLL_INTERVAL_MS = 1500;

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function asRuntimeId(value: string): LocalRuntimeId | undefined {
	return value === "ollama" || value === "lmstudio" ? value : undefined;
}

function formatBytes(bytes: number | undefined): string {
	if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return "";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	const rounded = value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1);
	return `${rounded} ${units[unit]}`;
}

function formatContext(tokens: number | undefined): string | undefined {
	if (tokens === undefined || tokens <= 0) return undefined;
	if (tokens >= 1024) return `${Math.round(tokens / 1024)}K`;
	return String(tokens);
}

/** Context windows offered on load: powers of two up to the model's limit (plus the limit). */
function contextLengthOptions(max: number | undefined): number[] {
	const base = [4096, 8192, 16384, 32768, 65536, 131072, 262144];
	if (max === undefined || max <= 0) return base;
	const options = base.filter((value) => value <= max);
	if (max >= 16384 && !options.includes(max)) options.push(max);
	return options.sort((left, right) => left - right);
}

function badgeClass(tone: "ok" | "muted" | "warn"): string {
	if (tone === "ok") return "border-emerald-800 bg-emerald-950/50 text-emerald-300";
	if (tone === "warn") return "border-amber-800 bg-amber-950/50 text-amber-300";
	return "border-slate-700 bg-slate-800/70 text-slate-400";
}

export interface LocalModelsDialogProps {
	machine: MachineView;
	onClose: () => void;
}

interface ModelRowProps {
	machine: MachineView;
	runtimeId: LocalRuntimeId;
	model: LocalModelView;
	busy: boolean;
	confirmingDelete: boolean;
	onLoad: (contextLength: number | undefined) => void;
	onUnload: () => void;
	onUse: () => void;
	onDelete: () => void;
	onAskDelete: () => void;
	onCancelDelete: () => void;
}

function ModelRow({
	machine,
	runtimeId,
	model,
	busy,
	confirmingDelete,
	onLoad,
	onUnload,
	onUse,
	onDelete,
	onAskDelete,
	onCancelDelete,
}: ModelRowProps) {
	const [contextChoice, setContextChoice] = useState<number | undefined>(undefined);
	const options = contextLengthOptions(model.contextLength);
	const sizeLabel = formatBytes(model.sizeBytes);
	const contextLabel = formatContext(model.contextLength);
	const selectId = `local-context-${runtimeId}-${model.id}`;
	return (
		<li className="rounded-md border border-slate-800 bg-slate-950/60 px-2.5 py-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="min-w-0">
					<div className="flex flex-wrap items-center gap-1.5">
						<span className="truncate font-mono text-xs text-slate-100">{model.id}</span>
						{model.loaded === true && (
							<span
								className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${badgeClass("ok")}`}
							>
								Loaded
							</span>
						)}
					</div>
					{(sizeLabel.length > 0 || contextLabel !== undefined) && (
						<p className="mt-0.5 text-[11px] text-slate-500">
							{[sizeLabel, contextLabel !== undefined ? `context ${contextLabel}` : undefined]
								.filter(Boolean)
								.join(" · ")}
						</p>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-1.5">
					{model.loaded === true ? (
						<button
							type="button"
							onClick={onUnload}
							disabled={busy}
							className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
						>
							Unload
						</button>
					) : (
						<>
							<label htmlFor={selectId} className="sr-only">
								Context length for {model.id}
							</label>
							<select
								id={selectId}
								value={contextChoice ?? ""}
								onChange={(event) =>
									setContextChoice(
										event.target.value.length > 0 ? Number(event.target.value) : undefined,
									)
								}
								disabled={busy}
								className="max-w-32 rounded-md border border-slate-700 bg-slate-950 px-1.5 py-1 text-xs text-slate-200 outline-none focus:border-mint-500 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								<option value="">Default context</option>
								{options.map((value) => (
									<option key={value} value={value}>
										{formatContext(value) ?? value}
									</option>
								))}
							</select>
							<button
								type="button"
								onClick={() => onLoad(contextChoice)}
								disabled={busy}
								className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{busy ? "Working…" : "Load"}
							</button>
						</>
					)}
					<button
						type="button"
						onClick={onUse}
						disabled={busy}
						title={`Select ${model.id} in the composer (${RUNTIME_LABELS[runtimeId] ?? runtimeId})`}
						className="rounded-md border border-mint-800 px-2 py-1 text-xs font-medium text-mint-300 hover:bg-mint-950/60 hover:text-mint-200 disabled:opacity-50 pointer-coarse:min-h-11"
					>
						Use this model
					</button>
					{confirmingDelete ? (
						<>
							<button
								type="button"
								onClick={onDelete}
								disabled={busy}
								className="rounded-md bg-red-600 px-2 py-1 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								Confirm delete
							</button>
							<button
								type="button"
								onClick={onCancelDelete}
								disabled={busy}
								className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								Cancel
							</button>
						</>
					) : (
						<button
							type="button"
							onClick={onAskDelete}
							disabled={busy}
							className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-950/40 disabled:opacity-50 pointer-coarse:min-h-11"
						>
							Delete
						</button>
					)}
				</div>
			</div>
			{confirmingDelete && (
				<p className="mt-1.5 text-[11px] text-amber-300">
					Delete {model.id} from {machine.name}? This removes the model files from disk.
				</p>
			)}
		</li>
	);
}

function RuntimeCard({ machine, runtime }: { machine: MachineView; runtime: LocalRuntimeView }) {
	const runtimeId = asRuntimeId(runtime.runtime);
	const label = RUNTIME_LABELS[runtime.runtime] ?? runtime.runtime;
	const localState = useAppStore((state) => state.localModelsByMachine[machine.id]);
	const actions = useAppStore((state) => state.actions);
	const pulls = Object.values(localState?.pulls ?? {}).filter(
		(pull) => pull.runtime === runtime.runtime,
	);
	const [downloadModel, setDownloadModel] = useState("");
	const [serverUrl, setServerUrl] = useState(runtime.serverUrl ?? "");
	const [apiKey, setApiKey] = useState("");
	const [busyKey, setBusyKey] = useState<string | undefined>(undefined);
	const [confirmDelete, setConfirmDelete] = useState<string | undefined>(undefined);
	const [savingServer, setSavingServer] = useState(false);

	// Reflect a refreshed status server URL (e.g. after saving or reconnecting).
	useEffect(() => {
		setServerUrl(runtime.serverUrl ?? "");
	}, [runtime.serverUrl]);

	const toastError = (error: unknown) => actions.pushToast("error", messageOf(error));

	const runModelAction = async (
		key: string,
		action: () => Promise<{ ok: boolean; error?: string }>,
		success: string,
	) => {
		if (busyKey !== undefined) return;
		setBusyKey(key);
		try {
			const result = await action();
			if (result.ok) actions.pushToast("info", success);
			else actions.pushToast("error", result.error ?? "The runtime rejected the request.");
		} catch (error) {
			toastError(error);
		} finally {
			setBusyKey(undefined);
		}
	};

	const handleDownload = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const model = downloadModel.trim();
		if (runtimeId === undefined || model.length === 0 || busyKey !== undefined) return;
		setBusyKey(`pull:${model}`);
		try {
			await actions.pullLocalModel(machine.id, runtimeId, model);
			setDownloadModel("");
		} catch (error) {
			toastError(error);
		} finally {
			setBusyKey(undefined);
		}
	};

	const handleCancelPull = async (pull: LocalPullProgress) => {
		if (runtimeId === undefined) return;
		try {
			await actions.cancelLocalPull(machine.id, runtimeId, pull.model);
		} catch (error) {
			toastError(error);
		}
	};

	const handleSaveServer = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (runtimeId === undefined || savingServer) return;
		setSavingServer(true);
		try {
			const result = await actions.setLocalModelServer(machine.id, runtimeId, serverUrl, apiKey);
			if (result.ok) {
				actions.pushToast("info", `Saved ${label} server settings.`);
				setApiKey("");
			} else {
				actions.pushToast("error", result.error ?? "Unable to save server settings.");
			}
		} catch (error) {
			toastError(error);
		} finally {
			setSavingServer(false);
		}
	};

	const handleUseModel = async (modelId: string) => {
		if (runtimeId === undefined || busyKey !== undefined) return;
		setBusyKey(`use:${modelId}`);
		try {
			// Enabling the local provider makes it selectable in the composer's catalog.
			await actions.addProvider(machine.id, runtimeId);
			actions.selectComposerModel(machine.id, runtimeId, modelId);
			actions.pushToast("info", `Selected ${modelId} for the composer.`);
		} catch (error) {
			toastError(error);
		} finally {
			setBusyKey(undefined);
		}
	};

	if (runtimeId === undefined) return null;
	const placeholder = RUNTIME_PLACEHOLDERS[runtimeId] ?? "";
	const apiKeyId = `local-api-key-${runtimeId}`;
	const serverUrlId = `local-server-url-${runtimeId}`;
	const downloadId = `local-download-${runtimeId}`;

	return (
		<section
			aria-label={label}
			className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-3"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="min-w-0">
					<div className="flex flex-wrap items-center gap-1.5">
						<h3 className="text-sm font-semibold text-slate-100">{label}</h3>
						<span
							className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
								runtime.installed ? badgeClass("ok") : badgeClass("muted")
							}`}
						>
							{runtime.installed ? "Installed" : "Not installed"}
						</span>
						<span
							className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
								runtime.running ? badgeClass("ok") : badgeClass("warn")
							}`}
						>
							{runtime.running ? "Running" : "Not reachable"}
						</span>
					</div>
					{runtime.serverUrl !== undefined && runtime.serverUrl.length > 0 && (
						<p className="mt-1 truncate font-mono text-[11px] text-slate-500">
							{runtime.serverUrl}
						</p>
					)}
				</div>
				<span className="shrink-0 text-[11px] text-slate-500">
					{runtime.models.length} model{runtime.models.length === 1 ? "" : "s"}
				</span>
			</div>

			{runtime.running ? null : (
				<p className="mt-2 rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-2 text-[11px] text-slate-400">
					{runtime.installed
						? `Start ${label} on ${machine.name} and refresh to list its models.`
						: `${label} isn't installed on ${machine.name}. Install it on the machine and start its local server, then refresh.`}
				</p>
			)}

			<div className="mt-3">
				<h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Models</h4>
				{runtime.models.length === 0 ? (
					<p className="mt-1.5 text-xs text-slate-500">
						{runtime.running ? "No models installed yet." : "No models reported."}
					</p>
				) : (
					<ul className="mt-1.5 space-y-1.5">
						{runtime.models.map((model) => (
							<ModelRow
								key={model.id}
								machine={machine}
								runtimeId={runtimeId}
								model={model}
								busy={busyKey !== undefined}
								confirmingDelete={confirmDelete === model.id}
								onLoad={(contextLength) =>
									void runModelAction(
										`load:${model.id}`,
										() => actions.loadLocalModel(machine.id, runtimeId, model.id, contextLength),
										`Loaded ${model.id}.`,
									)
								}
								onUnload={() =>
									void runModelAction(
										`unload:${model.id}`,
										() => actions.unloadLocalModel(machine.id, runtimeId, model.id),
										`Unloaded ${model.id}.`,
									)
								}
								onUse={() => void handleUseModel(model.id)}
								onDelete={() => {
									setConfirmDelete(undefined);
									void runModelAction(
										`delete:${model.id}`,
										() => actions.deleteLocalModel(machine.id, runtimeId, model.id),
										`Deleted ${model.id}.`,
									);
								}}
								onAskDelete={() => setConfirmDelete(model.id)}
								onCancelDelete={() => setConfirmDelete(undefined)}
							/>
						))}
					</ul>
				)}
			</div>

			{pulls.length > 0 && (
				<ul aria-label={`${label} downloads`} className="mt-3 space-y-1.5">
					{pulls.map((pull) => (
						<li
							key={`${pull.runtime}:${pull.model}`}
							className="rounded-md border border-slate-800 bg-slate-900/60 px-2.5 py-2"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="min-w-0 truncate font-mono text-xs text-slate-200">
									{pull.model}
								</span>
								{pull.status === "downloading" ? (
									<button
										type="button"
										onClick={() => void handleCancelPull(pull)}
										className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
									>
										Cancel
									</button>
								) : pull.status === "done" ? (
									<span className="text-xs font-medium text-emerald-300">Downloaded</span>
								) : (
									<span className="text-xs font-medium text-red-300">Failed</span>
								)}
							</div>
							{pull.status === "downloading" && (
								<div className="mt-1.5">
									<div
										role="progressbar"
										aria-label={`Downloading ${pull.model}`}
										aria-valuemin={0}
										aria-valuemax={100}
										aria-valuenow={pull.percent}
										className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800"
									>
										<div
											className="h-full rounded-full bg-mint-500 transition-[width]"
											style={{ width: `${pull.percent ?? 4}%` }}
										/>
									</div>
									<p className="mt-1 text-[11px] text-slate-400">
										{pull.percent !== undefined ? `${pull.percent}%` : "Starting…"}
										{pull.totalBytes !== undefined ? (
											<>
												{" "}
												· {formatBytes(pull.completedBytes) || "0 B"} of{" "}
												{formatBytes(pull.totalBytes)}
											</>
										) : null}
									</p>
								</div>
							)}
							{pull.status === "error" && pull.error !== undefined && (
								<p className="mt-1 text-[11px] text-red-300">{pull.error}</p>
							)}
						</li>
					))}
				</ul>
			)}

			<form
				onSubmit={(event) => void handleDownload(event)}
				className="mt-3 flex flex-wrap gap-1.5"
			>
				<label htmlFor={downloadId} className="sr-only">
					Model to download with {label}
				</label>
				<input
					id={downloadId}
					value={downloadModel}
					onChange={(event) => setDownloadModel(event.target.value)}
					placeholder={`Download a model (e.g. ${runtimeId === "ollama" ? "llama3.2:3b" : "qwen/qwen2.5-coder-7b"})`}
					disabled={!runtime.running || busyKey !== undefined}
					autoComplete="off"
					className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-50 pointer-coarse:min-h-11"
				/>
				<button
					type="submit"
					disabled={!runtime.running || busyKey !== undefined || downloadModel.trim().length === 0}
					className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
				>
					{busyKey?.startsWith("pull:") ? "Starting…" : "Download"}
				</button>
			</form>

			<form
				onSubmit={(event) => void handleSaveServer(event)}
				className="mt-3 space-y-2 rounded-lg border border-slate-800 bg-slate-900/60 p-3"
			>
				<h4 className="text-xs font-semibold text-slate-200">Server</h4>
				<div className="grid gap-2 sm:grid-cols-2">
					<div>
						<label htmlFor={serverUrlId} className="block text-[11px] font-medium text-slate-400">
							Server URL
						</label>
						<input
							id={serverUrlId}
							value={serverUrl}
							onChange={(event) => setServerUrl(event.target.value)}
							placeholder={placeholder}
							autoComplete="off"
							disabled={savingServer}
							className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
						/>
					</div>
					<div>
						<label htmlFor={apiKeyId} className="block text-[11px] font-medium text-slate-400">
							API key (optional, write-only)
						</label>
						<input
							id={apiKeyId}
							type="password"
							value={apiKey}
							onChange={(event) => setApiKey(event.target.value)}
							placeholder="•••• (set) — leave blank to keep"
							autoComplete="off"
							disabled={savingServer}
							className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
						/>
					</div>
				</div>
				<div className="flex items-center justify-between gap-2">
					<p className="text-[11px] text-slate-500">
						Saved in Cline&apos;s provider settings on {machine.name}. The API key is never echoed
						back.
					</p>
					<button
						type="submit"
						disabled={savingServer}
						className="shrink-0 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
					>
						{savingServer ? "Saving…" : "Save server"}
					</button>
				</div>
			</form>
		</section>
	);
}

/**
 * Local models manager for one machine: probes Ollama / LM Studio through the agent, lists
 * installed models with load/unload/delete actions, downloads with polled progress, saves server
 * settings (write-only API key) and hands the chosen model to the composer.
 */
export function LocalModelsDialog({ machine, onClose }: LocalModelsDialogProps) {
	const localState = useAppStore((state) => state.localModelsByMachine[machine.id]);
	const loadLocalModels = useAppStore((state) => state.actions.loadLocalModels);
	const pollLocalPull = useAppStore((state) => state.actions.pollLocalPull);

	// Probe the runtimes whenever the dialog opens.
	useEffect(() => {
		void loadLocalModels(machine.id, true);
	}, [machine.id, loadLocalModels]);

	// Poll in-flight downloads while the dialog is open; the interval stops on close/done.
	const activePullsKey = Object.values(localState?.pulls ?? {})
		.filter((pull) => pull.status === "downloading")
		.map((pull) => `${pull.runtime}\u0000${pull.model}`)
		.sort()
		.join("|");
	useEffect(() => {
		if (activePullsKey.length === 0) return;
		const timer = setInterval(() => {
			const current = Object.values(
				useAppStore.getState().localModelsByMachine[machine.id]?.pulls ?? {},
			);
			for (const pull of current) {
				if (pull.status !== "downloading") continue;
				const runtimeId = asRuntimeId(pull.runtime);
				if (runtimeId === undefined) continue;
				void pollLocalPull(machine.id, runtimeId, pull.model).catch(() => undefined);
			}
		}, POLL_INTERVAL_MS);
		return () => clearInterval(timer);
	}, [activePullsKey, machine.id, pollLocalPull]);

	const runtimes = localState?.statusView?.runtimes ?? [];
	const hardware = localState?.statusView?.hardware;
	const hardwareParts = [
		hardware?.cpu,
		hardware?.memoryBytes !== undefined
			? `${Math.round(hardware.memoryBytes / 1024 ** 3)} GB RAM`
			: undefined,
		hardware?.gpu,
	].filter((part): part is string => part !== undefined && part.length > 0);
	const loading = localState === undefined || localState.status === "loading";

	return (
		<DialogFrame
			title={`Local models — ${machine.name}`}
			onClose={onClose}
			maxWidthClass="max-w-3xl"
		>
			<div className="space-y-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="rounded-lg border border-slate-700/70 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-400">
						Ollama and LM Studio run on {machine.name}. Downloads happen on the machine; progress is
						polled while this dialog is open. Model loading and deletion use the local
						runtime&apos;s API.
					</p>
					<button
						type="button"
						onClick={() => void loadLocalModels(machine.id, true)}
						disabled={localState?.status === "loading"}
						className="shrink-0 rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
					>
						{localState?.status === "loading" ? "Refreshing…" : "Refresh"}
					</button>
				</div>

				{hardwareParts.length > 0 && (
					<p className="text-[11px] text-slate-400">
						Hardware: <span className="text-slate-300">{hardwareParts.join(" · ")}</span>
					</p>
				)}

				{localState?.status === "error" && localState.error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
					>
						{localState.error}
					</p>
				)}

				{loading && runtimes.length === 0 ? (
					<p className="px-1 py-6 text-center text-xs text-slate-500">
						Checking local runtimes on {machine.name}…
					</p>
				) : runtimes.length === 0 ? (
					<p className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
						No local runtimes were reported by {machine.name}. Update the agent on the machine to
						manage Ollama / LM Studio from here.
					</p>
				) : (
					<div className="space-y-3">
						{runtimes.map((runtime) => (
							<RuntimeCard key={runtime.runtime} machine={machine} runtime={runtime} />
						))}
					</div>
				)}
			</div>
		</DialogFrame>
	);
}
