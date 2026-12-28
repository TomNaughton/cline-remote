import {
	type AgentRpcMethod,
	type AgentRpcResult,
	type AgentToServerFrame,
	type BrowserToServerFrame,
	type ChatEvent,
	type MachineView,
	ProtocolError,
	type ServerToBrowserFrame,
} from "@cline-remote/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type WebSocket from "ws";
import { AuditRepo } from "../db/audit-repo.js";
import { type Database, openDatabase } from "../db/database.js";
import { createLogger } from "../log.js";
import type { PushPayload, PushSendOptions } from "../push/push-service.js";
import { ApprovalStore } from "./approval-store.js";
import { EventBuffer } from "./event-buffer.js";
import { QuestionStore } from "./question-store.js";
import {
	type BrowserClient,
	isSubscribed,
	Relay,
	type RelayAgentConnection,
	type RelayRegistry,
} from "./relay.js";

/** Fake agent connection recording requests, dispatches and approval responses. */
class FakeConnection implements RelayAgentConnection {
	isOpen = true;
	readonly requests: Array<{ method: AgentRpcMethod; params: unknown }> = [];
	readonly dispatches: Array<{
		method: AgentRpcMethod;
		params: unknown;
		opts?: { onError?: (error: ProtocolError) => void };
	}> = [];
	readonly approvalResponses: Array<{ approvalId: string; approved: boolean; reason?: string }> =
		[];
	readonly questionResponses: Array<{
		questionId: string;
		sessionId: string;
		answer: string;
		answeredBy?: string;
	}> = [];
	requestImpl: (method: AgentRpcMethod, params: unknown) => Promise<unknown> = async (method) => {
		if (method === "sessions.create") return { sessionId: "s_new" };
		if (method === "sessions.list") return { sessions: [] };
		return {};
	};

	request<M extends AgentRpcMethod>(method: M, params: unknown): Promise<AgentRpcResult<M>> {
		this.requests.push({ method, params });
		return this.requestImpl(method, params) as Promise<AgentRpcResult<M>>;
	}

	dispatch(
		method: AgentRpcMethod,
		params: unknown,
		opts?: { onError?: (error: ProtocolError) => void },
	): void {
		this.dispatches.push({ method, params, opts });
	}

	sendApprovalResponse(approvalId: string, approved: boolean, reason?: string): void {
		this.approvalResponses.push({
			approvalId,
			approved,
			...(reason !== undefined ? { reason } : {}),
		});
	}

	sendQuestionResponse(
		questionId: string,
		sessionId: string,
		answer: string,
		answeredBy?: string,
	): void {
		this.questionResponses.push({
			questionId,
			sessionId,
			answer,
			...(answeredBy !== undefined ? { answeredBy } : {}),
		});
	}
}

/** Fake machine registry backed by a map of agent connections. */
class FakeRegistry implements RelayRegistry {
	readonly connections = new Map<string, RelayAgentConnection>();
	views: MachineView[] = [];
	private readonly listeners = new Set<(views: MachineView[]) => void>();

	connectionFor(machineId: string): RelayAgentConnection {
		const connection = this.connections.get(machineId);
		if (!connection?.isOpen) {
			throw new ProtocolError("machine_offline", `Machine ${machineId} is offline`);
		}
		return connection;
	}

	getConnection(machineId: string): RelayAgentConnection | undefined {
		return this.connections.get(machineId);
	}

	isOnline(machineId: string): boolean {
		return this.connections.get(machineId)?.isOpen ?? false;
	}

	listViews(): MachineView[] {
		return this.views;
	}

	onChange(cb: (views: MachineView[]) => void): () => void {
		this.listeners.add(cb);
		return () => {
			this.listeners.delete(cb);
		};
	}

	emitChange(views: MachineView[]): void {
		this.views = views;
		for (const listener of [...this.listeners]) listener(views);
	}
}

let clientCounter = 0;

/** Fake browser client capturing every frame the relay sends. */
class FakeBrowser implements BrowserClient {
	readonly id: string;
	readonly user = { id: "u_admin", username: "admin", role: "admin" } as const;
	readonly socket = undefined as unknown as WebSocket;
	readonly subscriptions = new Set<string>();
	alive = true;
	readonly sent: ServerToBrowserFrame[] = [];

	constructor(id?: string) {
		this.id = id ?? `b_${++clientCounter}`;
	}

	send(frame: ServerToBrowserFrame): void {
		this.sent.push(frame);
	}

	subscribed(machineId: string, sessionId?: string): boolean {
		return isSubscribed(this.subscriptions, machineId, sessionId);
	}

	framesOf<T extends ServerToBrowserFrame["t"]>(
		type: T,
	): Extract<ServerToBrowserFrame, { t: T }>[] {
		return this.sent.filter((frame) => frame.t === type) as Extract<
			ServerToBrowserFrame,
			{ t: T }
		>[];
	}
}

interface Harness {
	relay: Relay;
	registry: FakeRegistry;
	buffer: EventBuffer;
	approvals: ApprovalStore;
	questions: QuestionStore;
	audit: AuditRepo;
	db: Database;
	close(): void;
}

const harnesses: Harness[] = [];

function makeHarness(
	options: {
		approvalTimeoutMs?: number;
		push?: (payload: PushPayload, sendOptions?: PushSendOptions) => void;
	} = {},
): Harness {
	const db = openDatabase(":memory:");
	const audit = new AuditRepo(db);
	const registry = new FakeRegistry();
	const buffer = new EventBuffer();
	const approvals = new ApprovalStore();
	const questions = new QuestionStore();
	const relay = new Relay({
		registry,
		buffer,
		approvals,
		questions,
		audit,
		logger: createLogger("silent"),
		approvalTimeoutMs: options.approvalTimeoutMs ?? 10_000,
		...(options.push !== undefined ? { push: options.push } : {}),
	});
	const harness: Harness = {
		relay,
		registry,
		buffer,
		approvals,
		questions,
		audit,
		db,
		close: () => db.close(),
	};
	harnesses.push(harness);
	return harness;
}

afterEach(() => {
	for (const harness of harnesses.splice(0)) harness.close();
});

const delta = (text: string): ChatEvent => ({ type: "assistant.delta", text });

function sessionEvent(
	sessionId: string,
	seq: number,
	event: ChatEvent = delta(`e${seq}`),
): Extract<AgentToServerFrame, { t: "session.event" }> {
	return { t: "session.event", sessionId, seq, event };
}

function approvalRequested(
	approvalId: string,
	sessionId = "s1",
): Extract<AgentToServerFrame, { t: "approval.requested" }> {
	return {
		t: "approval.requested",
		approvalId,
		sessionId,
		request: {
			toolName: "read_file",
			input: { path: "README.md" },
			iteration: 1,
			agentId: "agent",
			conversationId: sessionId,
		},
	};
}

function questionRequested(
	questionId: string,
	sessionId = "s1",
): Extract<AgentToServerFrame, { t: "question.request" }> {
	return {
		t: "question.request",
		questionId,
		sessionId,
		question: "Which file should I edit?",
		options: ["README.md", "src/index.ts"],
		requestedAt: 1,
		expiresAt: 2,
	};
}

function connect(harness: Harness, machineId = "m1"): FakeConnection {
	const connection = new FakeConnection();
	harness.registry.connections.set(machineId, connection);
	return connection;
}

function addBrowser(harness: Harness, browser: FakeBrowser): FakeBrowser {
	harness.relay.addBrowser(browser);
	return browser;
}

function commandFrame(
	id: string,
	machineId: string,
	method: AgentRpcMethod,
	params: unknown,
): Extract<BrowserToServerFrame, { t: "command" }> {
	return { t: "command", id, machineId, method, params };
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function lastReply(browser: FakeBrowser, id: string) {
	const replies = browser.framesOf("reply").filter((reply) => reply.id === id);
	return replies[replies.length - 1];
}

describe("Relay browser commands", () => {
	it("rejects methods outside the allow-list with unknown_method", async () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		const frame = {
			t: "command",
			id: "c1",
			machineId: "m1",
			method: "evil.method",
			params: {},
		} as unknown as Extract<BrowserToServerFrame, { t: "command" }>;

		await harness.relay.handleBrowserFrame(browser, frame);

		expect(lastReply(browser, "c1")).toMatchObject({
			ok: false,
			error: { code: "unknown_method" },
		});
	});

	it("rejects invalid params without contacting the agent", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());

		await harness.relay.handleBrowserFrame(browser, commandFrame("c1", "m1", "sessions.send", {}));

		expect(lastReply(browser, "c1")).toMatchObject({
			ok: false,
			error: { code: "invalid_params" },
		});
		expect(connection.dispatches).toEqual([]);
		expect(connection.requests).toEqual([]);
	});

	it("replies machine_offline when no agent is connected", async () => {
		const harness = makeHarness();
		const browser = addBrowser(harness, new FakeBrowser());

		await harness.relay.handleBrowserFrame(browser, commandFrame("c1", "m1", "sessions.list", {}));

		expect(lastReply(browser, "c1")).toMatchObject({
			ok: false,
			error: { code: "machine_offline" },
		});
	});

	it("forwards request-mode commands and returns the agent result", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());

		await harness.relay.handleBrowserFrame(
			browser,
			commandFrame("c1", "m1", "sessions.list", { limit: 5 }),
		);

		expect(lastReply(browser, "c1")).toMatchObject({ ok: true, result: { sessions: [] } });
		expect(connection.requests).toHaveLength(1);
		expect(connection.requests[0]).toMatchObject({ method: "sessions.list" });
		// Read-only commands are not audited.
		expect(harness.audit.list().map((entry) => entry.action)).not.toContain("sessions.list");
	});

	it("propagates ProtocolError codes from the agent", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		connection.requestImpl = async () => {
			throw new ProtocolError("hub_unavailable", "Hub is not running");
		};
		const browser = addBrowser(harness, new FakeBrowser());

		await harness.relay.handleBrowserFrame(browser, commandFrame("c1", "m1", "hub.status", {}));

		expect(lastReply(browser, "c1")).toMatchObject({
			ok: false,
			error: { code: "hub_unavailable", message: "Hub is not running" },
		});
	});

	it("dispatches dispatch-mode commands, replies accepted and audits them", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());

		await harness.relay.handleBrowserFrame(
			browser,
			commandFrame("c1", "m1", "sessions.send", {
				sessionId: "s1",
				prompt: "hello",
				mode: "act",
			}),
		);

		expect(lastReply(browser, "c1")).toMatchObject({ ok: true, result: { accepted: true } });
		expect(connection.dispatches).toHaveLength(1);
		expect(connection.dispatches[0]?.method).toBe("sessions.send");
		expect(connection.requests).toEqual([]);

		const entry = harness.audit.list().find((e) => e.action === "sessions.send");
		expect(entry).toMatchObject({ actor: "admin", machineId: "m1", sessionId: "s1" });
	});

	it("audits sessions.create with the session id returned by the agent", async () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());

		await harness.relay.handleBrowserFrame(
			browser,
			commandFrame("c1", "m1", "sessions.create", {
				prompt: "hello",
				mode: "act",
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5",
			}),
		);

		expect(lastReply(browser, "c1")).toMatchObject({ ok: true, result: { sessionId: "s_new" } });
		const entry = harness.audit.list().find((e) => e.action === "sessions.create");
		expect(entry).toMatchObject({
			actor: "admin",
			machineId: "m1",
			sessionId: "s_new",
			detail: JSON.stringify({ ok: true }),
		});
	});

	it("surfaces late dispatch failures as an error notify and audits them", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");

		await harness.relay.handleBrowserFrame(
			browser,
			commandFrame("c1", "m1", "sessions.send", {
				sessionId: "s1",
				prompt: "hello",
				mode: "act",
			}),
		);

		const onError = connection.dispatches[0]?.opts?.onError;
		expect(onError).toBeDefined();
		onError?.(new ProtocolError("hub_unavailable", "Hub is down"));

		const notify = browser.framesOf("notify")[0];
		expect(notify).toMatchObject({ level: "error" });
		expect(notify?.text).toContain("sessions.send failed");
		const failure = harness.audit
			.list()
			.find((entry) => entry.action === "sessions.send" && entry.detail?.includes('"ok":false'));
		expect(failure).toBeDefined();
	});
});

describe("Relay session events and subscriptions", () => {
	it("fans out session events only to subscribed browsers", () => {
		const harness = makeHarness();
		const machineSub = addBrowser(harness, new FakeBrowser("machine"));
		const sessionSub = addBrowser(harness, new FakeBrowser("session"));
		const otherSession = addBrowser(harness, new FakeBrowser("other-session"));
		const otherMachine = addBrowser(harness, new FakeBrowser("other-machine"));
		const noSub = addBrowser(harness, new FakeBrowser("none"));

		machineSub.subscriptions.add("sub:m1");
		sessionSub.subscriptions.add("sub:m1:s1");
		otherSession.subscriptions.add("sub:m1:s2");
		otherMachine.subscriptions.add("sub:m2");

		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1, delta("hello")));

		for (const browser of [machineSub, sessionSub]) {
			expect(browser.framesOf("session.event")).toHaveLength(1);
			expect(browser.framesOf("session.event")[0]).toEqual({
				t: "session.event",
				machineId: "m1",
				sessionId: "s1",
				seq: 1,
				event: delta("hello"),
			});
		}
		expect(otherSession.sent).toEqual([]);
		expect(otherMachine.sent).toEqual([]);
		expect(noSub.sent).toEqual([]);
	});

	it("buffers events and drops duplicate or stale seq", () => {
		const harness = makeHarness();
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");

		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1, delta("one")));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 2, delta("two")));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 2, delta("duplicate")));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1, delta("stale")));

		expect(browser.framesOf("session.event").map((frame) => frame.seq)).toEqual([1, 2]);
		expect(harness.buffer.lastSeq("m1", "s1")).toBe(2);
		expect(harness.buffer.since("m1", "s1", 0).map((entry) => entry.event)).toEqual([
			delta("one"),
			delta("two"),
		]);
	});

	it("keeps the browser-visible sequence monotonic across an agent restart", () => {
		// Regression: an agent restart resets its in-memory per-session counter to 1. The relay must
		// still accept those events (and keep numbering them forward), otherwise live updates stop
		// for every existing session until the browser re-hydrates from the transcript.
		const harness = makeHarness();
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");

		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1, delta("one")));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 2, delta("two")));

		// Agent process restarts: new connection epoch, its per-session counter starts at 1 again.
		harness.relay.handleAgentConnected("m1");
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1, delta("three")));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 2, delta("four")));
		// Duplicates within the new connection are still dropped.
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 2, delta("duplicate")));

		expect(browser.framesOf("session.event").map((frame) => [frame.seq, frame.event])).toEqual([
			[1, delta("one")],
			[2, delta("two")],
			[3, delta("three")],
			[4, delta("four")],
		]);
		expect(harness.buffer.lastSeq("m1", "s1")).toBe(4);
		// Cursors handed out before the restart still replay what they missed.
		expect(harness.buffer.since("m1", "s1", 2).map((entry) => entry.seq)).toEqual([3, 4]);
	});

	it("exposes a unique epoch per relay instance", () => {
		const first = makeHarness().relay.epoch;
		const second = makeHarness().relay.epoch;
		expect(first.length).toBeGreaterThan(0);
		expect(first).not.toBe(second);
	});

	it("replays buffered events after since on subscribe, keeping original seq order", async () => {
		const harness = makeHarness();
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 2));
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 3));
		harness.relay.handleAgentFrame("m1", sessionEvent("s2", 1));

		const browser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(browser, {
			t: "subscribe",
			machineId: "m1",
			since: { s1: 1 },
		});

		const replayed = browser.framesOf("session.event");
		expect(replayed.map((frame) => [frame.sessionId, frame.seq])).toEqual([
			["s1", 2],
			["s1", 3],
		]);
		expect(browser.subscribed("m1")).toBe(true);

		// Live events after the subscription continue from the buffer's last seq.
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 4));
		expect(browser.framesOf("session.event").map((frame) => frame.seq)).toEqual([2, 3, 4]);
	});

	it("restricts session-scoped subscribe replay to that session", async () => {
		const harness = makeHarness();
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1));
		harness.relay.handleAgentFrame("m1", sessionEvent("s2", 1));
		harness.relay.handleAgentFrame("m1", sessionEvent("s2", 2));

		const browser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(browser, {
			t: "subscribe",
			machineId: "m1",
			sessionId: "s2",
			since: { s1: 0, s2: 0 },
		});

		expect(browser.framesOf("session.event").map((frame) => [frame.sessionId, frame.seq])).toEqual([
			["s2", 1],
			["s2", 2],
		]);
		expect(browser.subscribed("m1", "s2")).toBe(true);
		expect(browser.subscribed("m1", "s1")).toBe(false);
	});

	it("unsubscribe removes a session subscription or every subscription for a machine", async () => {
		const harness = makeHarness();
		const browser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(browser, { t: "subscribe", machineId: "m1" });
		await harness.relay.handleBrowserFrame(browser, {
			t: "subscribe",
			machineId: "m1",
			sessionId: "s1",
		});
		await harness.relay.handleBrowserFrame(browser, { t: "subscribe", machineId: "m2" });

		await harness.relay.handleBrowserFrame(browser, {
			t: "unsubscribe",
			machineId: "m1",
			sessionId: "s1",
		});
		expect(browser.subscriptions.has("sub:m1:s1")).toBe(false);
		expect(browser.subscribed("m1")).toBe(true);

		await harness.relay.handleBrowserFrame(browser, { t: "unsubscribe", machineId: "m1" });
		expect(browser.subscriptions.has("sub:m1")).toBe(false);
		expect(browser.subscriptions.has("sub:m1:s1")).toBe(false);
		expect(browser.subscribed("m2")).toBe(true);
	});

	it("pushes machines frames on registry changes until the browser is removed", () => {
		const harness = makeHarness();
		const browser = addBrowser(harness, new FakeBrowser());
		const view: MachineView = {
			id: "m1",
			name: "box",
			online: true,
			workspaces: [],
			hubHealthy: true,
		};

		harness.registry.emitChange([view]);
		expect(browser.framesOf("machines")).toEqual([{ t: "machines", machines: [view] }]);

		harness.relay.removeBrowser(browser);
		harness.registry.emitChange([]);
		expect(browser.framesOf("machines")).toHaveLength(1);
	});

	it("answers browser ping with pong", async () => {
		const harness = makeHarness();
		const browser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(browser, { t: "ping", ts: 1234 });
		expect(browser.framesOf("pong")).toEqual([{ t: "pong", ts: 1234 }]);
	});
});

describe("Relay approvals", () => {
	it("forwards approval requests to subscribed browsers with the full request view", () => {
		const harness = makeHarness({ approvalTimeoutMs: 5000 });
		const machineBrowser = addBrowser(harness, new FakeBrowser("machine"));
		const sessionBrowser = addBrowser(harness, new FakeBrowser("session"));
		const unrelatedBrowser = addBrowser(harness, new FakeBrowser("unrelated"));
		machineBrowser.subscriptions.add("sub:m1");
		sessionBrowser.subscriptions.add("sub:m1:s1");
		unrelatedBrowser.subscriptions.add("sub:m1:s2");

		const before = Date.now();
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		const expectedFrame = {
			t: "approval.requested",
			machineId: "m1",
			approvalId: "appr_1",
			sessionId: "s1",
			request: {
				approvalId: "appr_1",
				sessionId: "s1",
				toolName: "read_file",
				input: { path: "README.md" },
				iteration: 1,
				agentId: "agent",
				conversationId: "s1",
			},
		};
		for (const browser of [machineBrowser, sessionBrowser]) {
			expect(browser.framesOf("approval.requested")[0]).toMatchObject(expectedFrame);
			const frame = browser.framesOf("approval.requested")[0];
			expect(frame?.requestedAt).toBeGreaterThanOrEqual(before);
			expect(frame?.expiresAt).toBe((frame?.requestedAt ?? 0) + 5000);
		}
		expect(unrelatedBrowser.sent).toEqual([]);

		const pending = harness.approvals.get("appr_1");
		expect(pending?.requestedAt).toBeGreaterThanOrEqual(before);
		expect(pending?.expiresAt).toBe((pending?.requestedAt ?? 0) + 5000);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("approval.requested");
	});

	it("first decision wins and a late response gets approval_not_found", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		const first = addBrowser(harness, new FakeBrowser("b_first"));
		const second = addBrowser(harness, new FakeBrowser("b_second"));
		first.subscriptions.add("sub:m1");
		second.subscriptions.add("sub:m1");

		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		await harness.relay.handleBrowserFrame(first, {
			t: "approval.respond",
			machineId: "m1",
			approvalId: "appr_1",
			approved: true,
		});

		expect(connection.approvalResponses).toEqual([{ approvalId: "appr_1", approved: true }]);
		for (const browser of [first, second]) {
			expect(browser.framesOf("approval.resolved")).toEqual([
				{
					t: "approval.resolved",
					machineId: "m1",
					approvalId: "appr_1",
					approved: true,
					resolvedBy: "b_first",
				},
			]);
		}
		expect(harness.approvals.get("appr_1")).toBeUndefined();

		await harness.relay.handleBrowserFrame(second, {
			t: "approval.respond",
			machineId: "m1",
			approvalId: "appr_1",
			approved: false,
		});
		expect(second.framesOf("error")[0]).toMatchObject({ code: "approval_not_found" });
		expect(connection.approvalResponses).toHaveLength(1);

		expect(harness.audit.list().map((entry) => entry.action)).toContain("approval.approved");
	});

	it("rejects responses for an unknown id or the wrong machine", async () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		await harness.relay.handleBrowserFrame(browser, {
			t: "approval.respond",
			machineId: "m1",
			approvalId: "missing",
			approved: true,
		});
		expect(browser.framesOf("error")[0]).toMatchObject({ code: "approval_not_found" });

		await harness.relay.handleBrowserFrame(browser, {
			t: "approval.respond",
			machineId: "m2",
			approvalId: "appr_1",
			approved: true,
		});
		expect(browser.framesOf("error")[1]).toMatchObject({ code: "approval_not_found" });
		// The pending approval is untouched by the mismatched response.
		expect(harness.approvals.get("appr_1")).toBeDefined();
	});

	it("re-sends still-pending approvals on subscribe for the matching scope only", async () => {
		const harness = makeHarness();
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_2", "s2"));

		const machineBrowser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(machineBrowser, {
			t: "subscribe",
			machineId: "m1",
		});
		expect(machineBrowser.framesOf("approval.requested").map((f) => f.approvalId)).toEqual([
			"appr_1",
			"appr_2",
		]);

		const sessionBrowser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(sessionBrowser, {
			t: "subscribe",
			machineId: "m1",
			sessionId: "s2",
		});
		expect(sessionBrowser.framesOf("approval.requested").map((f) => f.approvalId)).toEqual([
			"appr_2",
		]);
	});

	it("keeps pending approvals when the browser disconnects", () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		harness.relay.removeBrowser(browser);
		expect(harness.approvals.get("appr_1")).toBeDefined();
	});

	it("auto-rejects expired approvals and reports approval_expired to late browsers", async () => {
		const harness = makeHarness({ approvalTimeoutMs: 40 });
		const connection = connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");

		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));
		expect(connection.approvalResponses).toEqual([]);

		await sleep(90);

		expect(connection.approvalResponses).toEqual([
			{ approvalId: "appr_1", approved: false, reason: "Approval request timed out." },
		]);
		expect(browser.framesOf("approval.resolved")).toEqual([
			{
				t: "approval.resolved",
				machineId: "m1",
				approvalId: "appr_1",
				approved: false,
				reason: "expired",
			},
		]);
		expect(harness.approvals.get("appr_1")).toBeUndefined();

		await harness.relay.handleBrowserFrame(browser, {
			t: "approval.respond",
			machineId: "m1",
			approvalId: "appr_1",
			approved: true,
		});
		expect(browser.framesOf("error")[0]).toMatchObject({ code: "approval_expired" });

		expect(harness.audit.list().map((entry) => entry.action)).toContain("approval.expired");
	});

	it("resolves pending approvals when the agent reports approval.resolved", () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		harness.relay.handleAgentFrame("m1", {
			t: "approval.resolved",
			approvalId: "appr_1",
			approved: false,
			reason: "cancelled by agent",
		});

		expect(harness.approvals.get("appr_1")).toBeUndefined();
		expect(browser.framesOf("approval.resolved")).toEqual([
			{
				t: "approval.resolved",
				machineId: "m1",
				approvalId: "appr_1",
				approved: false,
				reason: "cancelled by agent",
				resolvedBy: "agent",
			},
		]);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("approval.rejected");
	});

	it("rejects pending approvals when the agent disconnects", () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		// Simulate the agent socket going away: the connection is no longer online.
		harness.registry.connections.delete("m1");
		harness.relay.handleAgentClosed("m1", "socket_closed");

		expect(harness.approvals.get("appr_1")).toBeUndefined();
		expect(browser.framesOf("approval.resolved")).toEqual([
			{
				t: "approval.resolved",
				machineId: "m1",
				approvalId: "appr_1",
				approved: false,
				reason: "Agent disconnected.",
			},
		]);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("approval.rejected");
	});

	it("keeps pending approvals when the agent connection was replaced (machine still online)", () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		// A replacement connection is already attached when the old socket closes.
		harness.relay.handleAgentClosed("m1", "machine_replaced");

		expect(harness.approvals.get("appr_1")).toBeDefined();
		expect(browser.framesOf("approval.resolved")).toEqual([]);
	});
});

describe("Relay questions", () => {
	it("forwards question requests to subscribed browsers with server timestamps", () => {
		const harness = makeHarness({ approvalTimeoutMs: 5000 });
		const machineBrowser = addBrowser(harness, new FakeBrowser("machine"));
		const sessionBrowser = addBrowser(harness, new FakeBrowser("session"));
		const unrelatedBrowser = addBrowser(harness, new FakeBrowser("unrelated"));
		machineBrowser.subscriptions.add("sub:m1");
		sessionBrowser.subscriptions.add("sub:m1:s1");
		unrelatedBrowser.subscriptions.add("sub:m1:s2");

		const before = Date.now();
		harness.relay.handleAgentFrame("m1", questionRequested("question_1", "s1"));

		for (const browser of [machineBrowser, sessionBrowser]) {
			const frame = browser.framesOf("question.requested")[0];
			expect(frame).toMatchObject({
				t: "question.requested",
				machineId: "m1",
				questionId: "question_1",
				sessionId: "s1",
				question: "Which file should I edit?",
				options: ["README.md", "src/index.ts"],
			});
			expect(frame?.requestedAt).toBeGreaterThanOrEqual(before);
			expect(frame?.expiresAt).toBe((frame?.requestedAt ?? 0) + 5000);
		}
		expect(unrelatedBrowser.sent).toEqual([]);
		expect(harness.questions.get("question_1")?.request.options).toEqual([
			"README.md",
			"src/index.ts",
		]);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("question.requested");
	});

	it("routes the first answer to the agent and drops duplicates", async () => {
		const harness = makeHarness();
		const connection = connect(harness);
		const first = addBrowser(harness, new FakeBrowser("b_first"));
		const second = addBrowser(harness, new FakeBrowser("b_second"));
		first.subscriptions.add("sub:m1");
		second.subscriptions.add("sub:m1");

		harness.relay.handleAgentFrame("m1", questionRequested("question_1", "s1"));

		await harness.relay.handleBrowserFrame(first, {
			t: "question.respond",
			machineId: "m1",
			questionId: "question_1",
			answer: "README.md",
		});

		expect(connection.questionResponses).toEqual([
			{
				questionId: "question_1",
				sessionId: "s1",
				answer: "README.md",
				answeredBy: "b_first",
			},
		]);
		for (const browser of [first, second]) {
			expect(browser.framesOf("question.resolved")).toEqual([
				{
					t: "question.resolved",
					machineId: "m1",
					questionId: "question_1",
					sessionId: "s1",
				},
			]);
		}
		expect(harness.questions.get("question_1")).toBeUndefined();

		await harness.relay.handleBrowserFrame(second, {
			t: "question.respond",
			machineId: "m1",
			questionId: "question_1",
			answer: "src/index.ts",
		});
		expect(connection.questionResponses).toHaveLength(1);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("question.answered");
	});

	it("expires unanswered questions with a blank answer to the agent", async () => {
		const harness = makeHarness({ approvalTimeoutMs: 40 });
		const connection = connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");

		harness.relay.handleAgentFrame("m1", questionRequested("question_1", "s1"));
		await sleep(90);

		expect(connection.questionResponses).toEqual([
			{ questionId: "question_1", sessionId: "s1", answer: "" },
		]);
		expect(browser.framesOf("question.resolved")).toEqual([
			{
				t: "question.resolved",
				machineId: "m1",
				questionId: "question_1",
				sessionId: "s1",
			},
		]);
		expect(harness.questions.get("question_1")).toBeUndefined();
		expect(harness.questions.wasExpired("question_1")).toBe(true);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("question.expired");
	});

	it("replays pending questions on subscribe for the matching scope only", async () => {
		const harness = makeHarness();
		harness.relay.handleAgentFrame("m1", questionRequested("question_1", "s1"));
		harness.relay.handleAgentFrame("m1", questionRequested("question_2", "s2"));

		const machineBrowser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(machineBrowser, {
			t: "subscribe",
			machineId: "m1",
		});
		expect(machineBrowser.framesOf("question.requested").map((f) => f.questionId)).toEqual([
			"question_1",
			"question_2",
		]);

		const sessionBrowser = addBrowser(harness, new FakeBrowser());
		await harness.relay.handleBrowserFrame(sessionBrowser, {
			t: "subscribe",
			machineId: "m1",
			sessionId: "s2",
		});
		expect(sessionBrowser.framesOf("question.requested").map((f) => f.questionId)).toEqual([
			"question_2",
		]);
	});

	it("resolves pending questions when the agent disconnects", () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		browser.subscriptions.add("sub:m1");
		harness.relay.handleAgentFrame("m1", questionRequested("question_1", "s1"));

		harness.registry.connections.delete("m1");
		harness.relay.handleAgentClosed("m1", "socket_closed");

		expect(harness.questions.get("question_1")).toBeUndefined();
		expect(browser.framesOf("question.resolved")).toEqual([
			{
				t: "question.resolved",
				machineId: "m1",
				questionId: "question_1",
				sessionId: "s1",
			},
		]);
		expect(harness.audit.list().map((entry) => entry.action)).toContain("question.expired");
	});

	it("ignores responses for unknown ids or the wrong machine", async () => {
		const harness = makeHarness();
		connect(harness);
		const browser = addBrowser(harness, new FakeBrowser());
		harness.relay.handleAgentFrame("m1", questionRequested("question_1", "s1"));

		await harness.relay.handleBrowserFrame(browser, {
			t: "question.respond",
			machineId: "m1",
			questionId: "missing",
			answer: "a",
		});
		await harness.relay.handleBrowserFrame(browser, {
			t: "question.respond",
			machineId: "m2",
			questionId: "question_1",
			answer: "a",
		});
		expect(harness.questions.get("question_1")).toBeDefined();
	});
});

describe("Relay push hooks", () => {
	const machineView: MachineView = {
		id: "m1",
		name: "laptop",
		online: true,
		workspaces: [],
		hubHealthy: true,
	};

	function collect() {
		const pushes: Array<{ payload: PushPayload; options?: PushSendOptions }> = [];
		const harness = makeHarness({
			approvalTimeoutMs: 5000,
			push: (payload, options) => pushes.push({ payload, ...(options ? { options } : {}) }),
		});
		harness.registry.views = [machineView];
		connect(harness);
		return { harness, pushes };
	}

	it("pushes approval requests to all devices with the tool name and a 600s TTL", () => {
		const { harness, pushes } = collect();
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_1", "s1"));

		expect(pushes).toEqual([
			{
				payload: {
					kind: "approval",
					machineId: "m1",
					machineName: "laptop",
					sessionId: "s1",
					approvalId: "appr_1",
					text: "read_file wants to run",
				},
				options: { ttlSec: 600 },
			},
		]);
		// Tool input never leaves the server in the push payload.
		expect(JSON.stringify(pushes[0]?.payload)).not.toContain("README.md");
	});

	it("pushes turn.done only to notifyOnDone subscriptions", () => {
		const { harness, pushes } = collect();
		harness.relay.handleAgentFrame(
			"m1",
			sessionEvent("s1", 1, { type: "turn.done", finishReason: "completed" }),
		);

		expect(pushes).toEqual([
			{
				payload: {
					kind: "turn.done",
					machineId: "m1",
					machineName: "laptop",
					sessionId: "s1",
				},
				options: { requireNotifyOnDone: true },
			},
		]);
	});

	it("pushes turn.error with the (trimmed) error text", () => {
		const { harness, pushes } = collect();
		harness.relay.handleAgentFrame(
			"m1",
			sessionEvent("s1", 1, { type: "turn.error", message: "  rate limited  " }),
		);

		expect(pushes).toEqual([
			{
				payload: {
					kind: "turn.error",
					machineId: "m1",
					machineName: "laptop",
					sessionId: "s1",
					text: "rate limited",
				},
				options: { requireNotifyOnDone: true },
			},
		]);
	});

	it("does not push other chat events or replayed/duplicate events", () => {
		const { harness, pushes } = collect();
		harness.relay.handleAgentFrame("m1", sessionEvent("s1", 1));
		harness.relay.handleAgentFrame(
			"m1",
			sessionEvent("s1", 2, { type: "turn.done", finishReason: "completed" }),
		);
		// Duplicate seq is dropped before the push hook.
		harness.relay.handleAgentFrame(
			"m1",
			sessionEvent("s1", 2, { type: "turn.done", finishReason: "completed" }),
		);

		expect(pushes).toHaveLength(1);
	});

	it("falls back to the machine id when the registry has no view yet", () => {
		const pushes: Array<{ payload: PushPayload; options?: PushSendOptions }> = [];
		const harness = makeHarness({
			push: (payload, options) => pushes.push({ payload, ...(options ? { options } : {}) }),
		});
		connect(harness);
		harness.relay.handleAgentFrame("m1", approvalRequested("appr_2", "s1"));

		expect(pushes[0]?.payload.machineName).toBe("m1");
	});
});
