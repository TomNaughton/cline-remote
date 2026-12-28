import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	type AgentHello,
	type AgentRpcMethod,
	type AgentToServerFrame,
	PROTOCOL_VERSION,
	parseAgentFrame,
	type ServerToAgentFrame,
} from "@cline-remote/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type WebSocket from "ws";
import { WebSocketServer } from "ws";
import type { AgentConfig } from "./config.js";
import { AGENT_EXIT, AgentConnectionError } from "./connection.js";
import { runAgent } from "./index.js";
import { FakeRuntime } from "./test/fake-runtime.js";
import { makeApprovalRequest } from "./test/fixtures.js";

type AgentFrameType = AgentToServerFrame["t"];
type FrameOf<T extends AgentFrameType> = Extract<AgentToServerFrame, { t: T }>;
type RpcReplyFrame = Extract<AgentToServerFrame, { t: "rpc.reply" }>;

interface RelayWaiter {
	predicate: (frame: AgentToServerFrame) => boolean;
	label: string;
	resolve: (frame: AgentToServerFrame) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
}

/**
 * Minimal in-process relay speaking the server side of `/ws/agent` (handshake + rpc frames +
 * approval/bye/ping frames) so `runAgent` can be exercised without booting the Fastify server.
 */
class TestRelay {
	readonly ready: Promise<void>;
	readonly frames: AgentToServerFrame[] = [];
	readonly authorizations: Array<string | undefined> = [];
	private readonly wss: WebSocketServer;
	private readonly waiters: RelayWaiter[] = [];
	private socket: WebSocket | undefined;
	private rpcCounter = 0;

	get url(): string {
		const address = this.wss.address() as AddressInfo | null;
		return `ws://127.0.0.1:${address?.port ?? 0}`;
	}

	constructor(
		private readonly token: string,
		options: { rejectWith?: number } = {},
	) {
		this.wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/ws/agent" });
		this.ready = new Promise<void>((resolve) => {
			this.wss.once("listening", () => resolve());
		});
		this.wss.on("connection", (socket, request) => {
			this.authorizations.push(request.headers.authorization);
			if (options.rejectWith !== undefined) {
				socket.close(options.rejectWith, "rejected");
				return;
			}
			if (request.headers.authorization !== `Bearer ${this.token}`) {
				socket.close(4403, "revoked");
				return;
			}
			this.socket = socket;
			socket.on("message", (data) => {
				let frame: AgentToServerFrame;
				try {
					frame = parseAgentFrame(JSON.parse(data.toString()));
				} catch {
					return;
				}
				this.frames.push(frame);
				if (frame.t === "hello") {
					this.send({
						t: "welcome",
						protocolVersion: PROTOCOL_VERSION,
						machineId: "m_test",
						serverTime: Date.now(),
					});
				}
				this.dispatch(frame);
			});
			socket.on("close", () => {
				if (this.socket === socket) this.socket = undefined;
			});
		});
	}

	private dispatch(frame: AgentToServerFrame): void {
		const index = this.waiters.findIndex((waiter) => waiter.predicate(frame));
		if (index < 0) return;
		const [waiter] = this.waiters.splice(index, 1);
		if (!waiter) return;
		clearTimeout(waiter.timer);
		waiter.resolve(frame);
	}

	/** Resolves with the first matching frame (buffered or future). */
	waitFor<T extends AgentFrameType>(
		type: T,
		predicate?: (frame: FrameOf<T>) => boolean,
		timeoutMs = 4_000,
	): Promise<FrameOf<T>> {
		const match = (frame: AgentToServerFrame): boolean =>
			frame.t === type && (predicate === undefined || predicate(frame as FrameOf<T>));
		const existing = this.frames.findIndex(match);
		if (existing >= 0) {
			const [frame] = this.frames.splice(existing, 1);
			return Promise.resolve(frame as FrameOf<T>);
		}
		return new Promise((resolve, reject) => {
			const waiter: RelayWaiter = {
				predicate: match,
				label: predicate ? `${type} (filtered)` : type,
				resolve: (frame) => resolve(frame as FrameOf<T>),
				reject,
				timer: setTimeout(() => {
					const index = this.waiters.indexOf(waiter);
					if (index >= 0) this.waiters.splice(index, 1);
					reject(new Error(`timed out waiting for ${type} frame`));
				}, timeoutMs),
			};
			this.waiters.push(waiter);
		});
	}

	send(frame: ServerToAgentFrame): void {
		if (this.socket?.readyState !== 1) {
			throw new Error("relay socket is not open");
		}
		this.socket.send(JSON.stringify(frame));
	}

	closeSocket(code = 1006): void {
		this.socket?.terminate();
		void code;
	}

	async rpc(method: AgentRpcMethod, params: unknown): Promise<RpcReplyFrame> {
		const id = `req_${++this.rpcCounter}`;
		this.send({ t: "rpc", id, method, params });
		return this.waitFor("rpc.reply", (frame) => frame.id === id);
	}

	async close(): Promise<void> {
		for (const client of this.wss.clients) client.terminate();
		this.socket = undefined;
		await new Promise<void>((resolve) => this.wss.close(() => resolve()));
	}
}
const TOKEN = "crp_test_token";
const relays: TestRelay[] = [];

function trackRelay(relay: TestRelay): TestRelay {
	relays.push(relay);
	return relay;
}

function buildConfig(server: string, overrides: Partial<AgentConfig> = {}): AgentConfig {
	const workspaceRoot = tmpdir();
	return {
		server,
		token: TOKEN,
		name: "test-agent",
		workspaces: [workspaceRoot],
		workspaceRoot,
		spawnHub: true,
		approvalTimeoutMs: 5_000,
		reconnect: { minMs: 50, maxMs: 200 },
		insecure: false,
		logLevel: "error",
		...overrides,
	};
}

interface Harness {
	relay: TestRelay;
	runtime: FakeRuntime;
	controller: AbortController;
	run: Promise<void>;
}

async function setup(overrides: Partial<AgentConfig> = {}): Promise<Harness> {
	const relay = trackRelay(new TestRelay(TOKEN));
	await relay.ready;
	const runtime = new FakeRuntime({
		info: {
			hubUrl: "ws://127.0.0.1:25463/hub",
			coreVersion: "0.2.3",
			healthy: true,
			workspaces: ["/repo"],
		},
		sessions: [{ sessionId: "sess-0", title: "Existing", status: "idle", workspaceRoot: "/repo" }],
		providers: [{ id: "anthropic", name: "Anthropic", configured: true }],
		models: { anthropic: [{ id: "m1", name: "Model 1" }] },
		lastUsed: { providerId: "anthropic", modelId: "m1" },
		workspaceFiles: ["README.md", "src/index.ts"],
		workspaceCommands: [{ name: "release-notes", kind: "workflow", description: "Draft notes" }],
		sessionSearchHits: [
			{
				sessionId: "sess-0",
				title: "Existing",
				workspaceRoot: "/repo",
				snippet: "the failing test is in index.test.ts",
				role: "assistant",
				ordinal: 2,
				score: 0.8,
			},
		],
	});
	const controller = new AbortController();
	const run = runAgent(buildConfig(relay.url, overrides), {
		createRuntime: async () => runtime,
		signal: controller.signal,
	});
	const hello: AgentHello = await relay.waitFor("hello");
	expect(hello.name).toBe("test-agent");
	expect(relay.authorizations[0]).toBe(`Bearer ${TOKEN}`);
	// Round-trip one shell RPC so the agent has processed `welcome` before the test starts.
	expectOk(await relay.rpc("hub.status", {}));
	return { relay, runtime, controller, run };
}

function expectOk(reply: RpcReplyFrame): Record<string, unknown> {
	expect(reply.ok).toBe(true);
	if (!reply.ok) throw new Error(`expected ok reply, got ${JSON.stringify(reply.error)}`);
	return (typeof reply.result === "object" && reply.result !== null ? reply.result : {}) as Record<
		string,
		unknown
	>;
}

describe("runAgent", () => {
	afterEach(async () => {
		for (const relay of relays.splice(0)) await relay.close();
	});

	it("answers shell and runtime RPCs end-to-end and disposes on abort", async () => {
		const { relay, runtime, controller, run } = await setup();

		const status = expectOk(await relay.rpc("hub.status", {}));
		expect(status).toEqual({
			healthy: true,
			hubUrl: "ws://127.0.0.1:25463/hub",
			coreVersion: "0.2.3",
			workspaceRoot: "/repo",
		});

		expect(expectOk(await relay.rpc("approvals.pending", {}))).toEqual({ approvals: [] });
		expect(expectOk(await relay.rpc("questions.pending", {}))).toEqual({ questions: [] });

		const sessions = expectOk(await relay.rpc("sessions.list", { limit: 5 }));
		expect(sessions.sessions).toEqual([
			{ sessionId: "sess-0", title: "Existing", status: "idle", workspaceRoot: "/repo" },
		]);
		expect(runtime.calls.some((call) => call.method === "listSessions")).toBe(true);

		expect(expectOk(await relay.rpc("sessions.get", { sessionId: "sess-0" }))).toEqual({
			session: { sessionId: "sess-0", title: "Existing", status: "idle", workspaceRoot: "/repo" },
		});
		expect(expectOk(await relay.rpc("sessions.get", { sessionId: "missing" }))).toEqual({});
		expect(expectOk(await relay.rpc("sessions.search", { query: "failing", limit: 5 }))).toEqual({
			hits: [
				{
					sessionId: "sess-0",
					title: "Existing",
					workspaceRoot: "/repo",
					snippet: "the failing test is in index.test.ts",
					role: "assistant",
					ordinal: 2,
					score: 0.8,
				},
			],
		});
		expect(runtime.calls.some((call) => call.method === "searchSessions")).toBe(true);
		expect(expectOk(await relay.rpc("sessions.messages", { sessionId: "sess-0" }))).toEqual({
			messages: [],
		});
		expect(expectOk(await relay.rpc("sessions.takeOver", { sessionId: "sess-0" }))).toEqual({
			ok: true,
		});
		expect(runtime.calls.some((call) => call.method === "takeOverSession")).toBe(true);

		const catalog = expectOk(await relay.rpc("providers.catalog", {}));
		expect(catalog).toEqual({
			providers: [{ id: "anthropic", name: "Anthropic", configured: true }],
			lastUsed: { providerId: "anthropic", modelId: "m1" },
		});
		expect(expectOk(await relay.rpc("providers.models", { providerId: "anthropic" }))).toEqual({
			models: [{ id: "m1", name: "Model 1" }],
		});

		expect(expectOk(await relay.rpc("workspace.files", { query: "src", limit: 10 }))).toEqual({
			files: ["src/index.ts"],
		});
		expect(expectOk(await relay.rpc("workspace.commands", {}))).toEqual({
			commands: [{ name: "release-notes", kind: "workflow", description: "Draft notes" }],
		});
		const dirs = expectOk(await relay.rpc("workspace.dirs", { path: tmpdir() }));
		expect(dirs.path).toBe(path.resolve(tmpdir()));
		expect(Array.isArray(dirs.entries)).toBe(true);

		expect(
			expectOk(
				await relay.rpc("sessions.updateMetadata", {
					sessionId: "sess-0",
					metadata: { pinned: true },
				}),
			),
		).toEqual({ ok: true });
		expect(runtime.metadata["sess-0"]).toEqual({ pinned: true });

		expect(expectOk(await relay.rpc("sessions.abort", { sessionId: "sess-0" }))).toEqual({
			ok: true,
		});
		expect(expectOk(await relay.rpc("sessions.stop", { sessionId: "sess-0" }))).toEqual({
			ok: true,
		});
		expect(expectOk(await relay.rpc("sessions.delete", { sessionId: "sess-0" }))).toEqual({
			deleted: true,
		});

		controller.abort();
		await run;
		expect(runtime.disposed).toBe(true);
	});
	it("streams session events, routes tool approvals over the relay, and dispatches sessions.send", async () => {
		const { relay, runtime, controller, run } = await setup();
		runtime.onStartSession = async (params, _ctx, sessionId) => {
			runtime.emit(sessionId, { type: "session.status", status: "running" });
			runtime.emit(sessionId, { type: "assistant.delta", text: `working on ${params.prompt}` });
			runtime.emit(sessionId, {
				type: "tool.started",
				toolCallId: "call_1",
				toolName: "read_file",
				input: { path: "a.ts" },
			});
		};

		const created = expectOk(
			await relay.rpc("sessions.create", {
				prompt: "read a.ts",
				mode: "act",
				providerId: "anthropic",
				modelId: "m1",
			}),
		);
		const sessionId = String(created.sessionId);
		expect(sessionId).toBe("fake-session-1");

		const first = await relay.waitFor("session.event", (frame) => frame.seq === 1);
		expect(first.sessionId).toBe(sessionId);
		expect(first.event).toEqual({ type: "session.status", status: "running" });
		const second = await relay.waitFor("session.event", (frame) => frame.seq === 2);
		expect(second.event).toEqual({ type: "assistant.delta", text: "working on read a.ts" });
		const third = await relay.waitFor("session.event", (frame) => frame.seq === 3);
		expect(third.event).toMatchObject({ type: "tool.started", toolName: "read_file" });

		const approvalPromise = runtime.requestApproval(
			makeApprovalRequest({ sessionId, toolName: "read_file" }),
		);
		const requested = await relay.waitFor("approval.requested");
		expect(requested.sessionId).toBe(sessionId);
		expect(requested.request.toolName).toBe("read_file");
		expect(requested.request).not.toHaveProperty("approvalId");

		const pending = expectOk(await relay.rpc("approvals.pending", {}));
		expect(pending.approvals).toEqual([
			expect.objectContaining({ approvalId: requested.approvalId, sessionId }) as unknown,
		]);

		relay.send({
			t: "approval.response",
			approvalId: requested.approvalId,
			approved: true,
			reason: "looks safe",
		});
		await expect(approvalPromise).resolves.toEqual({ approved: true, reason: "looks safe" });

		runtime.emit(sessionId, {
			type: "tool.completed",
			toolCallId: "call_1",
			toolName: "read_file",
			status: "completed",
			output: "file body",
		});
		runtime.emit(sessionId, { type: "turn.done", finishReason: "completed", iterations: 2 });
		const completed = await relay.waitFor("session.event", (frame) => frame.seq === 4);
		expect(completed.event).toMatchObject({ type: "tool.completed", status: "completed" });
		const done = await relay.waitFor("session.event", (frame) => frame.seq === 5);
		expect(done.event).toEqual({ type: "turn.done", finishReason: "completed", iterations: 2 });

		// `sessions.send` is a dispatch: the reply is immediate and the turn streams afterwards.
		runtime.onSendMessage = (params, activeRuntime) => {
			activeRuntime.emit(params.sessionId, { type: "assistant.delta", text: "continuing" });
			activeRuntime.emit(params.sessionId, { type: "turn.done", finishReason: "completed" });
		};
		const sendReply = await relay.rpc("sessions.send", {
			sessionId,
			prompt: "again",
			mode: "act",
		});
		expect(expectOk(sendReply)).toEqual({ accepted: true });
		const sixth = await relay.waitFor("session.event", (frame) => frame.seq === 6);
		expect(sixth.event).toEqual({ type: "assistant.delta", text: "continuing" });
		const seventh = await relay.waitFor("session.event", (frame) => frame.seq === 7);
		expect(seventh.event).toMatchObject({ type: "turn.done" });

		controller.abort();
		await run;
		expect(runtime.disposed).toBe(true);
	});
	it("routes ask_question requests and resolves them with question.response", async () => {
		const { relay, runtime, controller, run } = await setup();
		const answerPromise = runtime.requestQuestion({
			sessionId: "sess-1",
			question: "Which file?",
			options: ["a.ts", "b.ts"],
		});

		const requested = await relay.waitFor("question.request");
		expect(requested.questionId.startsWith("question_")).toBe(true);
		expect(requested.sessionId).toBe("sess-1");
		expect(requested.question).toBe("Which file?");
		expect(requested.options).toEqual(["a.ts", "b.ts"]);

		const pending = expectOk(await relay.rpc("questions.pending", {}));
		expect(pending.questions).toEqual([
			expect.objectContaining({ questionId: requested.questionId, sessionId: "sess-1" }),
		]);

		relay.send({
			t: "question.response",
			questionId: requested.questionId,
			sessionId: "sess-1",
			answer: "b.ts",
			answeredBy: "browser_1",
		});
		await expect(answerPromise).resolves.toBe("b.ts");
		expect(expectOk(await relay.rpc("questions.pending", {}))).toEqual({ questions: [] });

		controller.abort();
		await run;
	});

	it("resolves a pending question with a blank answer when the session stops", async () => {
		const { relay, runtime, controller, run } = await setup();
		const answerPromise = runtime.requestQuestion({
			sessionId: "sess-0",
			question: "Which file?",
			options: ["a.ts", "b.ts"],
		});
		await relay.waitFor("question.request");

		expect(expectOk(await relay.rpc("sessions.stop", { sessionId: "sess-0" }))).toEqual({
			ok: true,
		});
		await expect(answerPromise).resolves.toBe("");

		controller.abort();
		await run;
	});

	it("times out unanswered approvals and reports the resolved frame to the relay", async () => {
		const { relay, runtime, controller, run } = await setup({ approvalTimeoutMs: 60 });
		runtime.onStartSession = async (_params, _ctx, sessionId) => {
			runtime.emit(sessionId, { type: "assistant.delta", text: "starting" });
		};
		const created = expectOk(
			await relay.rpc("sessions.create", {
				prompt: "go",
				mode: "act",
				providerId: "anthropic",
				modelId: "m1",
			}),
		);
		const sessionId = String(created.sessionId);

		const approvalPromise = runtime.requestApproval(makeApprovalRequest({ sessionId }));
		const requested = await relay.waitFor("approval.requested");
		await expect(approvalPromise).resolves.toEqual({
			approved: false,
			reason: "Approval request timed out.",
		});
		const resolved = await relay.waitFor("approval.resolved");
		expect(resolved).toEqual({
			t: "approval.resolved",
			approvalId: requested.approvalId,
			approved: false,
			reason: "timeout",
		});

		controller.abort();
		await run;
	});

	it("rejects pending approvals when the relay disconnects and reconnects", async () => {
		const { relay, runtime, controller, run } = await setup();
		const approvalPromise = runtime.requestApproval(
			makeApprovalRequest({ sessionId: "fake-session-9" }),
		);
		await relay.waitFor("approval.requested");

		relay.closeSocket();
		await expect(approvalPromise).resolves.toEqual({
			approved: false,
			reason: "Agent disconnected from relay.",
		});
		// Reconnects with the same token.
		await relay.waitFor("hello");

		controller.abort();
		await run;
		expect(runtime.disposed).toBe(true);
	});

	it("stops with exit code 4 when the relay rejects the pairing token (4403)", async () => {
		const relay = trackRelay(new TestRelay(TOKEN, { rejectWith: 4403 }));
		await relay.ready;
		const runtime = new FakeRuntime();
		const controller = new AbortController();
		const run = runAgent(buildConfig(relay.url), {
			createRuntime: async () => runtime,
			signal: controller.signal,
		});
		await expect(run).rejects.toSatisfy(
			(error: unknown) =>
				error instanceof AgentConnectionError &&
				error.exitCode === AGENT_EXIT.tokenRevoked &&
				error.fatal,
		);
		expect(runtime.disposed).toBe(true);
		expect(relay.authorizations[0]).toBe(`Bearer ${TOKEN}`);
	});

	it("shuts down cleanly when the relay sends bye", async () => {
		const { relay, runtime, run } = await setup();
		relay.send({ t: "bye", reason: "server_shutdown" });
		await run;
		expect(runtime.disposed).toBe(true);
	});

	it("reports hub health transitions as status frames and live hub.status answers", async () => {
		const relay = trackRelay(new TestRelay(TOKEN));
		await relay.ready;
		const runtime = new FakeRuntime();
		let healthy = true;
		runtime.healthCheck = async () => healthy;
		const controller = new AbortController();
		const run = runAgent(buildConfig(relay.url), {
			createRuntime: async () => runtime,
			signal: controller.signal,
			healthCheckIntervalMs: 20,
		});
		await relay.waitFor("hello");
		expect(expectOk(await relay.rpc("hub.status", {})).healthy).toBe(true);

		healthy = false;
		const down = await relay.waitFor("status", (frame) => frame.hubHealthy === false);
		expect(down).toEqual({ t: "status", hubHealthy: false });
		expect(expectOk(await relay.rpc("hub.status", {})).healthy).toBe(false);

		healthy = true;
		const recovered = await relay.waitFor("status", (frame) => frame.hubHealthy === true);
		expect(recovered).toEqual({ t: "status", hubHealthy: true });

		controller.abort();
		await run;
	});
});
