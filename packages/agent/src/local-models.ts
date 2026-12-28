import type {
	LocalActionResult,
	LocalHardwareView,
	LocalModelsStatusView,
	LocalModelView,
	LocalPullProgress,
	LocalRuntimeView,
} from "@cline-remote/protocol";

/** Local runtimes the manager can probe, in display order. */
export type LocalRuntimeId = "ollama" | "lmstudio";
export const LOCAL_RUNTIME_IDS: readonly LocalRuntimeId[] = ["ollama", "lmstudio"];

/** Narrow shape of one core `LocalModelPullProgress` event (injectable for tests). */
export interface CorePullProgressLike {
	runtime?: string;
	model?: string;
	status?: string;
	completed?: number;
	total?: number;
	done?: boolean;
	error?: string;
}

/** Narrow shape of one core model entry (`installed` / `running`). */
export interface CoreModelEntryLike {
	name?: string;
	displayName?: string;
	sizeBytes?: number;
	contextLength?: number;
	deletable?: boolean;
}

/** Narrow shape of the core `LocalModelsStatus` used by the agent (injectable for tests). */
export interface CoreLocalModelsStatusLike {
	runtime?: string;
	hardware?: {
		cpuModel?: string;
		cpuCores?: number;
		totalMemoryGb?: number;
		unifiedMemory?: boolean;
		gpus?: Array<{ name?: string; memoryGb?: number }>;
	};
	runtimes?: Record<string, { reachable?: boolean; installed?: boolean } | undefined>;
	baseUrl?: string;
	contextWindow?: number;
	reachable?: boolean;
	install?: { installed?: boolean; localServer?: boolean };
	installed?: CoreModelEntryLike[];
	running?: CoreModelEntryLike[];
	activePulls?: CorePullProgressLike[];
}

/** Narrow shape of one core `LocalRuntimeBackend` (injectable for tests). */
export interface LocalRuntimeBackendLike {
	readSettings?: () => { baseUrl: string; contextWindow?: number; apiKey?: string };
	isReachable(): Promise<boolean>;
	isInstalled(): Promise<boolean>;
	load(model: string, contextWindow: number): Promise<void>;
	unload(model: string): Promise<void>;
	delete(model: string): Promise<void>;
}

/** The subset of `@cline/core`'s local-models exports the manager wraps. */
export interface LocalModelsCoreApi {
	getLocalModelsStatus(requested?: LocalRuntimeId): Promise<CoreLocalModelsStatusLike>;
	startLocalModelPull(
		runtime: LocalRuntimeId,
		model: string,
		onProgress: (progress: CorePullProgressLike) => void,
	): CorePullProgressLike;
	cancelLocalModelPull(runtime: LocalRuntimeId, model: string): void;
	backends: Record<LocalRuntimeId, LocalRuntimeBackendLike>;
}

/** Persists a runtime's provider settings (`baseUrl` / `apiKey`) in Cline's providers.json. */
export type LocalSaveSettingsFn = (
	providerId: LocalRuntimeId,
	settings: Record<string, unknown>,
) => Promise<unknown>;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function positiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** Maps core `LocalHardwareInfo` onto the bounded wire view (formatted as text). */
export function toLocalHardwareView(
	hardware: CoreLocalModelsStatusLike["hardware"],
): LocalHardwareView | undefined {
	if (hardware === undefined) return undefined;
	const view: LocalHardwareView = {};
	const cpuModel = nonEmptyString(hardware.cpuModel);
	const cores = positiveNumber(hardware.cpuCores);
	if (cpuModel !== undefined) {
		view.cpu = cores !== undefined ? `${cpuModel} (${cores} cores)` : cpuModel;
	} else if (cores !== undefined) {
		view.cpu = `${cores} cores`;
	}
	const memoryGb = positiveNumber(hardware.totalMemoryGb);
	if (memoryGb !== undefined) view.memoryBytes = Math.round(memoryGb * 1024 * 1024 * 1024);
	const gpus = (hardware.gpus ?? [])
		.map((gpu) => {
			const name = nonEmptyString(gpu.name);
			const memory = positiveNumber(gpu.memoryGb);
			if (name === undefined && memory === undefined) return undefined;
			if (name !== undefined && memory !== undefined) return `${name} (${Math.round(memory)} GB)`;
			return name ?? `${Math.round(memory ?? 0)} GB`;
		})
		.filter((label): label is string => label !== undefined);
	if (gpus.length > 0) view.gpu = gpus.join(", ");
	else if (hardware.unifiedMemory === true) view.gpu = "Unified memory";
	return Object.keys(view).length > 0 ? view : undefined;
}

function mapModels(status: CoreLocalModelsStatusLike): LocalModelView[] {
	const runningByName = new Map<string, CoreModelEntryLike>();
	for (const entry of status.running ?? []) {
		const name = nonEmptyString(entry.name);
		if (name !== undefined) runningByName.set(name, entry);
	}
	const models: LocalModelView[] = [];
	const seen = new Set<string>();
	for (const entry of status.installed ?? []) {
		const name = nonEmptyString(entry.name);
		if (name === undefined || seen.has(name)) continue;
		seen.add(name);
		const run = runningByName.get(name);
		const model: LocalModelView = { id: name };
		const sizeBytes = positiveNumber(entry.sizeBytes) ?? positiveNumber(run?.sizeBytes);
		if (sizeBytes !== undefined) model.sizeBytes = sizeBytes;
		if (runningByName.has(name)) model.loaded = true;
		const contextLength = positiveNumber(entry.contextLength) ?? positiveNumber(run?.contextLength);
		if (contextLength !== undefined) model.contextLength = Math.round(contextLength);
		models.push(model);
	}
	// Running models the runtime didn't list as installed (defensive; also covers LM Studio).
	for (const [name, run] of runningByName) {
		if (seen.has(name)) continue;
		seen.add(name);
		const model: LocalModelView = { id: name, loaded: true };
		const sizeBytes = positiveNumber(run.sizeBytes);
		if (sizeBytes !== undefined) model.sizeBytes = sizeBytes;
		const contextLength = positiveNumber(run.contextLength);
		if (contextLength !== undefined) model.contextLength = Math.round(contextLength);
		models.push(model);
	}
	return models;
}

/** Maps one core `LocalModelsStatus` (for one runtime) onto the browser-facing view. */
export function toLocalRuntimeView(status: CoreLocalModelsStatusLike): LocalRuntimeView {
	const runtime = nonEmptyString(status.runtime) ?? "ollama";
	const reachable = status.reachable === true;
	const installed = status.install?.installed ?? status.runtimes?.[runtime]?.installed ?? reachable;
	const view: LocalRuntimeView = {
		runtime,
		installed,
		running: reachable,
		models: mapModels(status),
	};
	const serverUrl = nonEmptyString(status.baseUrl);
	if (serverUrl !== undefined) view.serverUrl = serverUrl;
	return view;
}

/** Combines core statuses (one per runtime) into the `local.status` wire view. */
export function toLocalModelsStatusView(
	statuses: readonly CoreLocalModelsStatusLike[],
): LocalModelsStatusView {
	const view: LocalModelsStatusView = { runtimes: statuses.map(toLocalRuntimeView) };
	const hardware = toLocalHardwareView(statuses.find((status) => status.hardware)?.hardware);
	if (hardware !== undefined) view.hardware = hardware;
	return view;
}

/** Maps one core pull progress event onto the bounded wire progress. */
export function mapPullProgress(raw: CorePullProgressLike): LocalPullProgress {
	const runtime = nonEmptyString(raw.runtime) ?? "ollama";
	const model = nonEmptyString(raw.model) ?? "";
	const completed =
		typeof raw.completed === "number" && raw.completed >= 0 ? raw.completed : undefined;
	const total = typeof raw.total === "number" && raw.total > 0 ? raw.total : undefined;
	const isError = (typeof raw.error === "string" && raw.error.length > 0) || raw.status === "error";
	const done = raw.done === true || raw.status === "success";
	const status: LocalPullProgress["status"] = isError ? "error" : done ? "done" : "downloading";
	const progress: LocalPullProgress = { runtime, model, status };
	if (completed !== undefined && (completed > 0 || total !== undefined)) {
		progress.completedBytes = completed;
	}
	if (total !== undefined) progress.totalBytes = total;
	if (total !== undefined && completed !== undefined) {
		progress.percent = Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
	} else if (status === "done") {
		progress.percent = 100;
	}
	if (isError && typeof raw.error === "string" && raw.error.length > 0) {
		progress.error = raw.error;
	}
	return progress;
}

/** Cache key for in-flight pull progress (`runtime:model`). */
export function localPullKey(runtime: string, model: string): string {
	return `${runtime}:${model}`;
}

interface PullEntry {
	progress: LocalPullProgress;
	/** True while the download is still running (cancelled/errored/done entries are retained). */
	active: boolean;
	/** Set by `cancelPull` so late core callbacks can't overwrite the cancelled state. */
	cancelled?: boolean;
	timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_PULL_RETENTION_MS = 5 * 60_000;

export interface LocalModelsManagerOptions {
	core: LocalModelsCoreApi;
	/** Persists `baseUrl`/`apiKey` in the runtime provider settings (`local.setServer`). */
	saveSettings: LocalSaveSettingsFn;
	/** How long final `done`/`error` pull states stay readable (defaults to 5 min). */
	retentionMs?: number;
}

/**
 * Local model management for the agent: wraps `@cline/core`'s `getLocalModelsStatus`,
 * `startLocalModelPull` / `cancelLocalModelPull` and the runtime backends for load/unload/delete.
 * Pull progress lives only in the agent process (a restart loses the progress display, not the
 * download itself — Ollama/LM Studio keep pulling server-side).
 */
export class LocalModelsManager {
	private readonly core: LocalModelsCoreApi;
	private readonly saveSettings: LocalSaveSettingsFn;
	private readonly retentionMs: number;
	private readonly pulls = new Map<string, PullEntry>();

	constructor(options: LocalModelsManagerOptions) {
		this.core = options.core;
		this.saveSettings = options.saveSettings;
		this.retentionMs = options.retentionMs ?? DEFAULT_PULL_RETENTION_MS;
	}

	/**
	 * Probes the local runtime(s). Returns both Ollama and LM Studio views by default, or only
	 * the requested one.
	 */
	async status(runtime?: LocalRuntimeId): Promise<LocalModelsStatusView> {
		const runtimes = runtime !== undefined ? [runtime] : [...LOCAL_RUNTIME_IDS];
		const statuses = await Promise.all(
			runtimes.map((entry) => this.core.getLocalModelsStatus(entry)),
		);
		return toLocalModelsStatusView(statuses);
	}

	/** Starts (or joins) a model download and returns its current progress immediately. */
	pull(runtime: LocalRuntimeId, model: string): LocalPullProgress {
		const key = localPullKey(runtime, model);
		const existing = this.pulls.get(key);
		if (existing?.active === true) return existing.progress;
		if (existing !== undefined) {
			if (existing.timer !== undefined) clearTimeout(existing.timer);
			this.pulls.delete(key);
		}
		const entry: PullEntry = {
			progress: { runtime, model, status: "downloading" },
			active: true,
		};
		this.pulls.set(key, entry);
		try {
			const initial = this.core.startLocalModelPull(runtime, model, (progress) =>
				this.onPullProgress(key, progress),
			);
			const mapped = mapPullProgress(initial);
			if (this.pulls.get(key) === entry) {
				entry.progress = mapped;
				// Core returned the progress of a download started elsewhere (e.g. the CLI): its
				// callbacks belong to the original caller, so don't cache a frozen snapshot — let
				// `pullProgress` read core's live `activePulls` instead.
				if (initial.status !== "starting" && mapped.status === "downloading") {
					if (entry.timer !== undefined) clearTimeout(entry.timer);
					this.pulls.delete(key);
				}
			}
			return mapped;
		} catch (error) {
			this.pulls.delete(key);
			throw error;
		}
	}

	/** Current progress of a pull: the in-memory map first, then core's `activePulls`. */
	async pullProgress(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress> {
		const entry = this.pulls.get(localPullKey(runtime, model));
		if (entry !== undefined) return entry.progress;
		const status = await this.core.getLocalModelsStatus(runtime);
		const active = status.activePulls?.find(
			(pull) => (pull.runtime === undefined || pull.runtime === runtime) && pull.model === model,
		);
		if (active !== undefined) {
			return mapPullProgress({ ...active, runtime, model });
		}
		return {
			runtime,
			model,
			status: "error",
			error: "No download progress is available (the agent may have restarted).",
		};
	}

	/** Cancels an in-flight download; the cancelled state is kept for the retention window. */
	cancelPull(runtime: LocalRuntimeId, model: string): LocalActionResult {
		const key = localPullKey(runtime, model);
		try {
			this.core.cancelLocalModelPull(runtime, model);
		} catch (error) {
			return { ok: false, error: errorMessage(error) };
		}
		const entry = this.pulls.get(key);
		if (entry !== undefined) {
			entry.active = false;
			entry.cancelled = true;
			entry.progress = {
				runtime,
				model,
				status: "error",
				error: "Download cancelled.",
				...(entry.progress.percent !== undefined ? { percent: entry.progress.percent } : {}),
				...(entry.progress.completedBytes !== undefined
					? { completedBytes: entry.progress.completedBytes }
					: {}),
				...(entry.progress.totalBytes !== undefined
					? { totalBytes: entry.progress.totalBytes }
					: {}),
			};
			this.scheduleCleanup(key, entry);
		}
		return { ok: true };
	}

	/**
	 * Loads a model into memory at `contextLength` (0/omitted = runtime default). Other local
	 * models currently loaded in the same runtime are unloaded first: two large models may not
	 * fit together.
	 */
	async load(
		runtime: LocalRuntimeId,
		model: string,
		contextLength?: number,
	): Promise<LocalActionResult> {
		const backend = this.core.backends[runtime];
		if (backend === undefined) return { ok: false, error: `Unknown runtime: ${runtime}` };
		try {
			const status = await this.core.getLocalModelsStatus(runtime).catch(() => undefined);
			for (const running of status?.running ?? []) {
				const name = nonEmptyString(running.name);
				if (name === undefined || name === model) continue;
				await backend.unload(name).catch(() => undefined);
			}
			const context = contextLength !== undefined && contextLength > 0 ? contextLength : 0;
			await backend.load(model, context);
			return { ok: true };
		} catch (error) {
			return { ok: false, error: errorMessage(error) };
		}
	}

	/** Unloads a loaded model from memory. */
	async unload(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		const backend = this.core.backends[runtime];
		if (backend === undefined) return { ok: false, error: `Unknown runtime: ${runtime}` };
		try {
			await backend.unload(model);
			return { ok: true };
		} catch (error) {
			return { ok: false, error: errorMessage(error) };
		}
	}

	/** Deletes an installed model from disk. */
	async delete(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		const backend = this.core.backends[runtime];
		if (backend === undefined) return { ok: false, error: `Unknown runtime: ${runtime}` };
		try {
			await backend.delete(model);
			return { ok: true };
		} catch (error) {
			return { ok: false, error: errorMessage(error) };
		}
	}

	/**
	 * Updates the runtime's saved server URL and/or API key. The API key is write-only: an
	 * omitted or blank key keeps the stored value.
	 */
	async setServer(
		runtime: LocalRuntimeId,
		serverUrl?: string,
		apiKey?: string,
	): Promise<LocalActionResult> {
		const patch: Record<string, unknown> = {};
		const url = serverUrl?.trim();
		if (url !== undefined && url.length > 0) {
			let parsed: URL;
			try {
				parsed = new URL(url);
			} catch {
				return { ok: false, error: "Server URL must be a valid http(s) URL." };
			}
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				return { ok: false, error: "Server URL must be a valid http(s) URL." };
			}
			patch.baseUrl = url;
		}
		const key = apiKey?.trim();
		if (key !== undefined && key.length > 0) patch.apiKey = key;
		if (Object.keys(patch).length === 0) return { ok: true };
		try {
			await this.saveSettings(runtime, patch);
			return { ok: true };
		} catch (error) {
			return { ok: false, error: errorMessage(error) };
		}
	}

	private onPullProgress(key: string, raw: CorePullProgressLike): void {
		const entry = this.pulls.get(key);
		if (entry === undefined || entry.cancelled === true) return;
		const progress = mapPullProgress(raw);
		entry.progress = progress;
		if (progress.status !== "downloading") {
			entry.active = false;
			this.scheduleCleanup(key, entry);
		}
	}

	private scheduleCleanup(key: string, entry: PullEntry): void {
		if (entry.timer !== undefined) clearTimeout(entry.timer);
		entry.timer = setTimeout(() => {
			if (this.pulls.get(key) === entry) this.pulls.delete(key);
		}, this.retentionMs);
		entry.timer.unref?.();
	}
}

export function createLocalModelsManager(options: LocalModelsManagerOptions): LocalModelsManager {
	return new LocalModelsManager(options);
}
