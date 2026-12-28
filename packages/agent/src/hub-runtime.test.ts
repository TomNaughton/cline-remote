import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreSessionEvent, ToolApprovalRequest, ToolApprovalResult } from "@cline/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ClineHubRuntime,
	type ClineHubRuntimeOptions,
	HubUnavailableError,
	mapSessionRecordToSummary,
} from "./hub-runtime.js";
import { createAgentLogger } from "./logger.js";
import { makeApprovalRequest, plainTextHistory } from "./test/fixtures.js";

const coreMock = vi.hoisted(() => {
	const clineCoreCreate = vi.fn();
	const ensureDetachedHubServer = vi.fn();
	const probeHubServer = vi.fn();
	const resolveCompatibleLocalHubUrl = vi.fn();
	const readHubDiscovery = vi.fn();
	const resolveProductionHubOwnerContext = vi.fn(() => ({
		ownerId: "hub-production",
		discoveryPath: "/tmp/prod-discovery.json",
	}));
	const resolveSharedHubOwnerContext = vi.fn(() => ({
		ownerId: "shared:cline",
		discoveryPath: "/tmp/shared-discovery.json",
	}));
	const listLocalProviders = vi.fn();
	const getLocalProviderModels = vi.fn();
	const normalizeHubWebSocketUrl = vi.fn((url: string) =>
		url.trim().replace(/\/+$/, "").replace(/^http/i, "ws"),
	);
	const uiClients: Array<{
		options: unknown;
		connect: ReturnType<typeof vi.fn>;
		close: ReturnType<typeof vi.fn>;
		subscribeUI: ReturnType<typeof vi.fn>;
	}> = [];
	const nodeHubCommand = vi.fn(
		async (
			..._args: unknown[]
		): Promise<{
			version: string;
			ok: boolean;
			payload?: { hits?: unknown[]; sessionId?: unknown; plugins?: unknown[] };
		}> => ({ version: "v1", ok: true, payload: { hits: [] } }),
	);
	const nodeHubClients: Array<{
		options: unknown;
		connect: ReturnType<typeof vi.fn>;
		close: ReturnType<typeof vi.fn>;
		command: ReturnType<typeof vi.fn>;
	}> = [];
	const providerSettings: Array<{
		options: unknown;
		getLastUsedProviderSettings: ReturnType<typeof vi.fn>;
		getProviderConfig: ReturnType<typeof vi.fn>;
		getProviderSettings: ReturnType<typeof vi.fn>;
	}> = [];
	let lastUsedProviderSettings: { provider: string; model?: string } | undefined;
	let providerConfig: unknown;
	const providerSettingsById: Record<string, unknown> = {};
	const getFileIndex = vi.fn(async (_cwd: string): Promise<Set<string>> => new Set<string>());
	let runtimeCommands: Array<{
		id: string;
		name: string;
		instructions: string;
		description?: string;
		kind: "skill" | "workflow";
	}> = [];
	const createUserInstructionConfigService = vi.fn(() => ({
		start: vi.fn(async () => undefined),
		stop: vi.fn(),
		listRuntimeCommands: vi.fn(() => runtimeCommands),
	}));
	return {
		clineCoreCreate,
		ensureDetachedHubServer,
		probeHubServer,
		resolveCompatibleLocalHubUrl,
		readHubDiscovery,
		resolveProductionHubOwnerContext,
		resolveSharedHubOwnerContext,
		listLocalProviders,
		getLocalProviderModels,
		normalizeHubWebSocketUrl,
		getFileIndex,
		createUserInstructionConfigService,
		setRuntimeCommands: (
			commands: Array<{
				id: string;
				name: string;
				instructions: string;
				description?: string;
				kind: "skill" | "workflow";
			}>,
		) => {
			runtimeCommands = commands;
		},
		uiClients,
		nodeHubCommand,
		nodeHubClients,
		providerSettings,
		getLastUsedProviderSettings: () => lastUsedProviderSettings,
		setLastUsedProviderSettings: (value: { provider: string; model?: string } | undefined) => {
			lastUsedProviderSettings = value;
		},
		getProviderConfig: () => providerConfig,
		setProviderConfig: (value: unknown) => {
			providerConfig = value;
		},
		getProviderSettings: (providerId: string) => providerSettingsById[providerId],
		setProviderSettings: (providerId: string, value: unknown) => {
			providerSettingsById[providerId] = value;
		},
		clearProviderSettings: () => {
			for (const key of Object.keys(providerSettingsById)) delete providerSettingsById[key];
		},
	};
});

vi.mock("@cline/core", () => {
	class HubUIClient {
		options: unknown;
		connect = vi.fn(async () => undefined);
		close = vi.fn();
		subscribeUI = vi.fn((_handlers: unknown) => vi.fn());
		constructor(options: unknown) {
			this.options = options;
			coreMock.uiClients.push(this);
		}
	}
	class NodeHubClient {
		options: unknown;
		connect = vi.fn(async () => undefined);
		close = vi.fn();
		command = vi.fn((...args: unknown[]) => coreMock.nodeHubCommand(...args));
		constructor(options: unknown) {
			this.options = options;
			coreMock.nodeHubClients.push(this);
		}
	}
	class ProviderSettingsManager {
		options: unknown;
		getLastUsedProviderSettings = vi.fn(() => coreMock.getLastUsedProviderSettings());
		getProviderConfig = vi.fn(() => coreMock.getProviderConfig());
		getProviderSettings = vi.fn((providerId: string) => coreMock.getProviderSettings(providerId));
		constructor(options?: unknown) {
			this.options = options;
			coreMock.providerSettings.push(this);
		}
	}
	const callMcp = async (
		client: { command: (...args: unknown[]) => Promise<unknown> },
		command: string,
		payload: Record<string, unknown>,
	): Promise<unknown> => {
		const reply = (await client.command(command, payload)) as {
			ok: boolean;
			payload?: unknown;
			error?: { message?: string };
		};
		if (!reply.ok) throw new Error(reply.error?.message ?? `Hub command failed: ${command}`);
		return reply.payload;
	};
	const createHubMcpApi = (client: { command: (...args: unknown[]) => Promise<unknown> }) => ({
		list: () => callMcp(client, "mcp.servers.list", {}),
		upsert: (input: Record<string, unknown>) => callMcp(client, "mcp.servers.upsert", input),
		setDisabled: (name: string, disabled: boolean) =>
			callMcp(client, "mcp.servers.set_disabled", { name, disabled }),
		delete: (name: string) => callMcp(client, "mcp.servers.delete", { name }),
		ensureSettings: () => callMcp(client, "mcp.settings.ensure", {}),
		inspect: (name: string) => callMcp(client, "mcp.servers.inspect", { name }),
		install: (args: string[]) => callMcp(client, "mcp.servers.install", { args }),
	});
	return {
		ClineCore: { create: coreMock.clineCoreCreate },
		CORE_BUILD_VERSION: "0.2.3-test",
		createForkSessionMetadata: (input: {
			metadata?: Record<string, unknown> | null;
			forkedFromSessionId: string;
			forkedAt: string;
			source: string;
			beforeRunCount?: number;
		}) => {
			const { metadata, forkedFromSessionId, forkedAt, source, beforeRunCount } = input;
			const { checkpoint, ...rest } = metadata ?? {};
			return {
				...rest,
				fork: {
					forkedFromSessionId,
					forkedAt,
					source,
					...(beforeRunCount !== undefined ? { beforeRunCount } : {}),
					...(checkpoint !== undefined ? { checkpoints: checkpoint } : {}),
				},
			};
		},
		HubUIClient,
		NodeHubClient,
		ProviderSettingsManager,
		createHubMcpApi,
		ensureDetachedHubServer: coreMock.ensureDetachedHubServer,
		probeHubServer: coreMock.probeHubServer,
		readHubDiscovery: coreMock.readHubDiscovery,
		resolveCompatibleLocalHubUrl: coreMock.resolveCompatibleLocalHubUrl,
		resolveProductionHubOwnerContext: coreMock.resolveProductionHubOwnerContext,
		resolveSharedHubOwnerContext: coreMock.resolveSharedHubOwnerContext,
		listLocalProviders: coreMock.listLocalProviders,
		getLocalProviderModels: coreMock.getLocalProviderModels,
		normalizeHubWebSocketUrl: coreMock.normalizeHubWebSocketUrl,
		getFileIndex: coreMock.getFileIndex,
		createUserInstructionConfigService: coreMock.createUserInstructionConfigService,
		getLocalModelsStatus: vi.fn(async (runtime?: string) => ({
			runtime: runtime ?? "ollama",
			hardware: {
				platform: "linux",
				arch: "x64",
				cpuModel: "Test CPU",
				cpuCores: 8,
				totalMemoryGb: 32,
				unifiedMemory: false,
				gpus: [],
			},
			runtimes: {
				ollama: { reachable: true, installed: true },
				lmstudio: { reachable: false, installed: false },
			},
			baseUrl: "http://localhost:11434",
			reachable: true,
			installed: [],
			running: [],
			activePulls: [],
		})),
		startLocalModelPull: vi.fn((runtime: string, model: string) => ({
			runtime,
			model,
			status: "starting",
			completed: 0,
			total: 0,
		})),
		cancelLocalModelPull: vi.fn(),
		LOCAL_RUNTIME_BACKENDS: {
			ollama: {
				readSettings: () => ({ baseUrl: "http://localhost:11434" }),
				isLocal: () => true,
				isReachable: async () => true,
				isInstalled: async () => true,
				start: async () => true,
				readModels: async () => ({ installed: [], running: [] }),
				modelDirs: async () => [],
				pull: async () => undefined,
				load: async () => undefined,
				unload: async () => undefined,
				delete: async () => undefined,
				show: async () => ({}) as never,
			},
			lmstudio: {
				readSettings: () => ({ baseUrl: "http://localhost:1234/v1" }),
				isLocal: () => true,
				isReachable: async () => false,
				isInstalled: async () => false,
				start: async () => false,
				readModels: async () => ({ installed: [], running: [] }),
				modelDirs: async () => [],
				pull: async () => undefined,
				load: async () => undefined,
				unload: async () => undefined,
				delete: async () => undefined,
				show: async () => ({}) as never,
			},
		},
	};
});
const silentLogger = createAgentLogger("error", () => {});

/** Launcher stub: built-in spawn available (default pre-fix behaviour) unless a test overrides it. */
function makeLauncher(builtIn: boolean, spawnImpl?: () => Promise<void>) {
	return {
		builtInSpawnAvailable: () => builtIn,
		spawn: vi.fn(spawnImpl ?? (async () => undefined)),
	};
}

const EMPTY_SETTINGS_SNAPSHOT = {
	workflows: [],
	rules: [],
	plugins: [],
	skills: [],
	tools: [],
	mcp: [],
};

function createFakeCline() {
	const listeners = new Set<(event: CoreSessionEvent) => void>();
	return {
		listeners,
		subscribe: vi.fn((listener: (event: CoreSessionEvent) => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}),
		start: vi.fn(
			async (_input: unknown): Promise<{ sessionId: string; pluginIssues?: unknown[] }> => ({
				sessionId: "sess-1",
			}),
		),
		send: vi.fn(async (_input: unknown) => undefined),
		updateSessionConnection: vi.fn(async (_sessionId: string, _updates: unknown) => undefined),
		abort: vi.fn(async (_sessionId: string) => undefined),
		stop: vi.fn(async (_sessionId: string) => undefined),
		delete: vi.fn(async (_sessionId: string) => true),
		update: vi.fn(async (_sessionId: string, _updates: unknown) => ({ updated: true })),
		get: vi.fn(
			async (_sessionId: string): Promise<Record<string, unknown> | undefined> => undefined,
		),
		listHistory: vi.fn(async (_options?: unknown): Promise<Record<string, unknown>[]> => []),
		readMessages: vi.fn(async (_sessionId: string): Promise<unknown[]> => []),
		readLiveMessages: vi.fn(async (_sessionId: string): Promise<unknown[]> => []),
		getAccumulatedUsage: vi.fn(async (_sessionId: string): Promise<unknown> => undefined),
		readSessionCompactionState: vi.fn(async (_sessionId: string): Promise<unknown> => undefined),
		compareCheckpoint: vi.fn(
			async (_input: unknown): Promise<unknown> => ({
				checkpoint: { ref: "abc123", createdAt: 1_700_000_000_000, runCount: 1, kind: "stash" },
				cwd: "/repo",
				diffs: [],
			}),
		),
		restore: vi.fn(
			async (_input: unknown): Promise<unknown> => ({
				checkpoint: { ref: "abc123", createdAt: 1_700_000_000_000, runCount: 1, kind: "stash" },
			}),
		),
		settings: {
			list: vi.fn(
				async (_input?: unknown): Promise<Record<string, unknown>> => EMPTY_SETTINGS_SNAPSHOT,
			),
			toggle: vi.fn(
				async (
					_input: unknown,
				): Promise<{ snapshot: Record<string, unknown>; changedTypes: string[] }> => ({
					snapshot: EMPTY_SETTINGS_SNAPSHOT,
					changedTypes: [],
				}),
			),
		},
		pluginCommands: {
			list: vi.fn(
				async (
					_target: unknown,
				): Promise<{
					status: "ready" | "error";
					commands: Array<{ name: string; description?: string }>;
					error?: string;
				}> => ({ status: "ready", commands: [] }),
			),
			run: vi.fn(
				async (_input: unknown): Promise<{ reply?: string; submitPrompt?: string } | undefined> =>
					undefined,
			),
		},
		pendingPrompts: {
			list: vi.fn(async (_input: { sessionId: string }): Promise<unknown[]> => []),
			steerFirst: vi.fn(
				async (input: { sessionId: string }): Promise<unknown> => ({
					sessionId: input.sessionId,
					prompts: [],
				}),
			),
			update: vi.fn(
				async (input: { sessionId: string }): Promise<unknown> => ({
					sessionId: input.sessionId,
					prompts: [],
				}),
			),
			delete: vi.fn(
				async (input: { sessionId: string }): Promise<unknown> => ({
					sessionId: input.sessionId,
					prompts: [],
				}),
			),
		},
		dispose: vi.fn(async () => undefined),
		emit: (event: CoreSessionEvent): void => {
			for (const listener of listeners) listener(event);
		},
	};
}

type FakeCline = ReturnType<typeof createFakeCline>;

interface RuntimeHarness {
	runtime: ClineHubRuntime;
	fakeCline: FakeCline;
}

async function createRuntimeHarness(
	options: Partial<ClineHubRuntimeOptions> = {},
): Promise<RuntimeHarness> {
	const fakeCline = createFakeCline();
	coreMock.clineCoreCreate.mockResolvedValue(fakeCline);
	coreMock.ensureDetachedHubServer.mockResolvedValue({
		url: "ws://127.0.0.1:25463/hub",
		authToken: "hub-token",
	});
	const runtime = await ClineHubRuntime.create({
		workspaceRoot: "/repo",
		spawnHub: true,
		displayName: "test-display",
		logger: silentLogger,
		launcher: makeLauncher(true),
		// Isolate host state: no external-session polling, and a data dir without Cline files.
		watchExternalSessions: false,
		dataDir: "/tmp/cline-remote-test-no-data",
		...options,
	});
	return { runtime, fakeCline };
}

interface CoreCreateOptions {
	capabilities: {
		requestToolApproval: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>;
		toolExecutors: {
			askQuestion: (
				question: string,
				options: string[],
				context: { sessionId?: string },
			) => Promise<string>;
		};
	};
	clientName: string;
	backendMode: string;
	hub: Record<string, unknown>;
}

function createOptionsOf(mock: ReturnType<typeof vi.fn>): CoreCreateOptions {
	const options = mock.mock.calls[mock.mock.calls.length - 1]?.[0];
	if (typeof options !== "object" || options === null) throw new Error("missing create options");
	return options as CoreCreateOptions;
}

function firstArgOf(mock: ReturnType<typeof vi.fn>): Record<string, unknown> {
	const value = mock.mock.calls[0]?.[0];
	if (typeof value !== "object" || value === null) throw new Error("missing argument");
	return value as Record<string, unknown>;
}

describe("ClineHubRuntime", () => {
	const originalDataDir = process.env.CLINE_DATA_DIR;

	beforeEach(() => {
		vi.clearAllMocks();
		coreMock.probeHubServer.mockReset();
		coreMock.uiClients.length = 0;
		coreMock.nodeHubClients.length = 0;
		coreMock.providerSettings.length = 0;
		coreMock.setLastUsedProviderSettings(undefined);
		coreMock.setProviderConfig(undefined);
		coreMock.clearProviderSettings();
		coreMock.resolveProductionHubOwnerContext.mockReturnValue({
			ownerId: "hub-production",
			discoveryPath: "/tmp/prod-discovery.json",
		});
		coreMock.resolveSharedHubOwnerContext.mockReturnValue({
			ownerId: "shared:cline",
			discoveryPath: "/tmp/shared-discovery.json",
		});
	});

	afterEach(() => {
		if (originalDataDir === undefined) {
			delete process.env.CLINE_DATA_DIR;
		} else {
			process.env.CLINE_DATA_DIR = originalDataDir;
		}
	});
	it("sets CLINE_DATA_DIR before spawning the hub and attaches ClineCore + HubUIClient", async () => {
		let dataDirSeenBySpawn: string | undefined;
		coreMock.ensureDetachedHubServer.mockImplementation(async () => {
			dataDirSeenBySpawn = process.env.CLINE_DATA_DIR;
			return { url: "ws://127.0.0.1:25463/hub", authToken: "hub-token" };
		});
		const fakeCline = createFakeCline();
		coreMock.clineCoreCreate.mockResolvedValue(fakeCline);

		const runtime = await ClineHubRuntime.create({
			workspaceRoot: "/repo",
			dataDir: "/tmp/cline-data",
			spawnHub: true,
			displayName: "box",
			logger: silentLogger,
			launcher: makeLauncher(true),
		});

		expect(dataDirSeenBySpawn).toBe("/tmp/cline-data");
		expect(process.env.CLINE_DATA_DIR).toBe("/tmp/cline-data");
		expect(coreMock.ensureDetachedHubServer).toHaveBeenCalledWith("/repo");

		const createOptions = createOptionsOf(coreMock.clineCoreCreate);
		expect(createOptions.clientName).toBe("cline-remote-agent");
		expect(createOptions.backendMode).toBe("hub");
		expect(createOptions.hub).toEqual({
			endpoint: "ws://127.0.0.1:25463/hub",
			authToken: "hub-token",
			clientType: "cline-remote-agent",
			displayName: "box",
			workspaceRoot: "/repo",
		});
		expect(typeof createOptions.capabilities.requestToolApproval).toBe("function");
		expect(fakeCline.subscribe).toHaveBeenCalledTimes(1);

		const uiClient = coreMock.uiClients[0];
		expect(uiClient?.options).toEqual({
			address: "ws://127.0.0.1:25463/hub",
			authToken: "hub-token",
			clientType: "cline-remote-agent",
			displayName: "box",
		});
		expect(uiClient?.connect).toHaveBeenCalledTimes(1);
		expect(uiClient?.subscribeUI).toHaveBeenCalledTimes(1);
		expect(coreMock.providerSettings[0]?.options).toEqual({ dataDir: "/tmp/cline-data" });
		expect(runtime.info).toEqual({
			hubUrl: "ws://127.0.0.1:25463/hub",
			coreVersion: "0.2.3-test",
			healthy: true,
			workspaces: ["/repo"],
		});
	});

	it("wires the requestToolApproval capability to the approval handler (fail-closed)", async () => {
		await createRuntimeHarness();
		const { capabilities } = createOptionsOf(coreMock.clineCoreCreate);
		const request = makeApprovalRequest();

		await expect(capabilities.requestToolApproval(request)).resolves.toEqual({
			approved: false,
			reason: "No approver configured.",
		});

		const runtime2 = (await createRuntimeHarness()).runtime;
		const handler = vi.fn(async (req: ToolApprovalRequest) => ({
			approved: req.toolName === "read_file",
			reason: "ok",
		}));
		runtime2.setApprovalHandler(handler);
		const { capabilities: capabilities2 } = createOptionsOf(coreMock.clineCoreCreate);
		await expect(capabilities2.requestToolApproval(request)).resolves.toEqual({
			approved: true,
			reason: "ok",
		});
		expect(handler).toHaveBeenCalledWith(request);

		runtime2.setApprovalHandler(async () => {
			throw new Error("boom");
		});
		await expect(capabilities2.requestToolApproval(request)).resolves.toEqual({
			approved: false,
			reason: "Approval handler failed: boom",
		});
	});

	it("wires the ask_question tool executor to the question handler (blank fallback)", async () => {
		await createRuntimeHarness();
		const { toolExecutors } = createOptionsOf(coreMock.clineCoreCreate).capabilities;

		await expect(
			toolExecutors.askQuestion("Which?", ["a", "b"], { sessionId: "s1" }),
		).resolves.toBe("");

		const runtime2 = (await createRuntimeHarness()).runtime;
		const handler = vi.fn(
			async (req: { sessionId: string; question: string; options: string[] }) =>
				req.options[0] ?? "",
		);
		runtime2.setQuestionHandler(handler);
		const { toolExecutors: executors2 } = createOptionsOf(coreMock.clineCoreCreate).capabilities;
		await expect(executors2.askQuestion("Which?", ["a", "b"], { sessionId: "s1" })).resolves.toBe(
			"a",
		);
		expect(handler).toHaveBeenCalledWith({
			sessionId: "s1",
			question: "Which?",
			options: ["a", "b"],
		});

		runtime2.setQuestionHandler(async () => {
			throw new Error("boom");
		});
		await expect(executors2.askQuestion("Which?", ["a", "b"], { sessionId: "s1" })).resolves.toBe(
			"",
		);
	});

	it("normalizes core session events for subscribers and drops teammate payloads", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const received: Array<{ sessionId: string; event: unknown }> = [];
		const unsubscribe = runtime.subscribe((event) => received.push(event));

		fakeCline.emit({
			type: "chunk",
			payload: { sessionId: "s1", stream: "agent", chunk: "hello", ts: 1 },
		});
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: { type: "content_start", contentType: "text", text: "streamed" },
			},
		});
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: { type: "content_start", contentType: "text", text: "ignored" },
				teamRole: "teammate",
			},
		});
		fakeCline.emit({ type: "status", payload: { sessionId: "s1", status: "running" } });
		fakeCline.emit({ type: "ended", payload: { sessionId: "s1", reason: "completed", ts: 2 } });
		fakeCline.emit({ type: "hook", payload: { sessionId: "s1", hookEventName: "tool_call" } });

		expect(received).toEqual([
			{ sessionId: "s1", event: { type: "assistant.delta", text: "hello" } },
			{ sessionId: "s1", event: { type: "assistant.delta", text: "streamed" } },
			{ sessionId: "s1", event: { type: "session.status", status: "running" } },
			{ sessionId: "s1", event: { type: "session.ended", reason: "completed" } },
		]);

		unsubscribe();
		fakeCline.emit({
			type: "chunk",
			payload: { sessionId: "s1", stream: "agent", chunk: "after", ts: 3 },
		});
		expect(received).toHaveLength(4);
	});

	it("normalizes team progress and teammate tool identity for subscribers", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const received: Array<{ sessionId: string; event: unknown }> = [];
		runtime.subscribe((event) => received.push(event));

		fakeCline.emit({
			type: "team_progress",
			payload: {
				sessionId: "s1",
				teamName: "cline-remote",
				lifecycle: {
					teamName: "cline-remote",
					sessionId: "s1",
					eventType: "task_started",
					ts: "t",
				},
				summary: {
					teamName: "cline-remote",
					updatedAt: "t",
					members: {
						total: 2,
						byStatus: { idle: 1, running: 1, stopped: 0 },
						leadCount: 1,
						teammateCount: 1,
					},
					tasks: {
						total: 3,
						byStatus: { pending: 2, in_progress: 1, blocked: 0, completed: 0 },
						blockedTaskIds: [],
						readyTaskIds: [],
						completionPct: 0,
					},
				},
			},
		} as unknown as CoreSessionEvent);
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: {
					type: "content_start",
					contentType: "tool",
					toolCallId: "call_sub",
					toolName: "read_file",
					input: { path: "a.ts" },
				},
				teamRole: "teammate",
				teamAgentId: "researcher",
			},
		});
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: { type: "content_start", contentType: "text", text: "teammate chatter" },
				teamRole: "teammate",
				teamAgentId: "researcher",
			},
		});

		expect(received).toEqual([
			{
				sessionId: "s1",
				event: {
					type: "team.progress",
					teamName: "cline-remote",
					lifecycle: {
						teamName: "cline-remote",
						sessionId: "s1",
						eventType: "task_started",
						ts: "t",
					},
					summary: {
						teamName: "cline-remote",
						updatedAt: "t",
						members: {
							total: 2,
							byStatus: { idle: 1, running: 1, stopped: 0 },
							leadCount: 1,
							teammateCount: 1,
						},
						tasks: {
							total: 3,
							byStatus: { pending: 2, in_progress: 1, blocked: 0, completed: 0 },
							blockedTaskIds: [],
							readyTaskIds: [],
							completionPct: 0,
						},
					},
				},
			},
			{
				sessionId: "s1",
				event: {
					type: "tool.started",
					toolCallId: "call_sub",
					toolName: "read_file",
					input: { path: "a.ts" },
					agentId: "researcher",
					teamRole: "teammate",
				},
			},
		]);
	});

	it("emits hub UI notifications with a session id as notice events", async () => {
		const { runtime } = await createRuntimeHarness();
		const uiClient = coreMock.uiClients[0];
		const handlers = uiClient?.subscribeUI.mock.calls[0]?.[0] as
			| {
					onNotify?: (payload: { title: string; body: string; sessionId?: string }) => void;
			  }
			| undefined;
		const received: Array<{ sessionId: string; event: unknown }> = [];
		runtime.subscribe((event) => received.push(event));
		handlers?.onNotify?.({ title: "Attention", body: "Tool needs approval", sessionId: "s9" });
		handlers?.onNotify?.({ title: "Global", body: "No session" });
		expect(received).toEqual([
			{
				sessionId: "s9",
				event: { type: "notice", text: "Attention: Tool needs approval" },
			},
		]);
	});
	it("starts a session with the web start input and dispatches the initial prompt", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notify = vi.fn();
		const result = await runtime.startSession(
			{
				prompt: "fix it",
				mode: "act",
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5",
				autoApproveTools: false,
				reasonLevel: "high",
				maxIterations: 7,
			},
			{ notify },
		);

		expect(result).toEqual({ sessionId: "sess-1" });
		expect(notify).not.toHaveBeenCalled();
		const input = firstArgOf(fakeCline.start);
		expect(input).toMatchObject({
			source: "web",
			interactive: true,
			toolPolicies: { "*": { autoApprove: false } },
			sessionMetadata: {
				source: "web",
				mode: "act",
				systemPrompt: "",
				maxIterations: 7,
				reasonLevel: "high",
				autoApproveTools: false,
			},
		});
		expect(input.config).toMatchObject({
			workspaceRoot: "/repo",
			cwd: "/repo",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			mode: "act",
			thinking: true,
			reasoningEffort: "high",
			maxIterations: 7,
			enableTools: true,
			enableSpawnAgent: false,
			enableAgentTeams: false,
			teamName: "cline-remote",
			checkpoint: { enabled: true },
		});

		await vi.waitFor(() =>
			expect(fakeCline.send).toHaveBeenCalledWith({
				sessionId: "sess-1",
				prompt: "fix it",
				mode: "act",
			}),
		);
	});

	it("forwards userImages on the start input and the first turn of a new session", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notify = vi.fn();
		const image = "data:image/png;base64,AAAA";
		await runtime.startSession(
			{
				prompt: "look at this",
				mode: "act",
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5",
				userImages: [image],
			},
			{ notify },
		);
		expect(firstArgOf(fakeCline.start)).toMatchObject({ userImages: [image] });
		await vi.waitFor(() =>
			expect(fakeCline.send).toHaveBeenCalledWith({
				sessionId: "sess-1",
				prompt: "look at this",
				mode: "act",
				userImages: [image],
			}),
		);
	});

	it("notifies and rejects when the hub refuses to start a session", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.start.mockRejectedValueOnce(new Error("provider not configured"));
		const notify = vi.fn();
		await expect(
			runtime.startSession(
				{ prompt: "hello", mode: "plan", providerId: "anthropic", modelId: "m" },
				{ notify },
			),
		).rejects.toThrow("provider not configured");
		expect(notify).toHaveBeenCalledWith("Failed to start session: provider not configured");
		expect(fakeCline.send).not.toHaveBeenCalled();
	});

	it("sends messages with optional images and emits turn.error when a turn fails", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "continue",
			mode: "act",
			userImages: ["data:image/png;base64,AAAA"],
		});
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "continue",
			mode: "act",
			userImages: ["data:image/png;base64,AAAA"],
		});

		const received: Array<{ sessionId: string; event: unknown }> = [];
		runtime.subscribe((event) => received.push(event));
		fakeCline.send.mockRejectedValueOnce(new Error("rate limited"));
		await expect(
			runtime.sendMessage({ sessionId: "sess-1", prompt: "again", mode: "act" }),
		).rejects.toThrow("rate limited");
		expect(received).toEqual([
			{ sessionId: "sess-1", event: { type: "turn.error", message: "rate limited" } },
		]);
		// No images → the field is omitted from the send input.
		const lastSend = fakeCline.send.mock.calls[fakeCline.send.mock.calls.length - 1]?.[0] as
			| Record<string, unknown>
			| undefined;
		expect(lastSend).not.toHaveProperty("userImages");
	});
	it("passes delivery through to cline.send", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "also run tests",
			mode: "act",
			delivery: "queue",
		});
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "also run tests",
			mode: "act",
			delivery: "queue",
		});

		fakeCline.send.mockClear();
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "stop and do this",
			mode: "plan",
			delivery: "steer",
		});
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "stop and do this",
			mode: "plan",
			delivery: "steer",
		});
	});

	it("wraps pending prompt list/steer/update/delete and maps the views", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const raw = { id: "pp_1", prompt: "Also run tests", delivery: "queue", attachmentCount: 0 };
		const view = { promptId: "pp_1", prompt: "Also run tests", delivery: "queue" };

		fakeCline.pendingPrompts.list.mockResolvedValueOnce([raw]);
		await expect(runtime.listPendingPrompts("sess-1")).resolves.toEqual([view]);
		expect(fakeCline.pendingPrompts.list).toHaveBeenCalledWith({ sessionId: "sess-1" });

		// Omitting promptId uses the hub's atomic steerFirst.
		fakeCline.pendingPrompts.steerFirst.mockResolvedValueOnce({
			sessionId: "sess-1",
			prompts: [raw],
		});
		await expect(runtime.steerPendingPrompt("sess-1")).resolves.toEqual([view]);
		expect(fakeCline.pendingPrompts.steerFirst).toHaveBeenCalledWith({ sessionId: "sess-1" });

		// Steering the head by id also goes through steerFirst.
		fakeCline.pendingPrompts.list.mockResolvedValueOnce([raw]);
		fakeCline.pendingPrompts.steerFirst.mockResolvedValueOnce({
			sessionId: "sess-1",
			prompts: [],
		});
		await expect(runtime.steerPendingPrompt("sess-1", "pp_1")).resolves.toEqual([]);
		expect(fakeCline.pendingPrompts.steerFirst).toHaveBeenCalledTimes(2);

		// A non-head prompt is promoted by marking its delivery as steer.
		fakeCline.pendingPrompts.list.mockResolvedValueOnce([
			raw,
			{ id: "pp_2", prompt: "Later", delivery: "queue", attachmentCount: 0 },
		]);
		fakeCline.pendingPrompts.update.mockResolvedValueOnce({ sessionId: "sess-1", prompts: [] });
		await expect(runtime.steerPendingPrompt("sess-1", "pp_2")).resolves.toEqual([]);
		expect(fakeCline.pendingPrompts.update).toHaveBeenCalledWith({
			sessionId: "sess-1",
			promptId: "pp_2",
			delivery: "steer",
		});

		fakeCline.pendingPrompts.update.mockResolvedValueOnce({
			sessionId: "sess-1",
			prompts: [raw],
		});
		await expect(
			runtime.updatePendingPrompt("sess-1", "pp_1", {
				prompt: "edited",
				mode: "plan",
				delivery: "steer",
			}),
		).resolves.toEqual([view]);
		expect(fakeCline.pendingPrompts.update).toHaveBeenLastCalledWith({
			sessionId: "sess-1",
			promptId: "pp_1",
			prompt: "edited",
			mode: "plan",
			delivery: "steer",
		});

		fakeCline.pendingPrompts.delete.mockResolvedValueOnce({ sessionId: "sess-1", prompts: [] });
		await expect(runtime.removePendingPrompt("sess-1", "pp_1")).resolves.toEqual([]);
		expect(fakeCline.pendingPrompts.delete).toHaveBeenCalledWith({
			sessionId: "sess-1",
			promptId: "pp_1",
		});
	});

	it("reports a clear error when the hub runtime lacks pending-prompt support", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const original = fakeCline.pendingPrompts;
		(fakeCline as unknown as { pendingPrompts: unknown }).pendingPrompts = undefined;
		await expect(runtime.listPendingPrompts("sess-1")).rejects.toThrow(
			/Pending prompts are not supported/,
		);
		(fakeCline as unknown as { pendingPrompts: unknown }).pendingPrompts = original;
	});

	it("maps core pending_prompts and pending_prompt_submitted events for subscribers", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const received: Array<{ sessionId: string; event: unknown }> = [];
		runtime.subscribe((event) => received.push(event));

		fakeCline.emit({
			type: "pending_prompts",
			payload: {
				sessionId: "s1",
				prompts: [{ id: "pp_1", prompt: "Also run tests", delivery: "queue", attachmentCount: 0 }],
			},
		});
		fakeCline.emit({
			type: "pending_prompt_submitted",
			payload: {
				sessionId: "s1",
				id: "pp_1",
				prompt: "Also run tests",
				delivery: "queue",
				attachmentCount: 0,
			},
		});

		expect(received[0]).toEqual({
			sessionId: "s1",
			event: {
				type: "pending.prompts",
				prompts: [{ promptId: "pp_1", prompt: "Also run tests", delivery: "queue" }],
			},
		});
		expect(received[1]).toMatchObject({
			sessionId: "s1",
			event: {
				type: "message.upsert",
				message: { id: "pending-pp_1", role: "user", text: "Also run tests" },
			},
		});
	});

	it("maps session history, details and transcript through the protocol vocabulary", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const record = {
			sessionId: "sess-1",
			status: "idle",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			source: "vscode",
			workspaceRoot: "/repo",
			startedAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T01:00:00.000Z",
			prompt: "Ignored because metadata has a title",
			metadata: {
				title: "Fix the tests",
				mode: "plan",
				reasonLevel: "xhigh",
				usage: { inputTokens: 10, outputTokens: 5, totalCost: 0.01 },
			},
		};
		fakeCline.listHistory.mockResolvedValueOnce([record]);
		fakeCline.get.mockResolvedValueOnce(record);
		fakeCline.readMessages.mockResolvedValueOnce(plainTextHistory);

		const sessions = await runtime.listSessions(10);
		expect(fakeCline.listHistory).toHaveBeenCalledWith({ limit: 10 });
		expect(sessions).toEqual([
			{
				sessionId: "sess-1",
				title: "Fix the tests",
				status: "idle",
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5",
				source: "vscode",
				mode: "plan",
				reasonLevel: "xhigh",
				workspaceRoot: "/repo",
				createdAt: Date.parse("2026-01-01T00:00:00.000Z"),
				updatedAt: Date.parse("2026-01-01T01:00:00.000Z"),
				usage: { inputTokens: 10, outputTokens: 5, totalCost: 0.01 },
			},
		]);
		// `sessions.get` adds the original prompt and raw metadata for the edit-details dialog.
		expect(await runtime.getSession("sess-1")).toEqual({
			...sessions[0],
			prompt: "Ignored because metadata has a title",
			metadata: record.metadata,
		});

		const messages = await runtime.readMessages("sess-1");
		expect(messages).toEqual([
			{ id: "u1", role: "user", text: "Hello", createdAt: 1_000 },
			{ id: "a1", role: "assistant", text: "Hi there", createdAt: 2_000 },
		]);

		fakeCline.listHistory.mockResolvedValueOnce([]);
		await runtime.listSessions();
		expect(fakeCline.listHistory).toHaveBeenLastCalledWith({ limit: 50 });

		fakeCline.get.mockResolvedValueOnce(undefined);
		expect(await runtime.getSession("missing")).toBeUndefined();

		fakeCline.listHistory.mockResolvedValueOnce([
			{ sessionId: "s2", status: "running", prompt: "First line\nsecond line" },
		]);
		expect(await runtime.listSessions()).toEqual([
			{ sessionId: "s2", title: "First line", status: "running" },
		]);
	});

	it("maps session checkpoints onto the summary and caps history at 50", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const history = Array.from({ length: 60 }, (_, index) => ({
			ref: `ref-${index + 1}`,
			createdAt: 1_700_000_000_000 + index,
			runCount: index + 1,
			kind: index % 2 === 0 ? "stash" : "commit",
		}));
		fakeCline.listHistory.mockResolvedValueOnce([
			{
				sessionId: "sess-1",
				metadata: {
					checkpoint: {
						latest: { ...history[59], kind: "stash" },
						history: [
							// Malformed entries are filtered out.
							{ ref: "bad", createdAt: 1, runCount: 0 },
							...history,
						],
					},
				},
			},
			{
				sessionId: "sess-2",
				metadata: { checkpoint: { history: [] } },
			},
		]);
		const sessions = await runtime.listSessions();
		expect(sessions).toHaveLength(2);
		const checkpoints = sessions[0]?.checkpoints;
		expect(checkpoints?.latest).toEqual({
			runCount: 60,
			createdAt: 1_700_000_000_059,
			kind: "stash",
		});
		// The most recent 50 valid entries are kept.
		expect(checkpoints?.history).toHaveLength(50);
		expect(checkpoints?.history[0]).toEqual({
			runCount: 11,
			createdAt: 1_700_000_000_010,
			kind: "stash",
		});
		expect(checkpoints?.history[49]?.runCount).toBe(60);
		// A record with only an empty history exposes no checkpoints.
		expect(sessions[1]?.checkpoints).toBeUndefined();
	});

	it("compares a checkpoint, resolves the session cwd and truncates oversized results", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			cwd: "/custom/work",
			workspaceRoot: "/repo",
		});
		const big = "x".repeat(200 * 1024 + 100);
		fakeCline.compareCheckpoint.mockResolvedValueOnce({
			checkpoint: { ref: "ref-2", createdAt: 1_700_000_000_000, runCount: 2, kind: "commit" },
			cwd: "/custom/work",
			diffs: [
				...Array.from({ length: 55 }, (_, index) => ({
					filePath: `file-${index}.ts`,
					leftContent: "a",
					rightContent: "b",
				})),
			],
		});
		const result = await runtime.compareCheckpoint("sess-1", 2);
		expect(fakeCline.compareCheckpoint).toHaveBeenCalledWith({
			sessionId: "sess-1",
			checkpointRunCount: 2,
			cwd: "/custom/work",
		});
		expect(result.diffs).toHaveLength(50);
		expect(result.truncated).toBe(true);
		expect(result.checkpoint).toEqual({
			runCount: 2,
			createdAt: 1_700_000_000_000,
			kind: "commit",
		});

		fakeCline.get.mockResolvedValueOnce({ sessionId: "sess-1", workspaceRoot: "/repo" });
		fakeCline.compareCheckpoint.mockResolvedValueOnce({
			checkpoint: { ref: "ref-3", createdAt: 1_700_000_000_000, runCount: 3 },
			cwd: "/repo",
			diffs: [{ filePath: "big.txt", leftContent: big, rightContent: "small" }],
		});
		const truncated = await runtime.compareCheckpoint("sess-1", 3);
		expect(fakeCline.compareCheckpoint).toHaveBeenLastCalledWith({
			sessionId: "sess-1",
			checkpointRunCount: 3,
			cwd: "/repo",
		});
		expect(truncated.truncated).toBe(true);
		expect(Buffer.byteLength(truncated.diffs[0]?.leftContent ?? "", "utf8")).toBeLessThanOrEqual(
			200 * 1024,
		);
		expect(truncated.diffs[0]?.rightContent).toBe("small");
	});

	it("restores a checkpoint with and without a forked session id", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({ sessionId: "sess-1", workspaceRoot: "/repo" });
		const workspace = await runtime.restoreCheckpoint("sess-1", 2, {
			workspace: true,
			messages: false,
		});
		expect(fakeCline.restore).toHaveBeenCalledWith({
			sessionId: "sess-1",
			checkpointRunCount: 2,
			restore: { workspace: true, messages: false },
			cwd: "/repo",
		});
		expect(workspace).toEqual({ restored: true });

		fakeCline.get.mockResolvedValueOnce({ sessionId: "sess-1", workspaceRoot: "/repo" });
		fakeCline.restore.mockResolvedValueOnce({
			sessionId: "fork-1",
			checkpoint: { ref: "ref-2", createdAt: 1_700_000_000_000, runCount: 2, kind: "stash" },
			messages: plainTextHistory,
		});
		const forked = await runtime.restoreCheckpoint("sess-1", 2, {
			messages: true,
			workspace: false,
		});
		expect(forked).toEqual({
			sessionId: "fork-1",
			restored: true,
			messages: [
				{ id: "u1", role: "user", text: "Hello", createdAt: 1_000 },
				{ id: "a1", role: "assistant", text: "Hi there", createdAt: 2_000 },
			],
		});
	});

	it("maps abort, stop, delete and metadata updates onto ClineCore", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.abort("sess-1");
		await runtime.stopSession("sess-1");
		expect(fakeCline.abort).toHaveBeenCalledWith("sess-1");
		expect(fakeCline.stop).toHaveBeenCalledWith("sess-1");
		expect(await runtime.deleteSession("sess-1")).toBe(true);
		expect(fakeCline.delete).toHaveBeenCalledWith("sess-1");

		fakeCline.get.mockResolvedValueOnce({ metadata: { title: "Old", keep: 1 } });
		await runtime.updateSessionMetadata("sess-1", { title: "New" });
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: { title: "New", keep: 1 },
		});

		fakeCline.get.mockResolvedValueOnce(undefined);
		await runtime.updateSessionMetadata("sess-2", { tag: "x" });
		expect(fakeCline.update).toHaveBeenLastCalledWith("sess-2", { metadata: { tag: "x" } });
	});

	it("updates a session's title, prompt and merged metadata through cline.update", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.updateSession("sess-1", { title: "New title", prompt: "New prompt" });
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			title: "New title",
			prompt: "New prompt",
		});

		fakeCline.get.mockResolvedValueOnce({ metadata: { keep: 1 } });
		await runtime.updateSession("sess-1", { metadata: { tag: "x" } });
		expect(fakeCline.update).toHaveBeenLastCalledWith("sess-1", {
			metadata: { keep: 1, tag: "x" },
		});

		await runtime.updateSession("sess-2", { title: null, prompt: null, metadata: null });
		expect(fakeCline.update).toHaveBeenLastCalledWith("sess-2", {
			title: null,
			prompt: null,
			metadata: null,
		});
	});

	it("forks a session through the hub session.fork command when available", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
		});
		fakeCline.readMessages.mockResolvedValueOnce(plainTextHistory);
		coreMock.nodeHubCommand.mockResolvedValueOnce({
			version: "v1",
			ok: true,
			payload: { sessionId: "hub-fork" },
		});
		await expect(runtime.forkSession("sess-1")).resolves.toEqual({ sessionId: "hub-fork" });
		expect(coreMock.nodeHubCommand).toHaveBeenCalledWith(
			"session.fork",
			expect.objectContaining({ sessionId: "sess-1", beforeRunCount: 1 }),
		);
		expect(fakeCline.start).not.toHaveBeenCalled();
	});

	it("falls back to a transcript clone when the hub does not support session.fork", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const history = [
			{ id: "u1", role: "user", content: "First", ts: 1_000 },
			{ id: "a1", role: "assistant", content: [{ type: "text", text: "One" }], ts: 2_000 },
			{ id: "u2", role: "user", content: "Second", ts: 3_000 },
			{ id: "a2", role: "assistant", content: [{ type: "text", text: "Two" }], ts: 4_000 },
			{ id: "u3", role: "user", content: "Third", ts: 5_000 },
		];
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			source: "web",
			workspaceRoot: "/repo",
			cwd: "/repo",
			prompt: "First",
			metadata: { title: "Kept", mode: "plan", autoApproveTools: true, reasonLevel: "high" },
		});
		fakeCline.readMessages.mockResolvedValueOnce(history);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "fork-1" });
		coreMock.nodeHubCommand.mockResolvedValueOnce({ version: "v1", ok: false });

		await expect(runtime.forkSession("sess-1", "a1")).resolves.toEqual({ sessionId: "fork-1" });
		expect(coreMock.nodeHubCommand).toHaveBeenCalledWith(
			"session.fork",
			expect.objectContaining({ sessionId: "sess-1", beforeRunCount: 1 }),
		);
		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				source: "web",
				interactive: true,
				initialMessages: history.slice(0, 2),
				toolPolicies: { "*": { autoApprove: true } },
				config: expect.objectContaining({
					providerId: "anthropic",
					modelId: "claude-sonnet-4-5",
					mode: "plan",
					thinking: true,
					reasoningEffort: "high",
					workspaceRoot: "/repo",
					cwd: "/repo",
				}),
				sessionMetadata: expect.objectContaining({
					title: "Kept",
					mode: "plan",
					autoApproveTools: true,
					reasonLevel: "high",
					fork: expect.objectContaining({
						forkedFromSessionId: "sess-1",
						source: "web",
						beforeRunCount: 1,
					}),
				}),
			}),
		);
		// The forked session id is generated by the hub, not reused from the source session.
		const startInput = firstArgOf(fakeCline.start);
		expect(startInput.config).not.toHaveProperty("sessionId");
	});

	it("forks the whole transcript when no message anchor is given", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
		});
		fakeCline.readMessages.mockResolvedValueOnce(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "fork-all" });
		coreMock.nodeHubCommand.mockResolvedValueOnce({ version: "v1", ok: false });

		await expect(runtime.forkSession("sess-1")).resolves.toEqual({ sessionId: "fork-all" });
		expect(firstArgOf(fakeCline.start).initialMessages).toEqual(plainTextHistory);
	});

	it("applies provider/model/reasoning overrides to a hosted session before sending", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({ metadata: { title: "Kept" } });
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "switch model",
			mode: "act",
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			reasonLevel: "xhigh",
		});
		expect(fakeCline.updateSessionConnection).toHaveBeenCalledWith("sess-1", {
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			thinking: true,
			reasoningEffort: "xhigh",
		});
		expect(fakeCline.send).toHaveBeenCalledTimes(1);
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "switch model",
			mode: "act",
		});
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: { title: "Kept", reasonLevel: "xhigh" },
		});

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "off",
			mode: "act",
			reasonLevel: "none",
		});
		expect(fakeCline.updateSessionConnection).toHaveBeenLastCalledWith("sess-1", {
			thinking: false,
			reasoningEffort: null,
		});
	});

	it("rebuilds a hosted session when the requested mode differs", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		// Regression: @cline/core bakes `mode` into the session runtime (plan/act system prompt
		// + tool set); the per-turn `mode` on a send only wraps the user message.
		fakeCline.get.mockResolvedValue({
			sessionId: "sess-1",
			source: "web",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			workspaceRoot: "/repo",
			cwd: "/repo",
			metadata: { mode: "act", autoApproveTools: true, title: "Kept" },
		});
		fakeCline.readLiveMessages.mockResolvedValueOnce(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "sess-1" });

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "plan this",
			mode: "plan",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			reasonLevel: "high",
		});

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				source: "web",
				interactive: true,
				initialMessages: plainTextHistory,
				toolPolicies: { "*": { autoApprove: true } },
				config: expect.objectContaining({
					sessionId: "sess-1",
					providerId: "anthropic",
					modelId: "claude-sonnet-4-5",
					mode: "plan",
					thinking: true,
					reasoningEffort: "high",
					workspaceRoot: "/repo",
				}),
				sessionMetadata: expect.objectContaining({
					title: "Kept",
					mode: "plan",
					autoApproveTools: true,
				}),
			}),
		);
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "plan this",
			mode: "plan",
		});
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({ mode: "plan" }),
		});
	});

	it("does not rebuild a hosted session when the requested mode matches", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({ sessionId: "sess-1", metadata: { mode: "plan" } });

		await runtime.sendMessage({ sessionId: "sess-1", prompt: "next step", mode: "plan" });

		expect(fakeCline.start).not.toHaveBeenCalled();
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "next step",
			mode: "plan",
		});
	});

	it("does not rebuild when the requested auto-approve policy matches", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({
			sessionId: "sess-1",
			metadata: { mode: "act", autoApproveTools: false },
		});

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "still asking",
			mode: "act",
			autoApproveTools: false,
		});

		expect(fakeCline.start).not.toHaveBeenCalled();
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "still asking",
			mode: "act",
		});
	});

	it("rebuilds the runtime and persists metadata when the auto-approve policy flips", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const record = {
			sessionId: "sess-1",
			source: "web",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			workspaceRoot: "/repo",
			cwd: "/repo",
			metadata: { mode: "act", autoApproveTools: false },
		};
		fakeCline.get.mockResolvedValue(record);
		fakeCline.readLiveMessages.mockResolvedValue(plainTextHistory);
		fakeCline.start.mockResolvedValue({ sessionId: "sess-1" });

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "auto now",
			mode: "act",
			autoApproveTools: true,
		});

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				toolPolicies: { "*": { autoApprove: true } },
				sessionMetadata: expect.objectContaining({ mode: "act", autoApproveTools: true }),
			}),
		);
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({ mode: "act", autoApproveTools: true }),
		});
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "auto now",
			mode: "act",
		});

		// Flip back on the next turn (the persisted metadata now says true).
		fakeCline.get.mockResolvedValue({
			...record,
			metadata: { mode: "act", autoApproveTools: true },
		});
		fakeCline.start.mockClear();
		fakeCline.update.mockClear();
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "ask again",
			mode: "act",
			autoApproveTools: false,
		});

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				toolPolicies: { "*": { autoApprove: false } },
				sessionMetadata: expect.objectContaining({ mode: "act", autoApproveTools: false }),
			}),
		);
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({ mode: "act", autoApproveTools: false }),
		});
	});

	it("treats a legacy record without autoApproveTools metadata as asking", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const record = {
			sessionId: "legacy-1",
			source: "web",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			workspaceRoot: "/repo",
			cwd: "/repo",
			metadata: { mode: "act" },
		};
		fakeCline.get.mockResolvedValue(record);
		fakeCline.readLiveMessages.mockResolvedValue(plainTextHistory);
		fakeCline.start.mockResolvedValue({ sessionId: "legacy-1" });

		// Requesting false matches the implicit legacy default: no rebuild.
		await runtime.sendMessage({
			sessionId: "legacy-1",
			prompt: "ask",
			mode: "act",
			autoApproveTools: false,
		});
		expect(fakeCline.start).not.toHaveBeenCalled();

		// Requesting true differs: rebuild and persist.
		await runtime.sendMessage({
			sessionId: "legacy-1",
			prompt: "auto",
			mode: "act",
			autoApproveTools: true,
		});
		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				toolPolicies: { "*": { autoApprove: true } },
				sessionMetadata: expect.objectContaining({ mode: "act", autoApproveTools: true }),
			}),
		);
		expect(fakeCline.update).toHaveBeenCalledWith("legacy-1", {
			metadata: expect.objectContaining({ mode: "act", autoApproveTools: true }),
		});
	});

	it("maps metadata.autoApproveTools onto the session summary", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			metadata: { autoApproveTools: true },
		});
		expect((await runtime.getSession("sess-1"))?.autoApproveTools).toBe(true);

		fakeCline.get.mockResolvedValueOnce({ sessionId: "sess-2", metadata: {} });
		expect((await runtime.getSession("sess-2"))?.autoApproveTools).toBeUndefined();
	});

	it("rebuilds the runtime and persists metadata when the team/subagent flags differ", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const record = {
			sessionId: "sess-1",
			source: "web",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			workspaceRoot: "/repo",
			cwd: "/repo",
			metadata: { mode: "act", autoApproveTools: false, enableTeams: false, enableSubagents: true },
		};
		fakeCline.get.mockResolvedValue(record);
		fakeCline.readLiveMessages.mockResolvedValue(plainTextHistory);
		fakeCline.start.mockResolvedValue({ sessionId: "sess-1" });

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "start a team",
			mode: "act",
			enableTeams: true,
			enableSubagents: false,
		});

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({
					enableAgentTeams: true,
					enableSpawnAgent: false,
				}),
				sessionMetadata: expect.objectContaining({
					mode: "act",
					autoApproveTools: false,
					enableTeams: true,
					enableSubagents: false,
				}),
			}),
		);
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({ enableTeams: true, enableSubagents: false }),
		});

		// Persisted metadata now matches the requested flags: the next turn reuses the runtime.
		fakeCline.get.mockResolvedValue({
			...record,
			metadata: {
				mode: "act",
				autoApproveTools: false,
				enableTeams: true,
				enableSubagents: false,
			},
		});
		fakeCline.start.mockClear();
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "next",
			mode: "act",
			enableTeams: true,
			enableSubagents: false,
		});
		expect(fakeCline.start).not.toHaveBeenCalled();
	});

	it("does not rebuild when the requested team/subagent flags match the defaults", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({
			sessionId: "sess-1",
			source: "web",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			workspaceRoot: "/repo",
			cwd: "/repo",
			metadata: { mode: "act" },
		});

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "plain",
			mode: "act",
			enableTeams: false,
			enableSubagents: false,
		});
		expect(fakeCline.start).not.toHaveBeenCalled();

		// A legacy record without the flags behaves as teams off / subagents off.
		fakeCline.start.mockClear();
		fakeCline.readLiveMessages.mockResolvedValue(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "sess-1" });
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "allow subagents",
			mode: "act",
			enableSubagents: true,
		});
		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({ enableSpawnAgent: true, enableAgentTeams: false }),
				sessionMetadata: expect.objectContaining({
					enableTeams: false,
					enableSubagents: true,
				}),
			}),
		);
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({ enableSubagents: true }),
		});
	});

	it("maps metadata.enableTeams/enableSubagents onto the session summary", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			metadata: { enableTeams: true, enableSubagents: false },
		});
		const enabled = await runtime.getSession("sess-1");
		expect(enabled?.enableTeams).toBe(true);
		expect(enabled?.enableSubagents).toBe(false);

		fakeCline.get.mockResolvedValueOnce({ sessionId: "sess-2", metadata: {} });
		const legacy = await runtime.getSession("sess-2");
		expect(legacy?.enableTeams).toBeUndefined();
		expect(legacy?.enableSubagents).toBeUndefined();
	});

	it("assembles sessions.context from usage, model limits and compaction state", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({
			sessionId: "sess-1",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			metadata: {},
		});
		coreMock.setProviderConfig({ provider: "anthropic" });
		coreMock.getLocalProviderModels.mockResolvedValue({
			providerId: "anthropic",
			models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", contextWindow: 200_000 }],
		});
		fakeCline.getAccumulatedUsage.mockResolvedValue({
			usage: {
				inputTokens: 100,
				outputTokens: 10,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				totalCost: 0.01,
			},
			aggregateUsage: {
				inputTokens: 1_200,
				outputTokens: 300,
				cacheReadTokens: 50,
				cacheWriteTokens: 0,
				totalCost: 0.25,
			},
		});
		fakeCline.readSessionCompactionState.mockResolvedValue({
			version: 1,
			updated_at: "2023-11-14T22:13:20.000Z",
			source_message_count: 42,
			messages: [],
		});

		// A usage agent event (from `usage.updated`) records the last request's input tokens.
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "sess-1",
				event: {
					type: "usage",
					inputTokens: 12_400,
					outputTokens: 300,
					totalInputTokens: 12_400,
					totalOutputTokens: 300,
				},
			},
		});

		await expect(runtime.sessionContext("sess-1")).resolves.toEqual({
			usedTokens: 12_400,
			// Context window only → core's 90% effective-input rule.
			maxInputTokens: 180_000,
			aggregateUsage: {
				inputTokens: 1_200,
				outputTokens: 300,
				cacheReadTokens: 50,
				cacheWriteTokens: 0,
				totalCost: 0.25,
			},
			compaction: { updatedAt: "2023-11-14T22:13:20.000Z", sourceMessageCount: 42 },
		});

		// An explicit maxInputTokens is authoritative (clamped by the context window).
		coreMock.getLocalProviderModels.mockResolvedValue({
			providerId: "anthropic",
			models: [
				{
					id: "claude-sonnet-4-5",
					name: "Claude Sonnet 4.5",
					contextWindow: 200_000,
					maxInputTokens: 150_000,
				},
			],
		});
		expect((await runtime.sessionContext("sess-1")).maxInputTokens).toBe(150_000);

		// Missing record surfaces a clear rpc_failed error.
		fakeCline.get.mockResolvedValueOnce(undefined);
		await expect(runtime.sessionContext("missing")).rejects.toThrow("was not found");
	});

	it("attaches the last request input tokens to turn.done as context", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const events: unknown[] = [];
		runtime.subscribe((event) => events.push(event));
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "sess-1",
				event: {
					type: "usage",
					inputTokens: 8_000,
					outputTokens: 100,
					totalInputTokens: 8_000,
					totalOutputTokens: 100,
				},
			},
		});
		fakeCline.emit({
			type: "agent_event",
			payload: {
				sessionId: "sess-1",
				event: { type: "done", reason: "completed", text: "done", iterations: 1 },
			},
		});
		const done = events.find(
			(event) =>
				typeof event === "object" &&
				event !== null &&
				(event as { event?: { type?: string } }).event?.type === "turn.done",
		) as { event: { context?: unknown } } | undefined;
		expect(done?.event.context).toEqual({ usedTokens: 8_000 });
	});

	it("maps metadata.compaction onto the session summary", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "sess-1",
			metadata: { compaction: { enabled: true, strategy: "basic" } },
		});
		expect((await runtime.getSession("sess-1"))?.compaction).toEqual({
			enabled: true,
			strategy: "basic",
		});
		fakeCline.get.mockResolvedValueOnce({ sessionId: "sess-2", metadata: {} });
		expect((await runtime.getSession("sess-2"))?.compaction).toBeUndefined();
	});

	it("startSession maps compaction onto the start input and metadata", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.startSession(
			{
				prompt: "hello",
				mode: "act",
				providerId: "anthropic",
				modelId: "m",
				compaction: { enabled: true, strategy: "basic" },
			},
			{ notify: vi.fn() },
		);
		const input = firstArgOf(fakeCline.start);
		expect(input.config).toEqual(
			expect.objectContaining({ compaction: { enabled: true, strategy: "basic" } }),
		);
		expect(input.sessionMetadata).toEqual(
			expect.objectContaining({ compaction: { enabled: true, strategy: "basic" } }),
		);
	});

	it("persists compaction settings and rebuilds the runtime on the next turn", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const record = {
			sessionId: "sess-1",
			source: "web",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			workspaceRoot: "/repo",
			cwd: "/repo",
			metadata: { mode: "act", autoApproveTools: false },
		};
		fakeCline.get.mockResolvedValue(record);

		await runtime.startSession(
			{ prompt: "hello", mode: "act", providerId: "anthropic", modelId: "m" },
			{ notify: vi.fn() },
		);
		fakeCline.start.mockClear();
		fakeCline.update.mockClear();

		await runtime.setCompaction("sess-1", { enabled: true, strategy: "basic" });
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({ compaction: { enabled: true, strategy: "basic" } }),
		});
		// Nothing is rebuilt mid-session; the next turn picks the new config up.
		expect(fakeCline.start).not.toHaveBeenCalled();

		const updatedRecord = {
			...record,
			metadata: {
				mode: "act",
				autoApproveTools: false,
				compaction: { enabled: true, strategy: "basic" },
			},
		};
		fakeCline.get.mockResolvedValue(updatedRecord);
		fakeCline.readLiveMessages.mockResolvedValue(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "sess-1" });

		await runtime.sendMessage({ sessionId: "sess-1", prompt: "next", mode: "act" });
		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({ compaction: { enabled: true, strategy: "basic" } }),
				sessionMetadata: expect.objectContaining({
					compaction: { enabled: true, strategy: "basic" },
				}),
			}),
		);

		// The rebuilt runtime now matches the persisted settings: the following turn reuses it.
		fakeCline.start.mockClear();
		await runtime.sendMessage({ sessionId: "sess-1", prompt: "again", mode: "act" });
		expect(fakeCline.start).not.toHaveBeenCalled();

		// Switching strategy triggers another rebuild.
		const switchedRecord = {
			...updatedRecord,
			metadata: { ...updatedRecord.metadata, compaction: { enabled: true, strategy: "agentic" } },
		};
		fakeCline.get.mockResolvedValue(switchedRecord);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "sess-1" });
		await runtime.sendMessage({ sessionId: "sess-1", prompt: "switch", mode: "act" });
		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({ compaction: { enabled: true, strategy: "agentic" } }),
			}),
		);
	});

	it("merges partial setCompaction updates with recorded settings", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({
			sessionId: "sess-1",
			metadata: { compaction: { enabled: true, strategy: "agentic" } },
		});
		await runtime.setCompaction("sess-1", { enabled: false });
		expect(fakeCline.update).toHaveBeenCalledWith("sess-1", {
			metadata: expect.objectContaining({
				compaction: { enabled: false, strategy: "agentic" },
			}),
		});
	});

	it("maps provider catalog contextWindow and maxInputTokens onto model views", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.setProviderConfig({ provider: "anthropic" });
		coreMock.getLocalProviderModels.mockResolvedValue({
			providerId: "anthropic",
			models: [
				{
					id: "claude-sonnet-4-5",
					name: "Claude Sonnet 4.5",
					contextWindow: 200_000,
					maxInputTokens: 180_000,
				},
			],
		});
		await expect(runtime.providerModels("anthropic")).resolves.toEqual([
			{
				id: "claude-sonnet-4-5",
				name: "Claude Sonnet 4.5",
				contextWindow: 200_000,
				maxInputTokens: 180_000,
			},
		]);
	});

	it("starts a session with auto-approve enabled by default", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.startSession(
			{ prompt: "hello", mode: "act", providerId: "anthropic", modelId: "m" },
			{ notify: vi.fn() },
		);
		const input = firstArgOf(fakeCline.start);
		expect(input.toolPolicies).toEqual({ "*": { autoApprove: true } });
		expect(input.sessionMetadata).toEqual(expect.objectContaining({ autoApproveTools: true }));
	});

	it("adopts a session the hub does not host and retries the send", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notHosted = Object.assign(new Error("Unknown session: vscode-1"), {
			code: "session_not_found",
		});
		fakeCline.send.mockRejectedValueOnce(notHosted);
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "vscode-1",
			source: "vscode",
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash-1214",
			cwd: "C:\\repo",
			workspaceRoot: "C:\\repo",
			metadata: { title: "VS Code task" },
		});
		fakeCline.readMessages.mockResolvedValueOnce(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "vscode-1" });

		await runtime.sendMessage({ sessionId: "vscode-1", prompt: "keep going", mode: "act" });

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				source: "vscode",
				interactive: true,
				initialMessages: plainTextHistory,
				toolPolicies: { "*": { autoApprove: false } },
				config: expect.objectContaining({
					sessionId: "vscode-1",
					providerId: "openrouter",
					modelId: "deepseek/deepseek-v4.1-flash-1214",
					mode: "act",
					cwd: "C:\\repo",
					workspaceRoot: "C:\\repo",
					enableTools: true,
					enableSpawnAgent: false,
					enableAgentTeams: false,
					teamName: "cline-remote",
					checkpoint: { enabled: true },
				}),
			}),
		);
		expect(fakeCline.send).toHaveBeenCalledTimes(2);
		expect(fakeCline.send).toHaveBeenLastCalledWith({
			sessionId: "vscode-1",
			prompt: "keep going",
			mode: "act",
		});
	});

	it("prefers explicit overrides when adopting an unhosted session", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notHosted = Object.assign(new Error("Unknown session: vscode-2"), {
			code: "session_not_found",
		});
		fakeCline.updateSessionConnection.mockRejectedValueOnce(notHosted);
		fakeCline.send.mockRejectedValueOnce(notHosted);
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "vscode-2",
			source: "vscode",
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			metadata: { mode: "plan" },
		});
		fakeCline.readMessages.mockResolvedValueOnce(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "vscode-2" });

		await runtime.sendMessage({
			sessionId: "vscode-2",
			prompt: "go",
			mode: "plan",
			providerId: "openai",
			modelId: "gpt-5",
			reasonLevel: "max",
		});

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({
					sessionId: "vscode-2",
					providerId: "openai",
					modelId: "gpt-5",
					mode: "plan",
					thinking: true,
					reasoningEffort: "max",
					workspaceRoot: "/repo",
				}),
			}),
		);
		expect(fakeCline.send).toHaveBeenCalledTimes(2);
	});

	it("tolerates abort/stop for sessions the hub does not host", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notHosted = Object.assign(new Error("Unknown session: vscode-3"), {
			code: "session_not_found",
		});
		fakeCline.abort.mockRejectedValueOnce(notHosted);
		await expect(runtime.abort("vscode-3")).resolves.toBeUndefined();
		fakeCline.stop.mockRejectedValueOnce(notHosted);
		await expect(runtime.stopSession("vscode-3")).resolves.toBeUndefined();
	});

	it("takes over a mirrored session by adopting it into the hub", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notHosted = Object.assign(new Error("Unknown session: vscode-4"), {
			code: "session_not_found",
		});
		fakeCline.updateSessionConnection.mockRejectedValueOnce(notHosted);
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "vscode-4",
			source: "vscode",
			status: "completed",
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash-1214",
			metadata: { mode: "plan", reasonLevel: "high" },
		});
		fakeCline.readMessages.mockResolvedValueOnce(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "vscode-4" });

		await runtime.takeOverSession("vscode-4");

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				source: "vscode",
				interactive: true,
				initialMessages: plainTextHistory,
				config: expect.objectContaining({
					sessionId: "vscode-4",
					providerId: "openrouter",
					modelId: "deepseek/deepseek-v4.1-flash-1214",
					mode: "plan",
					thinking: true,
					reasoningEffort: "high",
				}),
			}),
		);
		expect(fakeCline.send).not.toHaveBeenCalled();
	});

	it("treats take-over as a no-op for hub-hosted sessions", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await runtime.takeOverSession("sess-1");
		expect(fakeCline.updateSessionConnection).toHaveBeenCalledWith("sess-1", {});
		expect(fakeCline.start).not.toHaveBeenCalled();
	});

	it("refuses to take over a session another client is running", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const notHosted = Object.assign(new Error("Unknown session: vscode-5"), {
			code: "session_not_found",
		});
		fakeCline.updateSessionConnection.mockRejectedValueOnce(notHosted);
		fakeCline.get.mockResolvedValueOnce({
			sessionId: "vscode-5",
			source: "vscode",
			status: "running",
			provider: "openrouter",
			model: "deepseek/deepseek-v4.1-flash-1214",
		});
		await expect(runtime.takeOverSession("vscode-5")).rejects.toThrow(/running in another client/);
		expect(fakeCline.start).not.toHaveBeenCalled();
	});

	it("derives catalog current settings and defaults from VS Code state files", async () => {
		const dataDir = mkdtempSync(join(tmpdir(), "cline-remote-data-"));
		writeFileSync(
			join(dataDir, "globalState.json"),
			JSON.stringify({
				actModeApiProvider: "openrouter",
				actModeOpenRouterModelId: "deepseek/deepseek-v4.1-flash-1214",
				actModeReasoningEffort: "xhigh",
			}),
		);
		try {
			const { runtime } = await createRuntimeHarness({ dataDir });
			coreMock.listLocalProviders.mockResolvedValue({
				providers: [{ id: "openrouter", name: "OpenRouter", configured: true, modelList: [] }],
				settingsPath: join(dataDir, "providers.json"),
			});
			coreMock.setProviderSettings("openrouter", {
				provider: "openrouter",
				model: "deepseek/deepseek-v4.1-flash-1214",
				reasoning: { enabled: true, effort: "xhigh" },
			});

			const catalog = await runtime.providerCatalog();
			expect(catalog.providers).toEqual([
				{
					id: "openrouter",
					name: "OpenRouter",
					configured: true,
					models: [],
					currentModelId: "deepseek/deepseek-v4.1-flash-1214",
					currentReasoning: { enabled: true, effort: "xhigh" },
				},
			]);
			expect(catalog.defaults).toEqual({
				providerId: "openrouter",
				modelId: "deepseek/deepseek-v4.1-flash-1214",
				reasonLevel: "xhigh",
			});
		} finally {
			rmSync(dataDir, { recursive: true, force: true });
		}
	});
	it("maps the provider catalog, last-used defaults and provider models", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.listLocalProviders.mockResolvedValue({
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					configured: true,
					modelList: [
						{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", supportsReasoning: true },
					],
				},
				{ id: "openai", name: "OpenAI", configured: false },
			],
			settingsPath: "/tmp/providers.json",
		});
		coreMock.setLastUsedProviderSettings({
			provider: "anthropic",
			model: "claude-sonnet-4-5",
		});

		await expect(runtime.providerCatalog()).resolves.toEqual({
			providers: [
				{
					id: "anthropic",
					name: "Anthropic",
					configured: true,
					models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", supportsReasoning: true }],
				},
				{ id: "openai", name: "OpenAI", configured: false },
			],
			lastUsed: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
			defaults: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
		});
		expect(coreMock.listLocalProviders).toHaveBeenCalledWith(coreMock.providerSettings[0]);

		coreMock.setProviderConfig({ provider: "anthropic" });
		coreMock.getLocalProviderModels.mockResolvedValue({
			providerId: "anthropic",
			models: [
				{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", supportsReasoning: true },
				{ id: "claude-haiku-4-5", name: "claude-haiku-4-5" },
			],
		});
		await expect(runtime.providerModels("anthropic")).resolves.toEqual([
			{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", supportsReasoning: true },
			{ id: "claude-haiku-4-5", name: "claude-haiku-4-5" },
		]);
		expect(coreMock.getLocalProviderModels).toHaveBeenCalledWith("anthropic", {
			provider: "anthropic",
		});
		expect(coreMock.providerSettings[0]?.getProviderConfig).toHaveBeenCalledWith("anthropic");
	});

	it("dispose closes the UI client and ClineCore without stopping the shared hub daemon", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const uiClient = coreMock.uiClients[0];
		const received: unknown[] = [];
		runtime.subscribe((event) => received.push(event));

		await runtime.dispose();
		expect(uiClient?.close).toHaveBeenCalledTimes(1);
		expect(fakeCline.dispose).toHaveBeenCalledTimes(1);
		expect(fakeCline.stop).not.toHaveBeenCalled();
		expect(coreMock.ensureDetachedHubServer).toHaveBeenCalledTimes(1);

		// Idempotent, and no events are delivered after disposal.
		await runtime.dispose();
		expect(fakeCline.dispose).toHaveBeenCalledTimes(1);
		fakeCline.emit({
			type: "chunk",
			payload: { sessionId: "s1", stream: "agent", chunk: "late", ts: 1 },
		});
		expect(received).toEqual([]);

		await expect(runtime.listSessions()).rejects.toMatchObject({ code: "hub_unavailable" });
	});

	it("uses a hub override without discovering or spawning a hub", async () => {
		const fakeCline = createFakeCline();
		coreMock.clineCoreCreate.mockResolvedValue(fakeCline);
		const runtime = await ClineHubRuntime.create({
			workspaceRoot: "/repo",
			hubOverride: { url: "ws://127.0.0.1:4010/hub", authToken: "manual-token" },
			spawnHub: true,
			displayName: "box",
			logger: silentLogger,
		});

		expect(coreMock.ensureDetachedHubServer).not.toHaveBeenCalled();
		expect(coreMock.resolveCompatibleLocalHubUrl).not.toHaveBeenCalled();
		expect(createOptionsOf(coreMock.clineCoreCreate).hub).toMatchObject({
			endpoint: "ws://127.0.0.1:4010/hub",
			authToken: "manual-token",
		});
		expect(runtime.info.hubUrl).toBe("ws://127.0.0.1:4010/hub");
	});

	it("attaches to a discovered hub when spawnHub is false", async () => {
		const fakeCline = createFakeCline();
		coreMock.clineCoreCreate.mockResolvedValue(fakeCline);
		coreMock.resolveCompatibleLocalHubUrl.mockResolvedValue("ws://127.0.0.1:25463/hub");
		coreMock.readHubDiscovery.mockImplementation(async (discoveryPath: string) =>
			discoveryPath === "/tmp/shared-discovery.json"
				? { url: "ws://127.0.0.1:25463/hub/", authToken: "discovered-token" }
				: undefined,
		);

		await ClineHubRuntime.create({
			workspaceRoot: "/repo",
			spawnHub: false,
			displayName: "box",
			logger: silentLogger,
		});

		expect(coreMock.ensureDetachedHubServer).not.toHaveBeenCalled();
		expect(coreMock.resolveCompatibleLocalHubUrl).toHaveBeenCalledWith({
			workspaceRoot: "/repo",
		});
		expect(coreMock.readHubDiscovery).toHaveBeenCalledWith("/tmp/prod-discovery.json");
		expect(coreMock.readHubDiscovery).toHaveBeenCalledWith("/tmp/shared-discovery.json");
		expect(createOptionsOf(coreMock.clineCoreCreate).hub).toMatchObject({
			endpoint: "ws://127.0.0.1:25463/hub",
			authToken: "discovered-token",
		});
	});

	it("throws HubUnavailableError (exit code 5) when no hub can be discovered or spawned", async () => {
		coreMock.resolveCompatibleLocalHubUrl.mockResolvedValue(undefined);
		await expect(
			ClineHubRuntime.create({
				workspaceRoot: "/repo",
				spawnHub: false,
				displayName: "box",
				logger: silentLogger,
			}),
		).rejects.toSatisfy((error: unknown) => {
			return error instanceof HubUnavailableError && error.exitCode === 5;
		});
		expect(coreMock.ensureDetachedHubServer).not.toHaveBeenCalled();

		coreMock.resolveCompatibleLocalHubUrl.mockResolvedValue("ws://127.0.0.1:25463/hub");
		coreMock.readHubDiscovery.mockResolvedValue(undefined);
		await expect(
			ClineHubRuntime.create({
				workspaceRoot: "/repo",
				spawnHub: false,
				displayName: "box",
				logger: silentLogger,
			}),
		).rejects.toBeInstanceOf(HubUnavailableError);

		coreMock.ensureDetachedHubServer.mockRejectedValue(new Error("spawn failed"));
		await expect(
			ClineHubRuntime.create({
				workspaceRoot: "/repo",
				spawnHub: true,
				displayName: "box",
				logger: silentLogger,
				launcher: makeLauncher(true, async () => {
					throw new Error("daemon entry missing");
				}),
			}),
		).rejects.toSatisfy((error: unknown) => {
			return (
				error instanceof HubUnavailableError &&
				error.exitCode === 5 &&
				error.message.includes("spawn failed") &&
				error.message.includes("daemon entry missing")
			);
		});
	});

	it("spawns the shipped hub daemon entrypoint when the built-in spawner is unavailable", async () => {
		// Regression: @cline/core@0.2.3 resolves dist/entry.js (not shipped); the agent must
		// spawn dist/hub/daemon/entry.js itself and wait for the discovery record + probe.
		const fakeCline = createFakeCline();
		coreMock.clineCoreCreate.mockResolvedValue(fakeCline);
		let prodDiscoveryReads = 0;
		coreMock.readHubDiscovery.mockImplementation(async (discoveryPath: string) => {
			if (discoveryPath !== "/tmp/prod-discovery.json") return undefined;
			prodDiscoveryReads += 1;
			// First read is the "is a hub already running?" check; later reads are the poll loop.
			return prodDiscoveryReads >= 2
				? { url: "ws://127.0.0.1:25500/hub", authToken: "spawned-token" }
				: undefined;
		});
		coreMock.probeHubServer.mockResolvedValue({
			protocolVersion: "1",
			host: "127.0.0.1",
			port: 25500,
			url: "ws://127.0.0.1:25500/hub",
		});
		const launcher = makeLauncher(false);

		await ClineHubRuntime.create({
			workspaceRoot: "/repo",
			spawnHub: true,
			displayName: "box",
			logger: silentLogger,
			launcher,
		});

		expect(coreMock.ensureDetachedHubServer).not.toHaveBeenCalled();
		expect(launcher.spawn).toHaveBeenCalledWith("/repo");
		expect(coreMock.probeHubServer).toHaveBeenCalledWith("ws://127.0.0.1:25500/hub", {
			authToken: "spawned-token",
		});
		expect(createOptionsOf(coreMock.clineCoreCreate).hub).toMatchObject({
			endpoint: "ws://127.0.0.1:25500/hub",
			authToken: "spawned-token",
		});
	});

	it("reuses a running hub without spawning when the built-in spawner is unavailable", async () => {
		const fakeCline = createFakeCline();
		coreMock.clineCoreCreate.mockResolvedValue(fakeCline);
		coreMock.readHubDiscovery.mockImplementation(async (discoveryPath: string) =>
			discoveryPath === "/tmp/prod-discovery.json"
				? { url: "ws://127.0.0.1:25600/hub", authToken: "running-token" }
				: undefined,
		);
		coreMock.probeHubServer.mockResolvedValue({
			protocolVersion: "1",
			host: "127.0.0.1",
			port: 25600,
			url: "ws://127.0.0.1:25600/hub",
		});
		const launcher = makeLauncher(false);

		await ClineHubRuntime.create({
			workspaceRoot: "/repo",
			spawnHub: true,
			displayName: "box",
			logger: silentLogger,
			launcher,
		});

		expect(launcher.spawn).not.toHaveBeenCalled();
		expect(createOptionsOf(coreMock.clineCoreCreate).hub).toMatchObject({
			endpoint: "ws://127.0.0.1:25600/hub",
			authToken: "running-token",
		});
	});

	it("probes the hub endpoint for live health", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.probeHubServer.mockResolvedValue({
			protocolVersion: "1",
			host: "127.0.0.1",
			port: 25463,
			url: "ws://127.0.0.1:25463/hub",
		});
		await expect(runtime.healthCheck()).resolves.toBe(true);
		expect(coreMock.probeHubServer).toHaveBeenCalledWith("ws://127.0.0.1:25463/hub", {
			authToken: "hub-token",
		});

		coreMock.probeHubServer.mockResolvedValue(undefined);
		await expect(runtime.healthCheck()).resolves.toBe(false);

		coreMock.probeHubServer.mockRejectedValue(new Error("unreachable"));
		await expect(runtime.healthCheck()).resolves.toBe(false);
	});

	it("re-attaches with the restarted hub's new auth token", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		coreMock.probeHubServer.mockImplementation(
			async (_url: string, options?: { authToken?: string }) =>
				options?.authToken === "new-token"
					? {
							protocolVersion: "1",
							host: "127.0.0.1",
							port: 25463,
							url: "ws://127.0.0.1:25463/hub",
						}
					: undefined,
		);
		coreMock.readHubDiscovery.mockImplementation(async (discoveryPath: string) =>
			discoveryPath === "/tmp/prod-discovery.json"
				? { url: "ws://127.0.0.1:25463/hub", authToken: "new-token" }
				: undefined,
		);
		const secondCline = createFakeCline();
		coreMock.clineCoreCreate.mockResolvedValueOnce(fakeCline).mockResolvedValueOnce(secondCline);

		await expect(runtime.healthCheck()).resolves.toBe(true);

		expect(fakeCline.dispose).toHaveBeenCalled();
		expect(coreMock.clineCoreCreate).toHaveBeenCalledTimes(2);
		expect(createOptionsOf(coreMock.clineCoreCreate).hub).toMatchObject({
			endpoint: "ws://127.0.0.1:25463/hub",
			authToken: "new-token",
		});
		expect(coreMock.uiClients).toHaveLength(2);
		expect(runtime.info.hubUrl).toBe("ws://127.0.0.1:25463/hub");
	});
});

describe("ClineHubRuntime workspaces, file index and slash commands", () => {
	const tempDirs: string[] = [];

	beforeEach(() => {
		vi.clearAllMocks();
		// Reset queued `*Once` implementations left behind by the outer describe's tests.
		coreMock.clineCoreCreate.mockReset();
		coreMock.getFileIndex.mockReset();
		coreMock.getFileIndex.mockImplementation(async () => new Set<string>());
		coreMock.setRuntimeCommands([]);
	});

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("keeps the desktop Hub directory out of the picker and uses each session's folder", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness({
			workspaceRoot: "/internal-hub",
			workspaces: [],
		});
		expect(runtime.info.workspaces).toEqual([]);
		const request = {
			prompt: "fix it",
			mode: "act" as const,
			providerId: "anthropic",
			modelId: "m",
		};
		await expect(runtime.startSession(request, { notify: vi.fn() })).rejects.toThrow(/workspace/i);
		for (const prefix of ["project-a-", "project-b-"]) {
			const folder = mkdtempSync(join(tmpdir(), prefix));
			tempDirs.push(folder);
			await runtime.startSession({ ...request, workspaceRoot: folder }, { notify: vi.fn() });
			expect(fakeCline.start).toHaveBeenLastCalledWith(
				expect.objectContaining({
					config: expect.objectContaining({ workspaceRoot: folder, cwd: folder }),
				}),
			);
		}
	});

	it("advertises configured workspaces and starts sessions in the requested one", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness({
			workspaceRoot: "/repo",
			workspaces: ["/repo", "/other"],
		});
		expect(runtime.info.workspaces).toEqual(["/repo", "/other"]);

		await runtime.startSession(
			{
				prompt: "fix it",
				mode: "act",
				providerId: "anthropic",
				modelId: "m",
				workspaceRoot: "/other",
			},
			{ notify: vi.fn() },
		);
		const input = firstArgOf(fakeCline.start);
		expect(input.config).toMatchObject({ workspaceRoot: "/other", cwd: "/other" });
	});

	it("creates a worktree when worktree: true and starts the session in it", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "cr-worktree-"));
		tempDirs.push(tempRoot);
		const repo = join(tempRoot, "repo");
		mkdirSync(repo, { recursive: true });
		const git = (args: string[]): void => {
			execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
		};
		git(["init"]);
		git(["config", "user.email", "test@example.com"]);
		git(["config", "user.name", "Test User"]);
		writeFileSync(join(repo, "README.md"), "hello\n");
		git(["add", "."]);
		git(["commit", "-m", "initial commit"]);
		const dataDir = join(tempRoot, ".cline", "data");
		const { runtime, fakeCline } = await createRuntimeHarness({
			workspaceRoot: repo,
			workspaces: [repo],
			dataDir,
		});

		const notify = vi.fn();
		const result = await runtime.startSession(
			{
				prompt: "fix it",
				mode: "act",
				providerId: "anthropic",
				modelId: "m",
				workspaceRoot: repo,
				worktree: true,
				worktreeName: "feature",
			},
			{ notify },
		);
		const expectedPath = join(tempRoot, ".cline", "worktrees", "feature");
		expect(result.sessionId).toBe("sess-1");
		expect(existsSync(expectedPath)).toBe(true);
		const input = firstArgOf(fakeCline.start);
		expect(input.config).toMatchObject({ workspaceRoot: expectedPath, cwd: expectedPath });
		expect(input.sessionMetadata).toMatchObject({ worktreeOf: repo });

		const summary = mapSessionRecordToSummary({
			sessionId: "s_1",
			workspaceRoot: expectedPath,
			metadata: { worktreeOf: repo },
		});
		expect(summary.worktreeOf).toBe(repo);
		expect(summary.workspaceRoot).toBe(expectedPath);
	});

	it("adds trust guidance with the worktree path when the hub rejects an untrusted worktree", async () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "cr-worktree-trust-"));
		tempDirs.push(tempRoot);
		const repo = join(tempRoot, "repo");
		mkdirSync(repo, { recursive: true });
		const git = (args: string[]): void => {
			execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
		};
		git(["init"]);
		git(["config", "user.email", "test@example.com"]);
		git(["config", "user.name", "Test User"]);
		writeFileSync(join(repo, "README.md"), "hello\n");
		git(["add", "."]);
		git(["commit", "-m", "initial commit"]);
		const { runtime, fakeCline } = await createRuntimeHarness({
			workspaceRoot: repo,
			workspaces: [repo],
			dataDir: join(tempRoot, ".cline", "data"),
		});
		fakeCline.start.mockRejectedValueOnce(new Error("Workspace is not trusted: /x"));

		await expect(
			runtime.startSession(
				{
					prompt: "fix it",
					mode: "act",
					providerId: "anthropic",
					modelId: "m",
					workspaceRoot: repo,
					worktree: true,
					worktreeName: "trusted",
				},
				{ notify: vi.fn() },
			),
		).rejects.toThrow(/worktree .* must be trusted/i);
	});

	it("accepts a custom absolute workspace directory and rejects invalid ones", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const customDir = mkdtempSync(join(tmpdir(), "cr-workspace-"));
		tempDirs.push(customDir);

		await runtime.startSession(
			{
				prompt: "hi",
				mode: "act",
				providerId: "anthropic",
				modelId: "m",
				workspaceRoot: customDir,
			},
			{ notify: vi.fn() },
		);
		expect(firstArgOf(fakeCline.start).config).toMatchObject({
			workspaceRoot: customDir,
			cwd: customDir,
		});

		const missing = join(customDir, "does-not-exist");
		await expect(
			runtime.startSession(
				{
					prompt: "hi",
					mode: "act",
					providerId: "anthropic",
					modelId: "m",
					workspaceRoot: missing,
				},
				{ notify: vi.fn() },
			),
		).rejects.toThrow(/does not exist on this machine/);
		await expect(
			runtime.startSession(
				{
					prompt: "hi",
					mode: "act",
					providerId: "anthropic",
					modelId: "m",
					workspaceRoot: "relative/dir",
				},
				{ notify: vi.fn() },
			),
		).rejects.toThrow(/must be absolute/);
		expect(fakeCline.start).toHaveBeenCalledTimes(1);
	});

	it("lists workspace files ranked by query with whitespace paths excluded", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.getFileIndex.mockResolvedValueOnce(
			new Set(["src/app.ts", "src/index.ts", "docs/app-guide.md", "my file.txt", "README.md"]),
		);
		const files = await runtime.listWorkspaceFiles({ query: "app", limit: 10 });
		expect(coreMock.getFileIndex).toHaveBeenCalledWith("/repo");
		expect(files).toEqual(["docs/app-guide.md", "src/app.ts"]);
	});

	it("maps workspace runtime commands from the user instruction service", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.setRuntimeCommands([
			{
				id: "release-notes",
				name: "release-notes",
				instructions: "x",
				description: " Draft notes ",
				kind: "workflow",
			},
			{ id: "deploy", name: "deploy", instructions: "y", kind: "skill" },
		]);
		const commands = await runtime.listWorkspaceCommands({});
		expect(commands).toEqual([
			{ name: "release-notes", kind: "workflow", description: "Draft notes" },
			{ name: "deploy", kind: "skill" },
		]);
		coreMock.setRuntimeCommands([]);
	});

	it("lists customisation settings through cline.settings and maps items", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		const snapshot = {
			workflows: [],
			rules: [
				{
					id: "rule-1",
					name: "style-guide",
					path: "/repo/.clinerules/style-guide.md",
					kind: "rule",
					source: "workspace",
					enabled: true,
					toggleable: true,
					agentPlugin: false,
					pluginPath: "/ignored",
				},
			],
			plugins: [
				{
					id: "plugin-1",
					name: "example",
					path: "/srv/plugins/example",
					kind: "plugin",
					source: "workspace-plugin",
					enabled: true,
					pluginName: "example",
					contributions: {
						inspectionStatus: "available",
						capabilities: ["tools"],
						tools: ["lint"],
						skills: ["review"],
						rules: [],
						hooks: ["pre_tool_use"],
						commands: ["check"],
						mcpServers: [],
						providers: [],
					},
				},
			],
			skills: [],
			tools: [],
			mcp: [],
		};
		fakeCline.settings.list.mockResolvedValueOnce(snapshot);

		const result = await runtime.listSettings("/repo");

		expect(fakeCline.settings.list).toHaveBeenCalledWith({ workspaceRoot: "/repo" });
		expect(result.rules).toEqual([
			{
				id: "rule-1",
				name: "style-guide",
				path: "/repo/.clinerules/style-guide.md",
				kind: "rule",
				source: "workspace",
				enabled: true,
				toggleable: true,
			},
		]);
		expect(result.plugins[0]).toMatchObject({
			id: "plugin-1",
			pluginName: "example",
			contributions: {
				tools: ["lint"],
				skills: ["review"],
				hooks: ["pre_tool_use"],
				commands: ["check"],
			},
		});
		expect(result.plugins[0]).not.toHaveProperty("pluginPath");
	});

	it("toggles a customisation item with the resolved workspace", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.settings.toggle.mockResolvedValueOnce({
			snapshot: {
				...EMPTY_SETTINGS_SNAPSHOT,
				rules: [
					{
						id: "rule-1",
						name: "style-guide",
						path: "/repo/.clinerules/style-guide.md",
						kind: "rule",
						source: "workspace",
						enabled: false,
						toggleable: true,
					},
				],
			},
			changedTypes: ["rules", "bogus"],
		});

		const result = await runtime.toggleSetting({
			workspaceRoot: "/repo",
			type: "rules",
			id: "rule-1",
			path: "/repo/.clinerules/style-guide.md",
			name: "style-guide",
			enabled: false,
		});

		expect(fakeCline.settings.toggle).toHaveBeenCalledWith({
			workspaceRoot: "/repo",
			type: "rules",
			id: "rule-1",
			path: "/repo/.clinerules/style-guide.md",
			name: "style-guide",
			enabled: false,
		});
		expect(result.changedTypes).toEqual(["rules"]);
		expect(result.snapshot.rules[0]?.enabled).toBe(false);
	});

	it("creates a workspace rule through settings.create", async () => {
		const { runtime } = await createRuntimeHarness();
		const customDir = mkdtempSync(join(tmpdir(), "cr-settings-create-"));
		tempDirs.push(customDir);

		const created = await runtime.createSetting({
			workspaceRoot: customDir,
			type: "rule",
			name: "Style guide",
		});

		expect(created.path).toBe(join(customDir, ".clinerules", "style-guide.md"));
		expect(existsSync(created.path)).toBe(true);
		expect(readFileSync(created.path, "utf8")).toBe("# Style guide\n");
	});

	it("searches session content through the hub command client and maps hits", async () => {
		const { runtime } = await createRuntimeHarness();
		const longSnippet = `prefix ${"x".repeat(400)}`;
		coreMock.nodeHubCommand.mockResolvedValueOnce({
			version: "v1",
			ok: true,
			payload: {
				hits: [
					{
						sessionId: "sess-1",
						documentId: "doc-1",
						ordinal: 3,
						role: "assistant",
						startedAt: "2024-01-02T03:04:05.000Z",
						workspaceRoot: "/repo",
						title: "Fix the failing test",
						snippet: longSnippet,
						score: 0.91,
					},
					{ documentId: "doc-2", snippet: "missing session" },
				],
			},
		});

		const hits = await runtime.searchSessions({
			query: "failing",
			limit: 10,
			workspaceRoot: "/repo",
		});

		expect(coreMock.nodeHubCommand).toHaveBeenCalledWith("session.search", {
			query: "failing",
			limit: 10,
			workspaceRoot: "/repo",
		});
		expect(coreMock.nodeHubClients[0]?.options).toEqual({
			url: "ws://127.0.0.1:25463/hub",
			authToken: "hub-token",
			clientType: "cline-remote-agent",
			displayName: "test-display",
			workspaceRoot: "/repo",
		});
		expect(coreMock.nodeHubClients[0]?.connect).toHaveBeenCalledTimes(1);
		expect(hits).toEqual([
			{
				sessionId: "sess-1",
				title: "Fix the failing test",
				workspaceRoot: "/repo",
				snippet: `${longSnippet.slice(0, 299).trimEnd()}…`,
				role: "assistant",
				ordinal: 3,
				startedAt: "2024-01-02T03:04:05.000Z",
				score: 0.91,
			},
		]);
		expect(hits[0]?.snippet.length).toBe(300);
		expect(hits[0]).not.toHaveProperty("documentId");

		// The lazily-attached command client is reused across searches.
		coreMock.nodeHubCommand.mockResolvedValueOnce({
			version: "v1",
			ok: true,
			payload: { hits: [] },
		});
		await expect(runtime.searchSessions({ query: "again" })).resolves.toEqual([]);
		expect(coreMock.nodeHubClients).toHaveLength(1);
		expect(coreMock.nodeHubClients[0]?.connect).toHaveBeenCalledTimes(1);
		expect(coreMock.nodeHubCommand).toHaveBeenLastCalledWith("session.search", {
			query: "again",
		});
	});

	it("surfaces hub search failures as rpc_failed search unavailable", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.nodeHubCommand.mockRejectedValueOnce(new Error("Unknown command: session.search"));
		await expect(runtime.searchSessions({ query: "anything" })).rejects.toMatchObject({
			name: "ProtocolError",
			code: "rpc_failed",
			message: "Session search unavailable on this hub.",
		});
	});

	it("resolves built-in slash commands for new and existing sessions", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();

		await runtime.startSession(
			{
				prompt: "/deep-planning migrate the settings page",
				mode: "act",
				providerId: "anthropic",
				modelId: "m",
			},
			{ notify: vi.fn() },
		);
		const input = firstArgOf(fakeCline.start);
		expect(input.config).toMatchObject({ mode: "plan", workspaceRoot: "/repo" });
		expect(input.sessionMetadata).toMatchObject({ mode: "plan" });
		await vi.waitFor(() => expect(fakeCline.send).toHaveBeenCalled());
		const initialSend = fakeCline.send.mock.calls[0]?.[0] as Record<string, unknown>;
		expect(initialSend.mode).toBe("plan");
		expect(String(initialSend.prompt)).toContain("Deep planning mode.");
		expect(String(initialSend.prompt)).toContain("migrate the settings page");

		fakeCline.send.mockClear();
		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "/plan tighten the copy",
			mode: "act",
		});
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "tighten the copy",
			mode: "plan",
		});

		// Unknown `/name` tokens pass through so workspace skills/workflows reach Cline as typed.
		fakeCline.send.mockClear();
		await runtime.sendMessage({ sessionId: "sess-1", prompt: "/release-notes v1.2", mode: "act" });
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "/release-notes v1.2",
			mode: "act",
		});
	});

	it("rebuilds a hosted session when a slash command switches its mode", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.get.mockResolvedValue({
			sessionId: "sess-1",
			source: "web",
			provider: "anthropic",
			model: "m",
			metadata: { mode: "act" },
		});
		fakeCline.readLiveMessages.mockResolvedValueOnce(plainTextHistory);
		fakeCline.start.mockResolvedValueOnce({ sessionId: "sess-1" });

		await runtime.sendMessage({
			sessionId: "sess-1",
			prompt: "/plan tighten the copy",
			mode: "act",
		});

		expect(fakeCline.start).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({ sessionId: "sess-1", mode: "plan" }),
			}),
		);
		expect(fakeCline.send).toHaveBeenCalledWith({
			sessionId: "sess-1",
			prompt: "tighten the copy",
			mode: "plan",
		});
	});

	it("rejects built-in slash commands without a message", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		await expect(
			runtime.startSession(
				{ prompt: "/plan", mode: "act", providerId: "anthropic", modelId: "m" },
				{ notify: vi.fn() },
			),
		).rejects.toThrow(/Add a message after \/plan/);
		expect(fakeCline.start).not.toHaveBeenCalled();

		const received: unknown[] = [];
		runtime.subscribe((event) => received.push(event));
		await expect(
			runtime.sendMessage({ sessionId: "sess-1", prompt: "/act", mode: "plan" }),
		).rejects.toThrow(/Add a message after \/act/);
		expect(received).toEqual([
			{
				sessionId: "sess-1",
				event: { type: "turn.error", message: expect.stringContaining("Add a message after /act") },
			},
		]);
	});

	it("passes pluginIssues from the session start result through to the caller", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.start.mockResolvedValueOnce({
			sessionId: "sess-plugin",
			pluginIssues: [
				{
					name: "broken",
					pluginPath: "/plugins/broken",
					state: "failed",
					reason: "error",
					lastError: {
						phase: "setup",
						message: "boom",
						pluginPath: "/plugins/broken",
						timestamp: 1,
					},
				},
			],
		});

		const started = await runtime.startSession(
			{ prompt: "hi", mode: "act", providerId: "anthropic", modelId: "m" },
			{ notify: vi.fn() },
		);
		expect(started).toEqual({
			sessionId: "sess-plugin",
			pluginIssues: [{ plugin: "broken", reason: "boom" }],
		});

		// A clean start omits pluginIssues entirely.
		const clean = await runtime.startSession(
			{ prompt: "hi again", mode: "act", providerId: "anthropic", modelId: "m" },
			{ notify: vi.fn() },
		);
		expect(clean).toEqual({ sessionId: "sess-1" });
	});

	it("lists and reloads plugins through the hub command client", async () => {
		const { runtime } = await createRuntimeHarness();
		coreMock.nodeHubCommand.mockResolvedValueOnce({
			version: "v1",
			ok: true,
			payload: {
				plugins: [
					{ name: "example", pluginPath: "/plugins/example/index.js", state: "ready" },
					{ name: "off", state: "disabled" },
				],
			},
		});
		await expect(runtime.listPlugins()).resolves.toEqual([
			{ name: "example", status: "ready", path: "/plugins/example/index.js" },
			{ name: "off", status: "disabled" },
		]);
		expect(coreMock.nodeHubCommand).toHaveBeenCalledWith("plugins.list", {});

		coreMock.nodeHubCommand.mockResolvedValueOnce({
			version: "v1",
			ok: true,
			payload: {
				plugins: [{ name: "example", state: "failed", lastError: { message: "bad" } }],
			},
		});
		await expect(runtime.reloadPlugins("example")).resolves.toEqual([
			{ name: "example", status: "error", error: "bad" },
		]);
		expect(coreMock.nodeHubCommand).toHaveBeenLastCalledWith("plugins.reload", {
			plugin: "example",
		});
	});

	it("lists plugin slash commands and runs a command through cline.pluginCommands", async () => {
		const { runtime, fakeCline } = await createRuntimeHarness();
		fakeCline.pluginCommands.list.mockResolvedValueOnce({
			status: "ready",
			commands: [{ name: "check", description: "Run checks" }, { name: "release" }],
		});
		await expect(runtime.pluginCommands("/repo", "sess-1")).resolves.toEqual({
			status: "ready",
			commands: [{ name: "check", description: "Run checks" }, { name: "release" }],
		});
		expect(fakeCline.pluginCommands.list).toHaveBeenCalledWith({
			workspacePath: "/repo",
			sessionId: "sess-1",
		});

		fakeCline.pluginCommands.run.mockResolvedValueOnce({
			reply: "All checks passed.",
			submitPrompt: "Next step",
		});
		await expect(
			runtime.runPluginCommand({ workspaceRoot: "/repo", sessionId: "sess-1", prompt: "/check" }),
		).resolves.toEqual({ reply: "All checks passed.", submitPrompt: "Next step" });
		expect(fakeCline.pluginCommands.run).toHaveBeenCalledWith({
			workspacePath: "/repo",
			sessionId: "sess-1",
			prompt: "/check",
		});

		fakeCline.pluginCommands.run.mockResolvedValueOnce(undefined);
		await expect(
			runtime.runPluginCommand({ workspaceRoot: "/repo", prompt: "/noop" }),
		).resolves.toEqual({});
	});
});
