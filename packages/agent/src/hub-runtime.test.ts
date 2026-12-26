import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreSessionEvent, ToolApprovalRequest, ToolApprovalResult } from "@cline/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ClineHubRuntime,
	type ClineHubRuntimeOptions,
	HubUnavailableError,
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
	return {
		ClineCore: { create: coreMock.clineCoreCreate },
		CORE_BUILD_VERSION: "0.2.3-test",
		HubUIClient,
		ProviderSettingsManager,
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
		start: vi.fn(async (_input: unknown) => ({ sessionId: "sess-1" })),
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
			enableSpawnAgent: true,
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
		expect(await runtime.getSession("sess-1")).toEqual(sessions[0]);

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
					enableSpawnAgent: true,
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
});
