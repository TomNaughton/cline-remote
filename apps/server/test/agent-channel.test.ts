import {
	type AgentHello,
	type AgentToServerFrame,
	type MachineView,
	PROTOCOL_VERSION,
	ProtocolError,
	parseServerFrame,
	type ServerToAgentFrame,
	WS_CLOSE,
} from "@cline-remote/protocol";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { AuditRepo } from "../src/db/audit-repo.js";
import { login, startTestServer, type TestServer } from "./helpers.js";

let server: TestServer | undefined;
const clients: TestAgentClient[] = [];

afterEach(async () => {
	for (const client of clients.splice(0)) client.terminate();
	await server?.close();
	server = undefined;
});

function track(client: TestAgentClient): TestAgentClient {
	clients.push(client);
	return client;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (await check()) return;
		if (Date.now() >= deadline) throw new Error("condition not met in time");
		await sleep(10);
	}
}

type FrameType = ServerToAgentFrame["t"];
type FrameOf<T extends FrameType> = Extract<ServerToAgentFrame, { t: T }>;

/** Minimal agent-side test double: buffers frames, awaits specific types, records close code. */
class TestAgentClient {
	readonly socket: WebSocket;
	readonly closed: Promise<{ code: number; reason: string }>;
	private readonly frames: ServerToAgentFrame[] = [];
	private readonly waiters: Array<{
		type: FrameType;
		resolve: (frame: ServerToAgentFrame) => void;
		reject: (error: Error) => void;
		timer: NodeJS.Timeout;
	}> = [];
	private rpcHandler: ((frame: FrameOf<"rpc">) => void) | undefined;

	constructor(url: string, token: string | null, opts: { queryToken?: boolean } = {}) {
		const headers: Record<string, string> = {};
		let target = url;
		if (token !== null) {
			if (opts.queryToken) target = `${url}?token=${encodeURIComponent(token)}`;
			else headers.authorization = `Bearer ${token}`;
		}
		this.socket = new WebSocket(target, { headers });
		// Failures are asserted through `closed`/`waitOpen`, so swallow the unhandled error event.
		this.socket.on("error", () => {});
		this.socket.on("message", (data) => {
			const frame = parseServerFrame(JSON.parse(data.toString()));
			this.frames.push(frame);
			if (frame.t === "rpc" && this.rpcHandler) this.rpcHandler(frame);
			const index = this.waiters.findIndex((waiter) => waiter.type === frame.t);
			if (index >= 0) {
				const [waiter] = this.waiters.splice(index, 1);
				if (waiter) {
					clearTimeout(waiter.timer);
					const buffered = this.frames.lastIndexOf(frame);
					if (buffered >= 0) this.frames.splice(buffered, 1);
					waiter.resolve(frame);
				}
			}
		});
		this.closed = new Promise((resolve) => {
			this.socket.on("close", (code, reason) => {
				for (const waiter of this.waiters.splice(0)) {
					clearTimeout(waiter.timer);
					waiter.reject(new Error(`socket closed (${code}) before ${waiter.type}`));
				}
				resolve({ code, reason: reason.toString() });
			});
		});
	}

	waitOpen(): Promise<void> {
		if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			this.socket.once("open", () => resolve());
			this.socket.once("error", (error) => reject(error));
			this.socket.once("close", () => reject(new Error("socket closed before open")));
		});
	}

	waitFor<T extends FrameType>(
		type: T,
		timeoutMs = 3000,
	): Promise<Extract<ServerToAgentFrame, { t: T }>> {
		const existing = this.frames.findIndex((frame) => frame.t === type);
		if (existing >= 0) {
			const [frame] = this.frames.splice(existing, 1);
			return Promise.resolve(frame as Extract<ServerToAgentFrame, { t: T }>);
		}
		return new Promise((resolve, reject) => {
			const waiter = {
				type,
				resolve: (frame: ServerToAgentFrame) =>
					resolve(frame as Extract<ServerToAgentFrame, { t: T }>),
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

	send(frame: AgentToServerFrame | Record<string, unknown>): void {
		this.socket.send(JSON.stringify(frame));
	}

	hello(overrides: Partial<AgentHello> = {}): void {
		this.send({ ...baseHello(), ...overrides });
	}

	async connectAndHandshake(overrides: Partial<AgentHello> = {}): Promise<FrameOf<"welcome">> {
		await this.waitOpen();
		this.hello(overrides);
		return this.waitFor("welcome");
	}

	onRpc(handler: (frame: FrameOf<"rpc">) => void): void {
		this.rpcHandler = handler;
	}

	terminate(): void {
		this.socket.terminate();
	}
}

const AGENT_PATH = "/ws/agent";

function wsUrl(baseUrl: string, path: string = AGENT_PATH): string {
	return `${baseUrl.replace(/^http:/, "ws:")}${path}`;
}

function baseHello(): AgentHello {
	return {
		t: "hello",
		protocolVersion: PROTOCOL_VERSION,
		agentVersion: "test-agent",
		name: "test-box",
		hostname: "test-box",
		platform: "linux",
		arch: "x64",
		workspaces: ["/repo"],
		hub: { healthy: true, coreVersion: "0.2.3" },
	};
}

function openAgent(
	url: string,
	token: string | null,
	opts?: { queryToken?: boolean },
): TestAgentClient {
	return track(new TestAgentClient(url, token, opts));
}

interface PairingResponse {
	machineId: string;
	name: string;
	token: string;
	connectCommand: string;
	connectDockerCommand: string;
}

async function createPairingToken(
	baseUrl: string,
	cookie: string,
	name = "test-box",
): Promise<PairingResponse> {
	const response = await fetch(`${baseUrl}/api/machines/pairing-token`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie },
		body: JSON.stringify({ name }),
	});
	expect(response.status).toBe(200);
	return (await response.json()) as PairingResponse;
}

async function listMachines(baseUrl: string, cookie: string): Promise<MachineView[]> {
	const response = await fetch(`${baseUrl}/api/machines`, { headers: { cookie } });
	expect(response.status).toBe(200);
	const body = (await response.json()) as { machines: MachineView[] };
	return body.machines;
}

async function expectProtocolError(
	promise: Promise<unknown>,
	code: string,
): Promise<ProtocolError> {
	const error = await promise.then(
		() => undefined,
		(reason: unknown) => reason,
	);
	expect(error).toBeInstanceOf(ProtocolError);
	expect((error as ProtocolError).code).toBe(code);
	return error as ProtocolError;
}

describe("agent handshake", () => {
	it("accepts a valid token, sends welcome and marks the machine online", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		const welcome = await agent.connectAndHandshake();
		expect(welcome.machineId).toBe(pairing.machineId);
		expect(welcome.protocolVersion).toBe(PROTOCOL_VERSION);
		expect(typeof welcome.serverTime).toBe("number");

		const machines = await listMachines(srv.url, cookie);
		expect(machines).toHaveLength(1);
		expect(machines[0]).toMatchObject({
			id: pairing.machineId,
			name: "test-box",
			online: true,
			hostname: "test-box",
			platform: "linux",
			agentVersion: "test-agent",
			workspaces: ["/repo"],
			hubHealthy: true,
		});
		expect(typeof machines[0]?.connectedAt).toBe("number");

		const health = (await (await fetch(`${srv.url}/healthz`)).json()) as {
			machinesOnline: number;
		};
		expect(health.machinesOnline).toBe(1);

		const raw = await (await fetch(`${srv.url}/api/machines`, { headers: { cookie } })).text();
		expect(raw).not.toContain(pairing.token);

		agent.terminate();
		await agent.closed;
		await waitUntil(async () => (await listMachines(srv.url, cookie))[0]?.online === false);
		expect(srv.registry.isOnline(pairing.machineId)).toBe(false);
	});

	it("invokes onAgentConnected with the machine id after hello", async () => {
		const connected: string[] = [];
		server = await startTestServer({ agentWs: { onAgentConnected: (id) => connected.push(id) } });
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake(); // resumes once `hello` + `welcome` completed
		await waitUntil(() => connected.includes(pairing.machineId));
		expect(connected).toEqual([pairing.machineId]);
	});

	it("also accepts the token as a query parameter", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token, { queryToken: true });
		const welcome = await agent.connectAndHandshake();
		expect(welcome.machineId).toBe(pairing.machineId);
	});

	it("rejects a missing token with HTTP 401 before upgrade", async () => {
		server = await startTestServer();
		const srv = server;
		const agent = openAgent(wsUrl(srv.url), null);
		const error = await agent.waitOpen().then(
			() => undefined,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("401");
	});

	it("rejects a malformed token with HTTP 401 before upgrade", async () => {
		server = await startTestServer();
		const srv = server;
		const agent = openAgent(wsUrl(srv.url), "not-a-pairing-token");
		const error = await agent.waitOpen().then(
			() => undefined,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("401");
	});

	it("closes an unknown token after upgrade with 4403", async () => {
		server = await startTestServer();
		const srv = server;
		const unknown = `crp_${"a".repeat(43)}`;
		const agent = openAgent(wsUrl(srv.url), unknown);
		const { code } = await agent.closed;
		expect(code).toBe(WS_CLOSE.revoked);
	});

	it("closes a revoked machine after connect with 4403", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();

		const response = await fetch(`${srv.url}/api/machines/${pairing.machineId}`, {
			method: "DELETE",
			headers: { cookie },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });

		const { code } = await agent.closed;
		expect(code).toBe(WS_CLOSE.revoked);
		expect(srv.registry.isOnline(pairing.machineId)).toBe(false);
		expect(await listMachines(srv.url, cookie)).toEqual([]);
	});

	it("closes an incompatible protocolVersion with 4400", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.waitOpen();
		agent.hello({ protocolVersion: "2" });
		const { code } = await agent.closed;
		expect(code).toBe(WS_CLOSE.protocol_mismatch);
		expect(srv.registry.isOnline(pairing.machineId)).toBe(false);
	});

	it("closes when the first frame is not hello", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.waitOpen();
		agent.send({ t: "heartbeat", ts: Date.now() });
		const { code } = await agent.closed;
		expect(code).toBe(WS_CLOSE.protocol_mismatch);
	});

	it("closes when hello does not arrive within the hello window", async () => {
		server = await startTestServer({ agentWs: { helloTimeoutMs: 40 } });
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.waitOpen();
		const { code, reason } = await agent.closed;
		expect(code).toBe(WS_CLOSE.protocol_mismatch);
		expect(reason).toBe("hello_timeout");
	});

	it("replaces an older connection for the same machine; the new one serves RPC", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const first = openAgent(wsUrl(srv.url), pairing.token);
		await first.connectAndHandshake();

		const second = openAgent(wsUrl(srv.url), pairing.token);
		second.onRpc((frame) => {
			if (frame.method === "hub.status") {
				second.send({
					t: "rpc.reply",
					id: frame.id,
					ok: true,
					result: { healthy: true, hubUrl: "fake://local" },
				});
			}
		});
		const welcome = await second.connectAndHandshake();
		expect(welcome.machineId).toBe(pairing.machineId);

		const firstClosed = await first.closed;
		expect(firstClosed.code).toBe(WS_CLOSE.replaced);

		const status = await srv.registry.connectionFor(pairing.machineId).request("hub.status", {});
		expect(status).toEqual({ healthy: true, hubUrl: "fake://local" });

		const actions = new AuditRepo(srv.db).list().map((entry) => entry.action);
		expect(actions).toContain("machine.replaced");
	});
});

describe("agent RPC", () => {
	it("round-trips hub.status and sessions.list", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		agent.onRpc((frame) => {
			if (frame.method === "hub.status") {
				agent.send({
					t: "rpc.reply",
					id: frame.id,
					ok: true,
					result: { healthy: true, hubUrl: "fake://local" },
				});
			} else if (frame.method === "sessions.list") {
				agent.send({
					t: "rpc.reply",
					id: frame.id,
					ok: true,
					result: { sessions: [{ sessionId: "fake-session-1", title: "Canned" }] },
				});
			}
		});
		await agent.connectAndHandshake();

		const conn = srv.registry.connectionFor(pairing.machineId);
		expect(await conn.request("hub.status", {})).toEqual({
			healthy: true,
			hubUrl: "fake://local",
		});
		const list = await conn.request("sessions.list", { limit: 5 });
		expect(list.sessions).toHaveLength(1);
		expect(list.sessions[0]?.sessionId).toBe("fake-session-1");
	});

	it("rejects with rpc_timeout on a silent agent and audits the timeout", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();

		const conn = srv.registry.connectionFor(pairing.machineId);
		await expectProtocolError(conn.request("hub.status", {}, { timeoutMs: 50 }), "rpc_timeout");

		const actions = new AuditRepo(srv.db)
			.list({ machineId: pairing.machineId })
			.map((entry) => entry.action);
		expect(actions).toContain("rpc.timeout");
	});

	it("rejects with the agent's error code when the agent replies ok:false", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		agent.onRpc((frame) => {
			agent.send({
				t: "rpc.reply",
				id: frame.id,
				ok: false,
				error: { code: "hub_unavailable", message: "Hub is not running" },
			});
		});
		await agent.connectAndHandshake();

		const error = await expectProtocolError(
			srv.registry.connectionFor(pairing.machineId).request("hub.status", {}),
			"hub_unavailable",
		);
		expect(error.message).toBe("Hub is not running");
	});

	it("throws machine_offline from connectionFor when the machine is not connected", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		expect(() => srv.registry.connectionFor(pairing.machineId)).toThrow(ProtocolError);
		try {
			srv.registry.connectionFor(pairing.machineId);
		} catch (error) {
			expect((error as ProtocolError).code).toBe("machine_offline");
		}
	});

	it("fails pending RPCs with machine_replaced when the agent is replaced", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const silent = openAgent(wsUrl(srv.url), pairing.token);
		await silent.connectAndHandshake();
		const pending = srv.registry.connectionFor(pairing.machineId).request("hub.status", {});
		// Attach the rejection expectation before the replacement fails the pending RPC.
		const pendingError = expectProtocolError(pending, "machine_replaced");

		const replacement = openAgent(wsUrl(srv.url), pairing.token);
		await replacement.connectAndHandshake();

		await pendingError;
	});
});

describe("heartbeat and liveness", () => {
	it("answers heartbeat with pong and updates lastSeenAt", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();
		const before = srv.registry.getView(pairing.machineId)?.lastSeenAt ?? 0;
		expect(before).toBeGreaterThan(0);

		await sleep(15);
		const ts = Date.now();
		agent.send({ t: "heartbeat", ts });
		const pong = await agent.waitFor("pong");
		expect(pong.ts).toBe(ts);

		await waitUntil(() => (srv.registry.getView(pairing.machineId)?.lastSeenAt ?? 0) > before);
	});

	it("applies status frames to the machine view", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();
		expect(srv.registry.getView(pairing.machineId)?.hubHealthy).toBe(true);

		agent.send({ t: "status", hubHealthy: false, clineVersion: "4.1.31" });
		await waitUntil(() => {
			const view = srv.registry.getView(pairing.machineId);
			return view?.hubHealthy === false && view.clineVersion === "4.1.31";
		});
	});

	it("terminates a silent agent after the liveness window and marks it offline", async () => {
		server = await startTestServer({
			agentWs: { pingIntervalMs: 20, livenessTimeoutMs: 70 },
		});
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();
		expect(srv.registry.isOnline(pairing.machineId)).toBe(true);

		await waitUntil(() => !srv.registry.isOnline(pairing.machineId), 3000);
		expect((await listMachines(srv.url, cookie))[0]?.online).toBe(false);

		const actions = new AuditRepo(srv.db)
			.list({ machineId: pairing.machineId })
			.map((entry) => entry.action);
		expect(actions).toContain("machine.timeout");
		expect(actions).toContain("machine.disconnected");
	});

	it("keeps a heartbeat-active agent online beyond the liveness window", async () => {
		server = await startTestServer({
			agentWs: { pingIntervalMs: 20, livenessTimeoutMs: 80 },
		});
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();
		const heartbeat = setInterval(() => {
			if (agent.socket.readyState === WebSocket.OPEN) {
				agent.send({ t: "heartbeat", ts: Date.now() });
			}
		}, 25);
		try {
			await sleep(200);
			expect(srv.registry.isOnline(pairing.machineId)).toBe(true);
		} finally {
			clearInterval(heartbeat);
		}
	});
});

describe("machine routes", () => {
	it("requires a session cookie for the pairing token route", async () => {
		server = await startTestServer();
		const srv = server;
		const unauthenticated = await fetch(`${srv.url}/api/machines/pairing-token`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "box" }),
		});
		expect(unauthenticated.status).toBe(401);
		expect(await unauthenticated.json()).toMatchObject({ error: "unauthorized" });
	});

	it("creates a pairing token once and never exposes it in the machine list", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie, "  my-box  ");

		expect(pairing.machineId).toMatch(/^m_/);
		expect(pairing.name).toBe("my-box");
		expect(pairing.token).toMatch(/^crp_[A-Za-z0-9_-]+$/);
		// Without CLINE_REMOTE_PUBLIC_URL the command points at the listening port via localhost.
		const listeningPort = new URL(srv.url).port;
		expect(pairing.connectCommand).toBe(
			`node packages/agent/dist/cli.js --server http://localhost:${listeningPort} --token ${pairing.token} --workspace "/path/to/project"`,
		);
		expect(pairing.connectDockerCommand).toContain(pairing.token);

		const machinesResponse = await fetch(`${srv.url}/api/machines`, { headers: { cookie } });
		const raw = await machinesResponse.text();
		expect(raw).not.toContain(pairing.token);
		const parsed = JSON.parse(raw) as { machines: Array<Record<string, unknown>> };
		expect(parsed.machines).toHaveLength(1);
		expect(parsed.machines[0]).toMatchObject({
			id: pairing.machineId,
			name: "my-box",
			online: false,
		});

		const audit = new AuditRepo(srv.db).list({ machineId: pairing.machineId });
		expect(audit.some((entry) => entry.action === "machine.token_created")).toBe(true);
	});

	it("validates the machine name and allows duplicate names", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);

		for (const body of [{}, { name: "" }, { name: "   " }, { name: "x".repeat(81) }, { name: 5 }]) {
			const response = await fetch(`${srv.url}/api/machines/pairing-token`, {
				method: "POST",
				headers: { "content-type": "application/json", cookie },
				body: JSON.stringify(body),
			});
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_params" });
		}

		const first = await createPairingToken(srv.url, cookie, "same-name");
		const second = await createPairingToken(srv.url, cookie, "same-name");
		expect(second.machineId).not.toBe(first.machineId);
		expect(second.token).not.toBe(first.token);
		expect(await listMachines(srv.url, cookie)).toHaveLength(2);
	});

	it("rotates a token: new token connects, old token and live socket get 4403", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();

		const rotate = await fetch(`${srv.url}/api/machines/${pairing.machineId}/rotate-token`, {
			method: "POST",
			headers: { cookie },
		});
		expect(rotate.status).toBe(200);
		const rotated = (await rotate.json()) as Pick<
			PairingResponse,
			"token" | "connectCommand" | "connectDockerCommand"
		>;
		expect(rotated.token).toMatch(/^crp_/);
		expect(rotated.token).not.toBe(pairing.token);
		expect(rotated.connectCommand).toBe(
			pairing.connectCommand.replace(pairing.token, rotated.token),
		);
		expect(rotated.connectDockerCommand).toBe(
			pairing.connectDockerCommand.replace(pairing.token, rotated.token),
		);

		const closed = await agent.closed;
		expect(closed.code).toBe(WS_CLOSE.revoked);

		const stale = openAgent(wsUrl(srv.url), pairing.token);
		expect((await stale.closed).code).toBe(WS_CLOSE.revoked);

		const fresh = openAgent(wsUrl(srv.url), rotated.token);
		const welcome = await fresh.connectAndHandshake();
		expect(welcome.machineId).toBe(pairing.machineId);

		const actions = new AuditRepo(srv.db)
			.list({ machineId: pairing.machineId })
			.map((entry) => entry.action);
		expect(actions).toContain("machine.token_rotated");
	});

	it("returns 404 for unknown ids and exposes the per-machine audit trail", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const notFound = await fetch(`${srv.url}/api/machines/m_missing/audit`, {
			headers: { cookie },
		});
		expect(notFound.status).toBe(404);
		expect(await notFound.json()).toMatchObject({ error: "not_found" });

		const deleteUnknown = await fetch(`${srv.url}/api/machines/m_missing`, {
			method: "DELETE",
			headers: { cookie },
		});
		expect(deleteUnknown.status).toBe(404);

		const rotateUnknown = await fetch(`${srv.url}/api/machines/m_missing/rotate-token`, {
			method: "POST",
			headers: { cookie },
		});
		expect(rotateUnknown.status).toBe(404);

		const agent = openAgent(wsUrl(srv.url), pairing.token);
		await agent.connectAndHandshake();
		agent.terminate();
		await agent.closed;
		await waitUntil(() => !srv.registry.isOnline(pairing.machineId));

		const auditResponse = await fetch(`${srv.url}/api/machines/${pairing.machineId}/audit`, {
			headers: { cookie },
		});
		expect(auditResponse.status).toBe(200);
		const body = (await auditResponse.json()) as { entries: Array<{ action: string }> };
		const actions = body.entries.map((entry) => entry.action);
		expect(actions).toContain("machine.token_created");
		expect(actions).toContain("machine.disconnected");

		// Revoked machines keep their audit trail readable, but leave the machine list.
		const revoke = await fetch(`${srv.url}/api/machines/${pairing.machineId}`, {
			method: "DELETE",
			headers: { cookie },
		});
		expect(revoke.status).toBe(200);
		expect(await listMachines(srv.url, cookie)).toEqual([]);
		const afterRevoke = await fetch(`${srv.url}/api/machines/${pairing.machineId}/audit`, {
			headers: { cookie },
		});
		expect(afterRevoke.status).toBe(200);
		const afterBody = (await afterRevoke.json()) as { entries: Array<{ action: string }> };
		expect(afterBody.entries.map((entry) => entry.action)).toContain("machine.revoked");

		const secondRevoke = await fetch(`${srv.url}/api/machines/${pairing.machineId}`, {
			method: "DELETE",
			headers: { cookie },
		});
		expect(secondRevoke.status).toBe(404);
	});
});
