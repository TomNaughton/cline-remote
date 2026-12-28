import type { AgentRpcMethod, ServerToBrowserFrame } from "@cline-remote/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAgent, type FakeAgentOptions } from "../../../scripts/fake-agent.js";
import { AuditRepo } from "../src/db/audit-repo.js";
import {
	createPairingToken,
	createUserAndLogin,
	login,
	type PairingResponse,
	startTestServer,
	TestBrowserClient,
	type TestServer,
} from "./helpers.js";

let server: TestServer | undefined;
const agents: FakeAgent[] = [];
const browsers: TestBrowserClient[] = [];

afterEach(async () => {
	for (const browser of browsers.splice(0)) browser.terminate();
	for (const agent of agents.splice(0)) agent.terminate();
	await server?.close();
	server = undefined;
});

type ReplyFrame = Extract<ServerToBrowserFrame, { t: "reply" }>;
type EventFrame = Extract<ServerToBrowserFrame, { t: "session.event" }>;

function trackBrowser(client: TestBrowserClient): TestBrowserClient {
	browsers.push(client);
	return client;
}

function trackAgent(agent: FakeAgent): FakeAgent {
	agents.push(agent);
	return agent;
}

interface Setup {
	srv: TestServer;
	cookie: string;
	pairing: PairingResponse;
	machineId: string;
	agent: FakeAgent;
	browser: TestBrowserClient;
}

/** Boots a server, pairs a machine, connects a fake agent and a subscribed browser. */
async function setup(options: { fake?: Partial<FakeAgentOptions> } = {}): Promise<Setup> {
	server = await startTestServer();
	const srv = server;
	const { cookie } = await login(srv.url);
	const pairing = await createPairingToken(srv.url, cookie);
	const agent = trackAgent(
		new FakeAgent({
			serverUrl: srv.url,
			token: pairing.token,
			name: "test-box",
			workspace: "/repo",
			stepDelayMs: 0,
			...options.fake,
		}),
	);
	const agentWelcome = await agent.ready;
	expect(agentWelcome.machineId).toBe(pairing.machineId);

	const browser = trackBrowser(new TestBrowserClient(srv.url, cookie));
	await browser.waitFor("welcome");
	await browser.waitFor("machines", (frame) =>
		frame.machines.some((machine) => machine.id === pairing.machineId && machine.online),
	);
	browser.send({ t: "subscribe", machineId: pairing.machineId });
	return { srv, cookie, pairing, machineId: pairing.machineId, agent, browser };
}

let commandCounter = 0;

async function command(
	browser: TestBrowserClient,
	machineId: string,
	method: AgentRpcMethod,
	params: unknown,
): Promise<ReplyFrame> {
	const id = `cmd_${++commandCounter}`;
	browser.send({ t: "command", id, machineId, method, params });
	return browser.waitFor("reply", (frame) => frame.id === id);
}

function expectOkReply(reply: ReplyFrame): Record<string, unknown> {
	expect(reply.ok).toBe(true);
	if (!reply.ok) throw new Error("expected ok reply");
	return (typeof reply.result === "object" && reply.result !== null ? reply.result : {}) as Record<
		string,
		unknown
	>;
}

async function nextEvent(browser: TestBrowserClient, sessionId: string): Promise<EventFrame> {
	return browser.waitFor("session.event", (frame) => frame.sessionId === sessionId);
}

/** Consumes the five pre-approval events of the fake agent's create scenario. */
async function readPreApprovalEvents(
	browser: TestBrowserClient,
	sessionId: string,
): Promise<EventFrame[]> {
	const expected = [
		"session.status",
		"assistant.delta",
		"assistant.delta",
		"reasoning.delta",
		"tool.started",
	];
	const frames: EventFrame[] = [];
	for (let index = 0; index < expected.length; index++) {
		const frame = await nextEvent(browser, sessionId);
		expect(frame.seq).toBe(index + 1);
		expect(frame.event.type).toBe(expected[index]);
		frames.push(frame);
	}
	return frames;
}

async function createSession(setup: Setup): Promise<string> {
	const reply = await command(setup.browser, setup.machineId, "sessions.create", {
		prompt: "Read the README",
		mode: "act",
		providerId: "anthropic",
		modelId: "claude-sonnet-4-5",
	});
	const result = expectOkReply(reply);
	return String(result.sessionId);
}

function auditActions(srv: TestServer, machineId?: string): string[] {
	return new AuditRepo(srv.db)
		.list({ limit: 1000, ...(machineId !== undefined ? { machineId } : {}) })
		.map((entry) => entry.action);
}

function auditEntries(srv: TestServer, machineId: string) {
	return new AuditRepo(srv.db).list({ limit: 1000, machineId });
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("integration: browser relay end-to-end", () => {
	it("streams a session, completes an approval round-trip, then dispatches sessions.send", async () => {
		const test = await setup();
		const { srv, browser, machineId, agent } = test;

		const sessionId = await createSession(test);
		expect(sessionId).toBe("fake-1");

		const preApproval = await readPreApprovalEvents(browser, sessionId);
		expect(preApproval[0]?.event).toEqual({ type: "session.status", status: "running" });
		expect(preApproval[4]?.event).toMatchObject({
			type: "tool.started",
			toolCallId: "call_1",
			toolName: "read_file",
		});

		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);
		expect(approval.machineId).toBe(machineId);
		expect(approval.request.toolName).toBe("read_file");
		expect(approval.request.approvalId).toBe(approval.approvalId);
		expect(approval.request.sessionId).toBe(sessionId);
		expect(approval.expiresAt).toBeGreaterThan(approval.requestedAt);

		browser.send({
			t: "approval.respond",
			machineId,
			approvalId: approval.approvalId,
			approved: true,
		});
		const resolved = await browser.waitFor(
			"approval.resolved",
			(frame) => frame.approvalId === approval.approvalId,
		);
		expect(resolved.approved).toBe(true);
		expect(resolved.resolvedBy).toBeTruthy();

		const toolCompleted = await nextEvent(browser, sessionId);
		expect(toolCompleted.seq).toBe(6);
		expect(toolCompleted.event).toMatchObject({
			type: "tool.completed",
			toolCallId: "call_1",
			toolName: "read_file",
			status: "completed",
		});
		const trailingDelta = await nextEvent(browser, sessionId);
		expect(trailingDelta.seq).toBe(7);
		expect(trailingDelta.event.type).toBe("assistant.delta");
		const turnDone = await nextEvent(browser, sessionId);
		expect(turnDone.seq).toBe(8);
		expect(turnDone.event).toEqual({
			type: "turn.done",
			finishReason: "completed",
			iterations: 2,
			usage: { inputTokens: 1200, outputTokens: 300, totalCost: 0.002 },
		});
		expect(agent.approvalResponses).toEqual([{ approvalId: approval.approvalId, approved: true }]);

		const sendReply = await command(browser, machineId, "sessions.send", {
			sessionId,
			prompt: "Continue please",
			mode: "act",
		});
		expect(sendReply).toMatchObject({ ok: true, result: { accepted: true } });

		const sendDelta1 = await nextEvent(browser, sessionId);
		expect(sendDelta1.seq).toBe(9);
		expect(sendDelta1.event.type).toBe("assistant.delta");
		const sendDelta2 = await nextEvent(browser, sessionId);
		expect(sendDelta2.seq).toBe(10);
		expect(sendDelta2.event.type).toBe("assistant.delta");
		const sendDone = await nextEvent(browser, sessionId);
		expect(sendDone.seq).toBe(11);
		expect(sendDone.event).toMatchObject({ type: "turn.done", finishReason: "completed" });

		const entries = auditEntries(srv, machineId);
		const actions = entries.map((entry) => entry.action);
		expect(actions).toContain("sessions.create");
		expect(actions).toContain("approval.requested");
		expect(actions).toContain("approval.approved");
		expect(actions).toContain("sessions.send");
		const createEntry = entries.find((entry) => entry.action === "sessions.create");
		expect(createEntry).toMatchObject({
			actor: "admin",
			machineId,
			sessionId: "fake-1",
		});
	});

	it("rejects a tool call: failed tool.completed + cancelled turn, audited as rejected", async () => {
		const test = await setup();
		const { srv, browser, machineId, agent } = test;
		const sessionId = await createSession(test);
		await readPreApprovalEvents(browser, sessionId);

		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);
		browser.send({
			t: "approval.respond",
			machineId,
			approvalId: approval.approvalId,
			approved: false,
			reason: "Not needed",
		});
		const resolved = await browser.waitFor(
			"approval.resolved",
			(frame) => frame.approvalId === approval.approvalId,
		);
		expect(resolved).toMatchObject({ approved: false, reason: "Not needed" });

		const toolFailed = await nextEvent(browser, sessionId);
		expect(toolFailed.event).toEqual({
			type: "tool.completed",
			toolCallId: "call_1",
			toolName: "read_file",
			status: "failed",
			error: "Rejected by user.",
		});
		const turnDone = await nextEvent(browser, sessionId);
		expect(turnDone.event).toEqual({ type: "turn.done", finishReason: "cancelled" });
		expect(agent.approvalResponses).toEqual([
			{ approvalId: approval.approvalId, approved: false, reason: "Not needed" },
		]);

		const actions = auditActions(srv, machineId);
		expect(actions).toContain("approval.rejected");
	});

	it("aborts a turn while an approval is pending: agent cancels, status idle, turn.done aborted", async () => {
		const test = await setup();
		const { srv, browser, machineId } = test;
		const sessionId = await createSession(test);
		await readPreApprovalEvents(browser, sessionId);

		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);

		const abortReply = await command(browser, machineId, "sessions.abort", { sessionId });
		expect(abortReply).toMatchObject({ ok: true, result: { ok: true } });

		const resolved = await browser.waitFor(
			"approval.resolved",
			(frame) => frame.approvalId === approval.approvalId,
		);
		expect(resolved).toMatchObject({
			approved: false,
			reason: "Aborted",
			resolvedBy: "agent",
		});

		const status = await nextEvent(browser, sessionId);
		expect(status.seq).toBe(6);
		expect(status.event).toEqual({ type: "session.status", status: "idle" });
		const turnDone = await nextEvent(browser, sessionId);
		expect(turnDone.seq).toBe(7);
		expect(turnDone.event).toEqual({ type: "turn.done", finishReason: "aborted" });
		expect(auditActions(srv, machineId)).toContain("sessions.abort");
	});

	it("replays missed events after reconnecting with since (original seq preserved)", async () => {
		const test = await setup();
		const { srv, cookie, browser, machineId } = test;

		// sessions.send produces a 3-event stream (2 deltas + turn.done) on the session.
		const sendReply = await command(browser, machineId, "sessions.send", {
			sessionId: "replay-1",
			prompt: "Replay me",
			mode: "act",
		});
		expect(sendReply).toMatchObject({ ok: true, result: { accepted: true } });

		const first = await nextEvent(browser, "replay-1");
		const second = await nextEvent(browser, "replay-1");
		const third = await nextEvent(browser, "replay-1");
		expect([first.seq, second.seq, third.seq]).toEqual([1, 2, 3]);
		expect(third.event).toMatchObject({ type: "turn.done", finishReason: "completed" });

		browser.terminate();
		await browser.closed;

		const reconnected = trackBrowser(new TestBrowserClient(srv.url, cookie));
		await reconnected.waitFor("welcome");
		reconnected.send({
			t: "subscribe",
			machineId,
			sessionId: "replay-1",
			since: { "replay-1": 1 },
		});
		// A ping round-trip ensures the subscribe (and its replay) has been processed.
		reconnected.send({ t: "ping", ts: 99 });
		await reconnected.waitFor("pong");

		const replayedSecond = await nextEvent(reconnected, "replay-1");
		expect(replayedSecond.seq).toBe(2);
		expect(replayedSecond.event).toEqual(second.event);
		const replayedThird = await nextEvent(reconnected, "replay-1");
		expect(replayedThird.seq).toBe(3);
		expect(replayedThird.event).toEqual(third.event);

		// Seq 1 (already seen) is not replayed.
		await expect(reconnected.waitFor("session.event", undefined, 120)).rejects.toThrow(/timed out/);
	});

	it("revoking the machine mid-session disconnects the agent and rejects pending approvals", async () => {
		const test = await setup();
		const { srv, cookie, browser, machineId, agent } = test;
		const sessionId = await createSession(test);
		await readPreApprovalEvents(browser, sessionId);
		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);

		const agentClosed = new Promise<number>((resolve) => {
			agent.socket.once("close", (code) => resolve(code));
		});
		const revokeResponse = await fetch(`${srv.url}/api/machines/${machineId}`, {
			method: "DELETE",
			headers: { cookie },
		});
		expect(revokeResponse.status).toBe(200);

		expect(await agentClosed).toBe(4403);

		const resolved = await browser.waitFor(
			"approval.resolved",
			(frame) => frame.approvalId === approval.approvalId,
		);
		expect(resolved).toMatchObject({ approved: false, reason: "Agent disconnected." });

		const machines = await browser.waitFor("machines", (frame) => frame.machines.length === 0);
		expect(machines.machines).toEqual([]);

		const offlineReply = await command(browser, machineId, "sessions.list", {});
		expect(offlineReply).toMatchObject({ ok: false, error: { code: "machine_offline" } });

		expect(auditActions(srv, machineId)).toContain("machine.revoked");
	});

	it("replacing a duplicate agent closes the old socket with 4409 and keeps pending approvals", async () => {
		const test = await setup();
		const { srv, browser, machineId, pairing } = test;
		const sessionId = await createSession(test);
		await readPreApprovalEvents(browser, sessionId);
		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);

		const firstAgent = test.agent;
		const firstClosed = new Promise<number>((resolve) => {
			firstAgent.socket.once("close", (code) => resolve(code));
		});
		const secondAgent = trackAgent(
			new FakeAgent({
				serverUrl: srv.url,
				token: pairing.token,
				name: "test-box",
				workspace: "/repo",
				stepDelayMs: 0,
			}),
		);
		const secondWelcome = await secondAgent.ready;
		expect(secondWelcome.machineId).toBe(machineId);
		expect(await firstClosed).toBe(4409);

		// The pending approval survived the replacement and is answered via the new connection.
		browser.send({
			t: "approval.respond",
			machineId,
			approvalId: approval.approvalId,
			approved: true,
		});
		const resolved = await browser.waitFor(
			"approval.resolved",
			(frame) => frame.approvalId === approval.approvalId,
		);
		expect(resolved.approved).toBe(true);

		await waitUntil(() =>
			secondAgent.approvalResponses.some(
				(response) => response.approvalId === approval.approvalId && response.approved,
			),
		);

		// RPC now round-trips through the replacement agent.
		const listReply = await command(browser, machineId, "sessions.list", {});
		const listResult = expectOkReply(listReply);
		expect(Array.isArray(listResult.sessions)).toBe(true);

		expect(auditActions(srv, machineId)).toContain("machine.replaced");
	});

	it("logs in two users and rejects viewer mutations over the WebSocket", async () => {
		const test = await setup();
		const { srv, cookie, machineId, browser } = test;
		const { cookie: viewerCookie } = await createUserAndLogin(srv.url, cookie, {
			username: "viewer",
			password: "viewer-pw",
			role: "viewer",
		});
		const viewer = trackBrowser(new TestBrowserClient(srv.url, viewerCookie));
		const welcome = await viewer.waitFor("welcome");
		expect(welcome.user).toMatchObject({ username: "viewer", role: "viewer" });
		await viewer.waitFor("machines");
		viewer.send({ t: "subscribe", machineId });

		// Read-only RPCs are allowed for viewers.
		const listReply = await command(viewer, machineId, "sessions.list", {});
		expect(listReply).toMatchObject({ ok: true });

		// Mutating RPCs are rejected with `forbidden` and audited as `auth.forbidden`.
		const sendReply = await command(viewer, machineId, "sessions.send", {
			sessionId: "s1",
			prompt: "hi",
			mode: "act",
		});
		expect(sendReply).toMatchObject({ ok: false, error: { code: "forbidden" } });

		// Approval responses are rejected for viewers too (the approval still shows to admins).
		const sessionId = await createSession(test);
		await readPreApprovalEvents(browser, sessionId);
		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);
		viewer.send({
			t: "approval.respond",
			machineId,
			approvalId: approval.approvalId,
			approved: true,
		});
		const denied = await viewer.waitFor("error", (frame) => frame.code === "forbidden");
		expect(denied.message).toContain("approval");

		const forbidden = auditEntries(srv, machineId).filter(
			(entry) => entry.action === "auth.forbidden" && entry.actor === "viewer",
		);
		expect(forbidden.length).toBeGreaterThanOrEqual(2);
	});

	it("forwards workspace discovery RPCs (files, commands, dirs) to the agent", async () => {
		const { browser, machineId } = await setup();

		const filesReply = await command(browser, machineId, "workspace.files", {
			workspaceRoot: "/repo",
			query: "src",
			limit: 10,
		});
		expect(expectOkReply(filesReply)).toEqual({ files: ["src/app.ts", "src/index.ts"] });

		const commandsReply = await command(browser, machineId, "workspace.commands", {});
		expect(expectOkReply(commandsReply)).toEqual({
			commands: [{ name: "release-notes", kind: "workflow", description: "Draft release notes" }],
		});

		const dirsReply = await command(browser, machineId, "workspace.dirs", { path: "/repo" });
		const dirs = expectOkReply(dirsReply);
		expect(dirs.path).toBe("/repo");
		expect(dirs.parent).toBe("/");
		expect(dirs.entries).toEqual([
			{ name: "docs", path: "/repo/docs" },
			{ name: "src", path: "/repo/src" },
		]);

		// The agent's validation error for a missing directory round-trips through the relay.
		const missingReply = await command(browser, machineId, "workspace.dirs", { path: "/nope" });
		expect(missingReply.ok).toBe(false);
		if (!missingReply.ok) expect(missingReply.error.code).toBe("invalid_params");
	});
});

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() >= deadline) throw new Error("condition not met in time");
		await sleep(10);
	}
}
