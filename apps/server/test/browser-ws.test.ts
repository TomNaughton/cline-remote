import {
	type AgentHello,
	PROTOCOL_VERSION,
	parseServerFrame,
	type ServerToAgentFrame,
} from "@cline-remote/protocol";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
	createPairingToken,
	login,
	startTestServer,
	TestBrowserClient,
	type TestServer,
} from "./helpers.js";

let server: TestServer | undefined;
const browsers: TestBrowserClient[] = [];
const agents: WebSocket[] = [];

afterEach(async () => {
	for (const browser of browsers.splice(0)) browser.terminate();
	for (const agent of agents.splice(0)) agent.terminate();
	await server?.close();
	server = undefined;
});

function trackBrowser(client: TestBrowserClient): TestBrowserClient {
	browsers.push(client);
	return client;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function hello(): AgentHello {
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
	baseUrl: string,
	token: string,
): { socket: WebSocket; welcome: Promise<ServerToAgentFrame> } {
	const wsUrl = `${baseUrl.replace(/^http:/, "ws:")}/ws/agent`;
	const socket = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${token}` } });
	agents.push(socket);
	socket.on("error", () => {});
	const welcome = new Promise<ServerToAgentFrame>((resolve, reject) => {
		socket.on("open", () => socket.send(JSON.stringify(hello())));
		socket.on("message", (data) => {
			try {
				const frame = parseServerFrame(JSON.parse(data.toString()));
				if (frame.t === "welcome") resolve(frame);
			} catch (error) {
				reject(error);
			}
		});
		socket.on("close", (code) => reject(new Error(`agent socket closed (${code})`)));
	});
	return { socket, welcome };
}

describe("GET /ws/browser auth", () => {
	it("rejects a connection without a session cookie with HTTP 401", async () => {
		server = await startTestServer();
		const srv = server;
		const browser = trackBrowser(new TestBrowserClient(srv.url, null));
		const error = await browser.waitOpen().then(
			() => undefined,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("401");
	});

	it("rejects a forged session cookie with HTTP 401", async () => {
		server = await startTestServer();
		const srv = server;
		const browser = trackBrowser(new TestBrowserClient(srv.url, "cr_session=forged.signature"));
		const error = await browser.waitOpen().then(
			() => undefined,
			(reason: unknown) => reason,
		);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain("401");
	});
});

describe("/ws/browser session", () => {
	it("sends welcome and the current machines list on connect", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const browser = trackBrowser(new TestBrowserClient(srv.url, cookie));
		const welcome = await browser.waitFor("welcome");
		// `epoch` identifies the relay's seq namespace so clients can drop stale cursors on a restart.
		expect(welcome).toEqual({
			t: "welcome",
			protocolVersion: PROTOCOL_VERSION,
			user: { id: expect.any(String) as unknown, username: "admin", role: "admin" },
			epoch: expect.any(String) as unknown,
		});
		const epoch = (welcome as { epoch?: string }).epoch ?? "";
		expect(epoch.length).toBeGreaterThan(0);

		const machines = await browser.waitFor("machines");
		expect(machines.machines).toHaveLength(1);
		expect(machines.machines[0]).toMatchObject({
			id: pairing.machineId,
			name: "test-box",
			online: false,
		});
	});

	it("pushes a machines frame when an agent connects and disconnects", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const pairing = await createPairingToken(srv.url, cookie);

		const browser = trackBrowser(new TestBrowserClient(srv.url, cookie));
		await browser.waitFor("machines");

		const agent = openAgent(srv.url, pairing.token);
		await agent.welcome;

		const online = await browser.waitFor("machines", (frame) =>
			frame.machines.some((machine) => machine.online),
		);
		expect(online.machines[0]?.online).toBe(true);

		agent.socket.terminate();
		const offline = await browser.waitFor("machines", (frame) =>
			frame.machines.every((machine) => !machine.online),
		);
		expect(offline.machines[0]?.online).toBe(false);
	});

	it("answers browser ping frames with pong", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const browser = trackBrowser(new TestBrowserClient(srv.url, cookie));
		await browser.waitFor("welcome");

		browser.send({ t: "ping", ts: 42 });
		expect(await browser.waitFor("pong")).toEqual({ t: "pong", ts: 42 });
	});

	it("replies invalid_frame and closes after two invalid frames in a row", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie } = await login(srv.url);
		const browser = trackBrowser(new TestBrowserClient(srv.url, cookie));
		await browser.waitFor("welcome");

		browser.sendRaw("not json");
		expect(await browser.waitFor("error")).toMatchObject({ code: "invalid_frame" });

		// A valid frame resets the invalid streak.
		browser.send({ t: "ping", ts: 1 });
		await browser.waitFor("pong");

		browser.sendRaw('{"t":"subscribe"}');
		expect(await browser.waitFor("error")).toMatchObject({ code: "invalid_frame" });
		expect(browser.socket.readyState).toBe(WebSocket.OPEN);

		// Two invalid frames in a row close the socket.
		browser.sendRaw("still not json");
		expect(await browser.waitFor("error")).toMatchObject({ code: "invalid_frame" });
		const closed = await browser.closed;
		expect(closed.code).toBe(4400);
		expect(closed.reason).toBe("invalid_frame");
	});
});

describe("/ws/browser liveness", () => {
	it("keeps a client alive when it answers protocol pings", async () => {
		server = await startTestServer({ browserWs: { pingIntervalMs: 30, livenessTimeoutMs: 150 } });
		const srv = server;
		const { cookie } = await login(srv.url);
		const browser = trackBrowser(new TestBrowserClient(srv.url, cookie));
		await browser.waitFor("welcome");

		await sleep(400);
		expect(browser.socket.readyState).toBe(WebSocket.OPEN);
		// Still responsive after the liveness window.
		browser.send({ t: "ping", ts: 7 });
		expect(await browser.waitFor("pong")).toEqual({ t: "pong", ts: 7 });
	});

	it("terminates a silent client that never answers pings", async () => {
		server = await startTestServer({ browserWs: { pingIntervalMs: 30, livenessTimeoutMs: 150 } });
		const srv = server;
		const { cookie } = await login(srv.url);
		const browser = trackBrowser(new TestBrowserClient(srv.url, cookie, { autoPong: false }));
		await browser.waitFor("welcome");

		const closed = await Promise.race([
			browser.closed.then(() => true),
			sleep(3000).then(() => false),
		]);
		expect(closed).toBe(true);
	});
});
