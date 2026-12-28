import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CoreLocalModelsStatusLike,
	type CorePullProgressLike,
	createLocalModelsManager,
	type LocalModelsCoreApi,
	type LocalRuntimeBackendLike,
	type LocalRuntimeId,
	toLocalModelsStatusView,
	toLocalRuntimeView,
} from "./local-models.js";

function createBackend(overrides: Partial<LocalRuntimeBackendLike> = {}): LocalRuntimeBackendLike {
	return {
		isReachable: vi.fn(async () => true),
		isInstalled: vi.fn(async () => true),
		load: vi.fn(async () => undefined),
		unload: vi.fn(async () => undefined),
		delete: vi.fn(async () => undefined),
		...overrides,
	};
}

interface CoreHarness {
	core: LocalModelsCoreApi;
	statuses: Record<LocalRuntimeId, CoreLocalModelsStatusLike>;
	backends: Record<LocalRuntimeId, ReturnType<typeof createBackend>>;
	/** Latest `onProgress` callback passed to `startLocalModelPull` per `runtime:model`. */
	callbacks: Map<string, (progress: CorePullProgressLike) => void>;
	startPull: ReturnType<typeof vi.fn>;
	cancelPull: ReturnType<typeof vi.fn>;
	statusCalls: ReturnType<typeof vi.fn>;
}

function createCoreHarness(): CoreHarness {
	const statuses: Record<LocalRuntimeId, CoreLocalModelsStatusLike> = {
		ollama: {
			runtime: "ollama",
			hardware: {
				cpuModel: "Test CPU",
				cpuCores: 8,
				totalMemoryGb: 16,
				unifiedMemory: false,
				gpus: [{ name: "Test GPU", memoryGb: 12 }],
			},
			runtimes: {
				ollama: { reachable: true, installed: true },
				lmstudio: { reachable: false, installed: false },
			},
			baseUrl: "http://localhost:11434",
			reachable: true,
			installed: [
				{ name: "llama3.2:3b", sizeBytes: 2_000_000_000, contextLength: 131_072 },
				{ name: "qwen2.5-coder:7b", sizeBytes: 4_000_000_000, contextLength: 32_768 },
			],
			running: [{ name: "llama3.2:3b", sizeBytes: 2_000_000_000, contextLength: 32_768 }],
			activePulls: [],
		},
		lmstudio: {
			runtime: "lmstudio",
			runtimes: {
				ollama: { reachable: true, installed: true },
				lmstudio: { reachable: false, installed: true },
			},
			baseUrl: "http://localhost:1234/v1",
			reachable: false,
			install: { installed: true, localServer: true },
			installed: [],
			running: [],
			activePulls: [],
		},
	};
	const backends = { ollama: createBackend(), lmstudio: createBackend() };
	const callbacks = new Map<string, (progress: CorePullProgressLike) => void>();
	const startPull = vi.fn(
		(
			runtime: LocalRuntimeId,
			model: string,
			onProgress: (progress: CorePullProgressLike) => void,
		) => {
			callbacks.set(`${runtime}:${model}`, onProgress);
			return { runtime, model, status: "starting", completed: 0, total: 0 };
		},
	);
	const cancelPull = vi.fn();
	const statusCalls = vi.fn(async (requested?: LocalRuntimeId) => {
		const runtime = requested ?? "ollama";
		return statuses[runtime];
	});
	const core: LocalModelsCoreApi = {
		getLocalModelsStatus: statusCalls,
		startLocalModelPull: startPull as unknown as LocalModelsCoreApi["startLocalModelPull"],
		cancelLocalModelPull: cancelPull as unknown as LocalModelsCoreApi["cancelLocalModelPull"],
		backends,
	};
	return { core, statuses, backends, callbacks, startPull, cancelPull, statusCalls };
}

afterEach(() => {
	vi.useRealTimers();
});

describe("local models status mapping", () => {
	it("maps installed and running models plus the server URL", () => {
		const view = toLocalRuntimeView({
			runtime: "ollama",
			baseUrl: "http://localhost:11434",
			reachable: true,
			installed: [
				{ name: "llama3.2:3b", sizeBytes: 2_000_000_000, contextLength: 131_072 },
				{ name: "qwen2.5-coder:7b", sizeBytes: 4_000_000_000 },
			],
			running: [
				{ name: "llama3.2:3b", sizeBytes: 1_900_000_000, contextLength: 32_768 },
				{ name: "orphan:1b", sizeBytes: 500_000_000, contextLength: 4096 },
			],
		});
		expect(view).toEqual({
			runtime: "ollama",
			installed: true,
			running: true,
			serverUrl: "http://localhost:11434",
			models: [
				{
					id: "llama3.2:3b",
					sizeBytes: 2_000_000_000,
					loaded: true,
					contextLength: 131_072,
				},
				{ id: "qwen2.5-coder:7b", sizeBytes: 4_000_000_000 },
				{ id: "orphan:1b", loaded: true, sizeBytes: 500_000_000, contextLength: 4096 },
			],
		});
	});

	it("uses install/installed flags for an unreachable runtime", () => {
		const view = toLocalRuntimeView({
			runtime: "lmstudio",
			baseUrl: "",
			reachable: false,
			install: { installed: true, localServer: true },
			runtimes: { lmstudio: { reachable: false, installed: false } },
		});
		expect(view).toEqual({
			runtime: "lmstudio",
			installed: true,
			running: false,
			models: [],
		});
	});

	it("formats hardware as text (cpu cores, memory bytes, gpus / unified)", () => {
		const status = toLocalModelsStatusView([
			{
				runtime: "ollama",
				hardware: {
					cpuModel: "Test CPU",
					cpuCores: 8,
					totalMemoryGb: 16,
					unifiedMemory: false,
					gpus: [{ name: "Test GPU", memoryGb: 12 }],
				},
				reachable: true,
				installed: [],
				running: [],
			},
			{ runtime: "lmstudio", reachable: false, installed: [], running: [] },
		]);
		expect(status.hardware).toEqual({
			cpu: "Test CPU (8 cores)",
			memoryBytes: 17_179_869_184,
			gpu: "Test GPU (12 GB)",
		});
		expect(status.runtimes.map((runtime) => runtime.runtime)).toEqual(["ollama", "lmstudio"]);

		const unified = toLocalModelsStatusView([
			{
				runtime: "ollama",
				hardware: { cpuModel: "Apple M3", cpuCores: 12, totalMemoryGb: 36, unifiedMemory: true },
				reachable: true,
				installed: [],
				running: [],
			},
		]);
		expect(unified.hardware?.gpu).toBe("Unified memory");
	});

	it("probes both runtimes by default and only the requested one otherwise", async () => {
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		const both = await manager.status();
		expect(harness.statusCalls.mock.calls.map(([runtime]) => runtime)).toEqual([
			"ollama",
			"lmstudio",
		]);
		expect(both.runtimes.map((runtime) => runtime.runtime)).toEqual(["ollama", "lmstudio"]);
		expect(both.runtimes[0]?.models[0]?.loaded).toBe(true);
		expect(both.hardware?.cpu).toBe("Test CPU (8 cores)");

		harness.statusCalls.mockClear();
		const one = await manager.status("lmstudio");
		expect(harness.statusCalls).toHaveBeenCalledTimes(1);
		expect(harness.statusCalls).toHaveBeenCalledWith("lmstudio");
		expect(one.runtimes).toHaveLength(1);
		expect(one.hardware).toBeUndefined();
	});
});

describe("local models pull progress map", () => {
	it("maps downloading → done and reads the map from pullProgress", async () => {
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		const initial = manager.pull("ollama", "llama3.2:3b");
		expect(initial).toEqual({ runtime: "ollama", model: "llama3.2:3b", status: "downloading" });
		expect(harness.startPull).toHaveBeenCalledTimes(1);

		// Asking for an in-flight download returns the same entry without calling core again.
		expect(manager.pull("ollama", "llama3.2:3b")).toEqual(initial);
		expect(harness.startPull).toHaveBeenCalledTimes(1);

		const onProgress = harness.callbacks.get("ollama:llama3.2:3b");
		expect(onProgress).toBeDefined();
		onProgress?.({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "pulling",
			completed: 50,
			total: 200,
		});
		expect(await manager.pullProgress("ollama", "llama3.2:3b")).toEqual({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "downloading",
			completedBytes: 50,
			totalBytes: 200,
			percent: 25,
		});
		expect(harness.statusCalls).not.toHaveBeenCalled();

		onProgress?.({ runtime: "ollama", model: "llama3.2:3b", status: "success", done: true });
		expect(await manager.pullProgress("ollama", "llama3.2:3b")).toEqual({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "done",
			percent: 100,
		});
	});

	it("maps error events onto status error with the message", async () => {
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		manager.pull("lmstudio", "qwen2.5-coder-7b");
		const onProgress = harness.callbacks.get("lmstudio:qwen2.5-coder-7b");
		onProgress?.({
			runtime: "lmstudio",
			model: "qwen2.5-coder-7b",
			status: "error",
			error: "LM Studio couldn't download qwen2.5-coder-7b.",
			done: true,
		});
		expect(await manager.pullProgress("lmstudio", "qwen2.5-coder-7b")).toEqual({
			runtime: "lmstudio",
			model: "qwen2.5-coder-7b",
			status: "error",
			error: "LM Studio couldn't download qwen2.5-coder-7b.",
		});
	});

	it("retains final progress for 5 minutes, then drops it", async () => {
		vi.useFakeTimers();
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		manager.pull("ollama", "llama3.2:3b");
		harness.callbacks.get("ollama:llama3.2:3b")?.({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "success",
			done: true,
		});
		vi.advanceTimersByTime(4 * 60_000);
		expect((await manager.pullProgress("ollama", "llama3.2:3b")).status).toBe("done");
		// A new pull after done starts fresh.
		manager.pull("ollama", "llama3.2:3b");
		expect(harness.startPull).toHaveBeenCalledTimes(2);

		// Let the second (still active) entry finish and expire.
		harness.callbacks.get("ollama:llama3.2:3b")?.({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "success",
			done: true,
		});
		harness.statusCalls.mockClear();
		vi.advanceTimersByTime(5 * 60_000 + 1);
		const after = await manager.pullProgress("ollama", "llama3.2:3b");
		expect(after.status).toBe("error");
		expect(after.error).toContain("No download progress is available");
		expect(harness.statusCalls).toHaveBeenCalledWith("ollama");
	});

	it("cancels an in-flight pull and ignores late progress callbacks", async () => {
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		manager.pull("ollama", "llama3.2:3b");
		const first = harness.callbacks.get("ollama:llama3.2:3b");
		first?.({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "pulling",
			completed: 10,
			total: 100,
		});
		expect(manager.cancelPull("ollama", "llama3.2:3b")).toEqual({ ok: true });
		expect(harness.cancelPull).toHaveBeenCalledWith("ollama", "llama3.2:3b");
		expect(await manager.pullProgress("ollama", "llama3.2:3b")).toEqual({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "error",
			error: "Download cancelled.",
			completedBytes: 10,
			totalBytes: 100,
			percent: 10,
		});
		// Late core callbacks after the cancel don't overwrite the cancelled state.
		first?.({ runtime: "ollama", model: "llama3.2:3b", status: "success", done: true });
		expect((await manager.pullProgress("ollama", "llama3.2:3b")).error).toBe("Download cancelled.");
		// Cancelling an unknown model is a no-op that still cancels on core.
		expect(manager.cancelPull("ollama", "other:7b")).toEqual({ ok: true });
	});

	it("falls back to core activePulls and reports missing progress", async () => {
		const harness = createCoreHarness();
		harness.statuses.ollama.activePulls = [
			{ runtime: "ollama", model: "llama3.2:3b", status: "pulling", completed: 300, total: 400 },
		];
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		expect(await manager.pullProgress("ollama", "llama3.2:3b")).toEqual({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "downloading",
			completedBytes: 300,
			totalBytes: 400,
			percent: 75,
		});
		harness.statuses.ollama.activePulls = [];
		const missing = await manager.pullProgress("ollama", "missing:1b");
		expect(missing.status).toBe("error");
		expect(missing.error).toContain("No download progress");
	});

	it("joins a download started elsewhere and polls core activePulls instead of a frozen snapshot", async () => {
		const harness = createCoreHarness();
		harness.startPull.mockImplementationOnce((runtime: LocalRuntimeId, model: string) => ({
			runtime,
			model,
			status: "pulling",
			completed: 100,
			total: 400,
		}));
		harness.statuses.ollama.activePulls = [
			{ runtime: "ollama", model: "llama3.2:3b", status: "pulling", completed: 200, total: 400 },
		];
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		const joined = manager.pull("ollama", "llama3.2:3b");
		expect(joined).toEqual({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "downloading",
			completedBytes: 100,
			totalBytes: 400,
			percent: 25,
		});
		expect(await manager.pullProgress("ollama", "llama3.2:3b")).toEqual({
			runtime: "ollama",
			model: "llama3.2:3b",
			status: "downloading",
			completedBytes: 200,
			totalBytes: 400,
			percent: 50,
		});
	});
});

describe("local models runtime actions", () => {
	it("loads a model after unloading the previously loaded local model", async () => {
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		expect(await manager.load("ollama", "qwen2.5-coder:7b", 32_768)).toEqual({ ok: true });
		expect(harness.backends.ollama.unload).toHaveBeenCalledWith("llama3.2:3b");
		expect(harness.backends.ollama.load).toHaveBeenCalledWith("qwen2.5-coder:7b", 32_768);

		// Loading the model that is already loaded doesn't unload it.
		vi.mocked(harness.backends.ollama.unload).mockClear();
		vi.mocked(harness.backends.ollama.load).mockClear();
		expect(await manager.load("ollama", "llama3.2:3b")).toEqual({ ok: true });
		expect(harness.backends.ollama.unload).not.toHaveBeenCalled();
		expect(harness.backends.ollama.load).toHaveBeenCalledWith("llama3.2:3b", 0);
	});

	it("returns the backend error message when load/unload/delete fail", async () => {
		const harness = createCoreHarness();
		harness.backends.ollama.load = vi.fn(async () => {
			throw new Error("Not enough memory to load llama3.2:3b.");
		});
		harness.backends.ollama.unload = vi.fn(async () => {
			throw new Error("LM Studio doesn't have llama3.2:3b.");
		});
		harness.backends.ollama.delete = vi.fn(async () => {
			throw new Error("Cline can't delete this model.");
		});
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		expect(await manager.load("ollama", "llama3.2:3b")).toEqual({
			ok: false,
			error: "Not enough memory to load llama3.2:3b.",
		});
		expect(await manager.unload("ollama", "llama3.2:3b")).toEqual({
			ok: false,
			error: "LM Studio doesn't have llama3.2:3b.",
		});
		expect(await manager.delete("ollama", "llama3.2:3b")).toEqual({
			ok: false,
			error: "Cline can't delete this model.",
		});
	});

	it("unloads and deletes through the runtime backend", async () => {
		const harness = createCoreHarness();
		const manager = createLocalModelsManager({
			core: harness.core,
			saveSettings: vi.fn(async () => undefined),
		});
		expect(await manager.unload("ollama", "llama3.2:3b")).toEqual({ ok: true });
		expect(harness.backends.ollama.unload).toHaveBeenCalledWith("llama3.2:3b");
		expect(await manager.delete("ollama", "llama3.2:3b")).toEqual({ ok: true });
		expect(harness.backends.ollama.delete).toHaveBeenCalledWith("llama3.2:3b");
	});

	it("validates and saves the runtime server URL and write-only API key", async () => {
		const harness = createCoreHarness();
		const saveSettings = vi.fn(async () => undefined);
		const manager = createLocalModelsManager({ core: harness.core, saveSettings });
		expect(await manager.setServer("ollama", "not a url", "key")).toEqual({
			ok: false,
			error: "Server URL must be a valid http(s) URL.",
		});
		expect(await manager.setServer("ollama", "ftp://localhost:11434")).toEqual({
			ok: false,
			error: "Server URL must be a valid http(s) URL.",
		});
		expect(saveSettings).not.toHaveBeenCalled();

		expect(await manager.setServer("ollama", " http://192.168.1.20:11434 ", " secret ")).toEqual({
			ok: true,
		});
		expect(saveSettings).toHaveBeenCalledWith("ollama", {
			baseUrl: "http://192.168.1.20:11434",
			apiKey: "secret",
		});

		saveSettings.mockClear();
		expect(await manager.setServer("lmstudio", "  ", "")).toEqual({ ok: true });
		expect(saveSettings).not.toHaveBeenCalled();

		saveSettings.mockRejectedValueOnce(new Error("save failed"));
		expect(await manager.setServer("lmstudio", undefined, "key")).toEqual({
			ok: false,
			error: "save failed",
		});
	});
});
