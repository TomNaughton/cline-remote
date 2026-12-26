import { PROTOCOL_VERSION, ProtocolError } from "@cline-remote/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AGENT_EXIT,
	AgentConnectionClient,
	type AgentConnectionClientConfig,
	type AgentConnectionDeps,
	AgentConnectionError,
	type AgentSocketFactory,
	type AgentSocketLike,
	type AgentSocketOptions,
} from "./connection.js";
import type { AgentLogger } from "./logger.js";

const silentLogger: AgentLogger = {
	debug() {},
	info() {},
	warn() {},
	error() {},
};

type Listener = (...args: unknown[]) => void;

/** In-memory stand-in for `ws.WebSocket` used to drive the connection state machine. */
class FakeSocket {
	readyState = 0;
	readonly sent: string[] = [];
	closedWith: { code?: number; reason?: string } | undefined;
	terminated = false;
	private readonly listeners = new Map<string, Listener[]>();

	constructor(
		readonly url: string,
		readonly options: AgentSocketOptions,
	) {}

	send(data: string): void {
		this.sent.push(data);
	}

	close(code?: number, reason?: string): void {
		this.closedWith = { code, reason };
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.emit("close", code ?? 1000, Buffer.from(reason ?? ""));
	}

	terminate(): void {
		if (this.terminated) return;
		this.terminated = true;
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.emit("close", 1006, Buffer.from(""));
	}

	on(event: string, listener: Listener): void {
		const list = this.listeners.get(event) ?? [];
		list.push(listener);
		this.listeners.set(event, list);
	}

	emit(event: string, ...args: unknown[]): void {
		for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
	}

	open(): void {
		this.readyState = 1;
		this.emit("open");
	}

	receive(frame: unknown): void {
		this.emit("message", Buffer.from(JSON.stringify(frame)));
	}

	serverClose(code: number, reason = ""): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.emit("close", code, Buffer.from(reason));
	}

	frameList(): Record<string, unknown>[] {
		return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
	}

	findFrame(
		predicate: (frame: Record<string, unknown>) => boolean,
	): Record<string, unknown> | undefined {
		return this.frameList().find(predicate);
	}
}

function welcome(protocolVersion: string = PROTOCOL_VERSION): Record<string, unknown> {
	return { t: "welcome", protocolVersion, machineId: "m_1", serverTime: 1_000 };
}

interface Harness {
	client: AgentConnectionClient;
	sockets: FakeSocket[];
}

function createHarness(
	overrides: Partial<AgentConnectionClientConfig> = {},
	deps: Partial<AgentConnectionDeps> = {},
): Harness {
	const sockets: FakeSocket[] = [];
	const createSocket: AgentSocketFactory = (url, options) => {
		const socket = new FakeSocket(url, options);
		sockets.push(socket);
		return socket as unknown as AgentSocketLike;
	};
	const client = new AgentConnectionClient(
		{
			server: "http://relay.test:8080/",
			token: "crp_test_token",
			insecure: false,
			logger: silentLogger,
			name: "unit-agent",
			info: () => ({
				hubUrl: "ws://127.0.0.1:25463/hub",
				coreVersion: "0.2.3",
				healthy: true,
				workspaces: ["/repo"],
			}),
			agentVersion: "1.2.3",
			heartbeatMs: 1_000,
			livenessMs: 3_000,
			backoff: { minMs: 1_000, maxMs: 8_000 },
			...overrides,
		},
		{ createSocket, random: () => 0.5, ...deps },
	);
	return { client, sockets };
}

async function acceptWelcome(socket: FakeSocket): Promise<void> {
	socket.open();
	socket.receive(welcome());
	await flushMicrotasks();
}

async function connectWelcome(harness: Harness): Promise<FakeSocket> {
	const pending = harness.client.connect();
	const socket = harness.sockets[harness.sockets.length - 1];
	if (!socket) throw new Error("no socket was created");
	socket.open();
	socket.receive(welcome());
	await pending;
	return socket;
}

async function flushMicrotasks(): Promise<void> {
	await vi.advanceTimersByTimeAsync(0);
}
describe("AgentConnectionClient", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("connects with the bearer token and performs hello/welcome", async () => {
		const harness = createHarness();
		const pending = harness.client.connect();
		expect(harness.sockets).toHaveLength(1);
		const socket = harness.sockets[0];
		if (!socket) throw new Error("missing socket");
		expect(socket.url).toBe("ws://relay.test:8080/ws/agent");
		expect(socket.options.headers.authorization).toBe("Bearer crp_test_token");
		expect(socket.options.rejectUnauthorized).toBe(true);
		expect(harness.client.connected).toBe(false);

		socket.open();
		const hello = socket.frameList()[0];
		expect(hello).toMatchObject({
			t: "hello",
			protocolVersion: PROTOCOL_VERSION,
			agentVersion: "1.2.3",
			name: "unit-agent",
			workspaces: ["/repo"],
			hub: { healthy: true, url: "ws://127.0.0.1:25463/hub", coreVersion: "0.2.3" },
		});
		expect(typeof hello?.hostname).toBe("string");
		expect(harness.client.connected).toBe(false);

		socket.receive(welcome());
		await pending;
		expect(harness.client.connected).toBe(true);
	});

	it("accepts ws(s) URLs and disables TLS verification when --insecure is set", () => {
		const harness = createHarness({ server: "wss://relay.example.com/prefix", insecure: true });
		void harness.client.connect();
		const socket = harness.sockets[0];
		expect(socket?.url).toBe("wss://relay.example.com/prefix/ws/agent");
		expect(socket?.options.rejectUnauthorized).toBe(false);
	});

	it("rejects a fatal protocol mismatch in welcome with exit code 3 and never reconnects", async () => {
		const harness = createHarness();
		const onFatal = vi.fn();
		harness.client.onFatal(onFatal);
		const pending = harness.client.connect();
		const socket = harness.sockets[0];
		if (!socket) throw new Error("missing socket");
		socket.open();
		socket.receive(welcome("2"));

		await expect(pending).rejects.toBeInstanceOf(AgentConnectionError);
		await expect(pending).rejects.toMatchObject({
			exitCode: AGENT_EXIT.protocolMismatch,
			fatal: true,
		});
		expect(onFatal).toHaveBeenCalledWith(
			expect.objectContaining({ exitCode: AGENT_EXIT.protocolMismatch }),
		);
		expect(harness.client.connected).toBe(false);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(harness.sockets).toHaveLength(1);
	});

	it("stops without reconnecting on a 4403 close (revoked token, exit code 4)", async () => {
		const harness = createHarness();
		const onFatal = vi.fn();
		harness.client.onFatal(onFatal);
		harness.client.start();
		const socket = harness.sockets[0];
		if (!socket) throw new Error("missing socket");
		socket.open();
		socket.serverClose(4403, "revoked");
		await flushMicrotasks();

		expect(onFatal).toHaveBeenCalledWith(
			expect.objectContaining({ exitCode: AGENT_EXIT.tokenRevoked }),
		);
		expect(harness.client.fatal?.exitCode).toBe(AGENT_EXIT.tokenRevoked);
		expect(harness.client.connected).toBe(false);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(harness.sockets).toHaveLength(1);
	});

	it("stops without reconnecting on a 4400 close during the handshake (exit code 3)", async () => {
		const harness = createHarness();
		const onFatal = vi.fn();
		harness.client.onFatal(onFatal);
		harness.client.start();
		const socket = harness.sockets[0];
		if (!socket) throw new Error("missing socket");
		socket.open();
		socket.serverClose(4400, "protocol_mismatch");
		await flushMicrotasks();

		expect(onFatal).toHaveBeenCalledWith(
			expect.objectContaining({ exitCode: AGENT_EXIT.protocolMismatch }),
		);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(harness.sockets).toHaveLength(1);
	});

	it("stops without reconnecting when a connected socket closes with 4403", async () => {
		const harness = createHarness();
		const onDisconnect = vi.fn();
		const onFatal = vi.fn();
		harness.client.onDisconnect(onDisconnect);
		harness.client.onFatal(onFatal);
		harness.client.start();
		const socket = harness.sockets[0];
		if (!socket) throw new Error("missing socket");
		await acceptWelcome(socket);
		socket.serverClose(4403, "revoked");
		await flushMicrotasks();

		expect(onFatal).toHaveBeenCalledWith(
			expect.objectContaining({ exitCode: AGENT_EXIT.tokenRevoked }),
		);
		expect(onDisconnect).toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(120_000);
		expect(harness.sockets).toHaveLength(1);
	});
	it("reconnects after a 1006 drop and after a 4409 replacement", async () => {
		const harness = createHarness();
		const onDisconnect = vi.fn();
		harness.client.onDisconnect(onDisconnect);
		harness.client.start();
		const first = harness.sockets[0];
		if (!first) throw new Error("missing socket");
		await acceptWelcome(first);
		first.serverClose(1006);
		await flushMicrotasks();
		expect(onDisconnect).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(harness.sockets).toHaveLength(2);
		const second = harness.sockets[1];
		if (!second) throw new Error("missing second socket");
		second.open();
		second.receive(welcome());
		await flushMicrotasks();
		expect(harness.client.connected).toBe(true);

		second.serverClose(4409, "machine_replaced");
		await flushMicrotasks();
		expect(onDisconnect).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(harness.sockets).toHaveLength(3);
	});

	it("reconnects with capped exponential backoff (jitter fixed at 1.0)", async () => {
		const harness = createHarness({}, { random: () => 0.5 });
		harness.client.start();
		expect(harness.sockets).toHaveLength(1);

		// Each attempt fails before welcome; delays are 1000, 2000, 4000, 8000, 8000 ms.
		const failAndWait = async (before: number, delay: number): Promise<void> => {
			const socket = harness.sockets[before - 1];
			if (!socket) throw new Error("missing socket");
			socket.serverClose(1006);
			await flushMicrotasks();
			await vi.advanceTimersByTimeAsync(delay - 1);
			expect(harness.sockets).toHaveLength(before);
			await vi.advanceTimersByTimeAsync(1);
			expect(harness.sockets).toHaveLength(before + 1);
		};

		await failAndWait(1, 1_000);
		await failAndWait(2, 2_000);
		await failAndWait(3, 4_000);
		await failAndWait(4, 8_000);
		await failAndWait(5, 8_000);
	});

	it("resets the backoff after a successful welcome", async () => {
		const harness = createHarness({}, { random: () => 0.5 });
		harness.client.start();
		const first = harness.sockets[0];
		if (!first) throw new Error("missing socket");
		first.serverClose(1006);
		await flushMicrotasks();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(harness.sockets).toHaveLength(2);

		const second = harness.sockets[1];
		if (!second) throw new Error("missing second socket");
		second.open();
		second.receive(welcome());
		await flushMicrotasks();

		second.serverClose(1006);
		await flushMicrotasks();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(harness.sockets).toHaveLength(3);
	});

	it("sends heartbeats, answers ping with pong, and reconnects after the liveness window", async () => {
		const harness = createHarness({ heartbeatMs: 1_000, livenessMs: 3_000 });
		const pending = harness.client.connect();
		const socket = harness.sockets[0];
		if (!socket) throw new Error("missing socket");
		socket.open();
		socket.receive(welcome());
		await pending;

		await vi.advanceTimersByTimeAsync(1_000);
		expect(socket.findFrame((frame) => frame.t === "heartbeat")).toBeDefined();

		socket.receive({ t: "ping", ts: 5 });
		expect(socket.findFrame((frame) => frame.t === "pong" && frame.ts === 5)).toBeDefined();

		await vi.advanceTimersByTimeAsync(2_000);
		expect(socket.terminated).toBe(false);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(socket.terminated).toBe(true);
		expect(harness.client.connected).toBe(false);

		await vi.advanceTimersByTimeAsync(1_000);
		expect(harness.sockets).toHaveLength(2);
	});
	it("dispatches rpc frames with params validation and result validation", async () => {
		const harness = createHarness();
		const handler = vi.fn(async (method: string) => {
			if (method === "hub.status") return { healthy: true, hubUrl: "ws://hub/hub" };
			if (method === "sessions.send") return { accepted: true };
			if (method === "sessions.abort") throw new ProtocolError("not_found", "missing session");
			return { ok: true };
		});
		harness.client.onRpc(handler);
		const socket = await connectWelcome(harness);
		const replies = () => socket.frameList().filter((frame) => frame.t === "rpc.reply");

		socket.receive({ t: "rpc", id: "r1", method: "hub.status", params: {} });
		await flushMicrotasks();
		expect(replies()).toContainEqual({
			t: "rpc.reply",
			id: "r1",
			ok: true,
			result: { healthy: true, hubUrl: "ws://hub/hub" },
		});

		socket.receive({
			t: "rpc",
			id: "r2",
			method: "sessions.send",
			params: { sessionId: "s1", prompt: "hello", mode: "act" },
		});
		await flushMicrotasks();
		expect(replies()).toContainEqual({
			t: "rpc.reply",
			id: "r2",
			ok: true,
			result: { accepted: true },
		});
		expect(handler).toHaveBeenCalledWith("sessions.send", {
			sessionId: "s1",
			prompt: "hello",
			mode: "act",
		});

		socket.receive({ t: "rpc", id: "r3", method: "sessions.get", params: {} });
		await flushMicrotasks();
		expect(replies()).toContainEqual(
			expect.objectContaining({
				t: "rpc.reply",
				id: "r3",
				ok: false,
				error: expect.objectContaining({ code: "invalid_params" }) as unknown,
			}),
		);
		expect(handler).toHaveBeenCalledTimes(2);

		socket.receive({ t: "rpc", id: "r4", method: "sessions.abort", params: { sessionId: "s1" } });
		await flushMicrotasks();
		expect(replies()).toContainEqual({
			t: "rpc.reply",
			id: "r4",
			ok: false,
			error: { code: "not_found", message: "missing session" },
		});
	});

	it("answers unknown_method when no rpc handler is registered and rpc_failed on invalid results", async () => {
		const noHandler = createHarness();
		const socket = await connectWelcome(noHandler);
		socket.receive({ t: "rpc", id: "u1", method: "hub.status", params: {} });
		await flushMicrotasks();
		expect(socket.frameList()).toContainEqual({
			t: "rpc.reply",
			id: "u1",
			ok: false,
			error: expect.objectContaining({ code: "unknown_method" }),
		});

		const badResult = createHarness();
		badResult.client.onRpc(async () => ({ nope: true }));
		const socket2 = await connectWelcome(badResult);
		socket2.receive({ t: "rpc", id: "b1", method: "hub.status", params: {} });
		await flushMicrotasks();
		const reply = socket2.frameList().find((frame) => frame.id === "b1");
		expect(reply).toMatchObject({ t: "rpc.reply", ok: false });
		expect((reply?.error as { code?: string } | undefined)?.code).toBe("rpc_failed");
	});

	it("forwards approval.response and bye frames to onFrame handlers", async () => {
		const harness = createHarness();
		const received: string[] = [];
		harness.client.onFrame((frame) => {
			received.push(frame.t);
		});
		const socket = await connectWelcome(harness);
		socket.receive({ t: "approval.response", approvalId: "a1", approved: true });
		socket.receive({ t: "bye", reason: "shutdown" });
		expect(received).toEqual(["approval.response", "bye"]);
	});

	it("send() reports false when not connected and stop() closes without reconnecting", async () => {
		const harness = createHarness();
		expect(harness.client.send({ t: "heartbeat", ts: 1 })).toBe(false);
		const socket = await connectWelcome(harness);
		expect(harness.client.send({ t: "heartbeat", ts: 2 })).toBe(true);
		expect(socket.findFrame((frame) => frame.t === "heartbeat" && frame.ts === 2)).toBeDefined();

		await harness.client.stop();
		expect(socket.closedWith?.code).toBe(1000);
		expect(harness.client.connected).toBe(false);
		expect(harness.client.send({ t: "heartbeat", ts: 3 })).toBe(false);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(harness.sockets).toHaveLength(1);
	});

	it("rejects connect() and start() loops cleanly when stop() is called mid-handshake", async () => {
		const harness = createHarness();
		const pending = harness.client.connect();
		await harness.client.stop();
		await expect(pending).rejects.toMatchObject({ exitCode: AGENT_EXIT.unexpected });
		const onFatal = vi.fn();
		harness.client.onFatal(onFatal);
		harness.client.start();
		await flushMicrotasks();
		expect(onFatal).not.toHaveBeenCalled();
	});
});
