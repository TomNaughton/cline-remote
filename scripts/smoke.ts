/**
 * Programmatic end-to-end smoke test: real Fastify server + fake agent + fake browser.
 * No browser, no Cline install and no LLM calls — CI-safe.
 *
 * Flow: login → create pairing token → connect fake agent → connect browser (`/ws/browser`) →
 * subscribe → `sessions.create` → assert streamed events in order → `approval.requested` →
 * `approval.respond` → `tool.completed` + `turn.done` → `sessions.send` (accepted) → `turn.done`.
 *
 * Prints `SMOKE OK` and exits 0 on success; prints the offending frame and exits 1 on failure.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BrowserToServerFrame,
	parseServerToBrowserFrame,
	type ServerToBrowserFrame,
} from "@cline-remote/protocol";
import WebSocket from "ws";
import type { ServerConfig } from "../apps/server/src/config.js";
import { openDatabase } from "../apps/server/src/db/database.js";
import { createLogger } from "../apps/server/src/log.js";
import { buildServer } from "../apps/server/src/server.js";
import { FakeAgent } from "./fake-agent.js";

class SmokeFailure extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SmokeFailure";
	}
}

function fail(message: string, frame?: unknown): never {
	if (frame !== undefined) console.error("offending frame:", JSON.stringify(frame));
	throw new SmokeFailure(message);
}

function check(condition: unknown, message: string, frame?: unknown): asserts condition {
	if (!condition) fail(message, frame);
}

type FrameType = ServerToBrowserFrame["t"];
type FrameOf<T extends FrameType> = Extract<ServerToBrowserFrame, { t: T }>;

/** Minimal browser-side WS client for the smoke flow (sequential awaits, single waiter). */
class SmokeBrowser {
	private readonly socket: WebSocket;
	private readonly frames: ServerToBrowserFrame[] = [];
	private waiter:
		| {
				match: (frame: ServerToBrowserFrame) => boolean;
				resolve: (frame: ServerToBrowserFrame) => void;
				timer: NodeJS.Timeout;
		  }
		| undefined;

	constructor(baseUrl: string, cookie: string) {
		const wsUrl = `${baseUrl.replace(/^http:/, "ws:")}/ws/browser`;
		this.socket = new WebSocket(wsUrl, { headers: { cookie } });
		this.socket.on("error", () => {});
		this.socket.on("message", (data) => {
			let frame: ServerToBrowserFrame;
			try {
				frame = parseServerToBrowserFrame(JSON.parse(data.toString()));
			} catch {
				return;
			}
			if (this.waiter?.match(frame)) {
				const waiter = this.waiter;
				this.waiter = undefined;
				clearTimeout(waiter.timer);
				waiter.resolve(frame);
				return;
			}
			this.frames.push(frame);
		});
	}

	send(frame: BrowserToServerFrame): void {
		this.socket.send(JSON.stringify(frame));
	}

	waitFor<T extends FrameType>(
		type: T,
		predicate?: (frame: FrameOf<T>) => boolean,
		timeoutMs = 5_000,
	): Promise<FrameOf<T>> {
		const match = (frame: ServerToBrowserFrame): boolean =>
			frame.t === type && (predicate === undefined || predicate(frame as FrameOf<T>));
		const existing = this.frames.findIndex(match);
		if (existing >= 0) {
			const [frame] = this.frames.splice(existing, 1);
			return Promise.resolve(frame as FrameOf<T>);
		}
		return new Promise<FrameOf<T>>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiter = undefined;
				reject(new Error(`timed out waiting for ${type} frame`));
			}, timeoutMs);
			this.waiter = {
				match,
				resolve: (frame) => resolve(frame as FrameOf<T>),
				timer,
			};
		});
	}

	terminate(): void {
		this.socket.terminate();
	}
}

function smokeConfig(): ServerConfig {
	return {
		port: 0,
		host: "127.0.0.1",
		dataDir: join(tmpdir(), "cline-remote-smoke"),
		adminPassword: "smoke-admin-password",
		adminPasswordGenerated: false,
		sessionSecret: "smoke-session-secret-0123456789abcdef",
		cookieSecure: false,
		trustProxy: false,
		approvalTimeoutMs: 600_000,
		logLevel: "silent",
		webDistDir: join(tmpdir(), "cline-remote-smoke-missing-web-dist"),
	};
}

interface PairingResponse {
	machineId: string;
	token: string;
}

async function runSmoke(): Promise<void> {
	const config = smokeConfig();
	const db = openDatabase(":memory:");
	const built = await buildServer(config, { db, logger: createLogger("silent") });
	await built.app.listen({ port: 0, host: "127.0.0.1" });
	let agent: FakeAgent | undefined;
	let browser: SmokeBrowser | undefined;

	try {
		const address = built.app.server.address();
		if (address === null || typeof address === "string") {
			fail("server did not bind to a TCP port");
		}
		const baseUrl = `http://127.0.0.1:${address.port}`;

		// 1. Login → session cookie.
		const loginResponse = await fetch(`${baseUrl}/api/auth/login`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username: "admin", password: config.adminPassword }),
		});
		check(loginResponse.status === 200, `login failed with status ${loginResponse.status}`);
		const cookie = (loginResponse.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		check(cookie.startsWith("cr_session="), "login did not set the cr_session cookie");

		// 2. Create a pairing token.
		const pairResponse = await fetch(`${baseUrl}/api/machines/pairing-token`, {
			method: "POST",
			headers: { "content-type": "application/json", cookie },
			body: JSON.stringify({ name: "smoke-agent" }),
		});
		check(pairResponse.status === 200, `pairing-token failed with status ${pairResponse.status}`);
		const pairing = (await pairResponse.json()) as PairingResponse;
		const { machineId } = pairing;

		// 3. Connect the fake agent.
		agent = new FakeAgent({
			serverUrl: baseUrl,
			token: pairing.token,
			name: "smoke-agent",
			workspace: process.cwd(),
			stepDelayMs: 0,
		});
		const welcomeAgent = await agent.ready;
		check(welcomeAgent.machineId === machineId, "agent welcome machineId mismatch");

		// 4. Connect the browser with the session cookie.
		browser = new SmokeBrowser(baseUrl, cookie);
		const welcome = await browser.waitFor("welcome");
		check(welcome.protocolVersion === "1", "browser welcome protocolVersion mismatch", welcome);
		check(welcome.user.username === "admin", "browser welcome user mismatch", welcome);

		const machines = await browser.waitFor("machines", (frame) =>
			frame.machines.some((machine) => machine.id === machineId && machine.online),
		);
		check(
			machines.machines.some((machine) => machine.id === machineId && machine.online),
			"machine is not online after agent connect",
			machines,
		);

		browser.send({ t: "subscribe", machineId });

		// 5. Create a session and watch the scripted stream.
		browser.send({
			t: "command",
			id: "create",
			machineId,
			method: "sessions.create",
			params: {
				prompt: "Read the README",
				mode: "act",
				providerId: "anthropic",
				modelId: "claude-sonnet-4-5",
			},
		});
		const createReply = await browser.waitFor("reply", (frame) => frame.id === "create");
		check(createReply.ok === true, "sessions.create reply not ok", createReply);
		const sessionId = (createReply.result as { sessionId?: string }).sessionId;
		check(
			typeof sessionId === "string" && sessionId.length > 0,
			"no sessionId in reply",
			createReply,
		);

		const expectedSequence = [
			"session.status",
			"assistant.delta",
			"assistant.delta",
			"reasoning.delta",
			"tool.started",
		];
		let lastSeq = 0;
		for (let index = 0; index < expectedSequence.length; index++) {
			const frame = await browser.waitFor(
				"session.event",
				(candidate) => candidate.sessionId === sessionId,
			);
			const expectedSeq = lastSeq + 1;
			check(frame.seq === expectedSeq, `expected seq ${expectedSeq}, got ${frame.seq}`, frame);
			check(
				frame.event.type === expectedSequence[index],
				`expected event ${expectedSequence[index]} at seq ${expectedSeq}, got ${frame.event.type}`,
				frame,
			);
			lastSeq = frame.seq;
		}

		// 6. Approval round-trip (approve).
		const approval = await browser.waitFor(
			"approval.requested",
			(frame) => frame.sessionId === sessionId,
		);
		check(approval.machineId === machineId, "approval machineId mismatch", approval);
		check(approval.request.toolName === "read_file", "approval toolName mismatch", approval);
		check(
			approval.request.approvalId === approval.approvalId &&
				approval.request.sessionId === sessionId,
			"approval request view missing approvalId/sessionId",
			approval,
		);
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
		check(resolved.approved === true, "approval.resolved is not approved", resolved);
		check(
			typeof resolved.resolvedBy === "string",
			"approval.resolved missing resolvedBy",
			resolved,
		);

		const toolCompleted = await browser.waitFor(
			"session.event",
			(candidate) => candidate.sessionId === sessionId,
		);
		check(
			toolCompleted.event.type === "tool.completed" && toolCompleted.event.status === "completed",
			"expected tool.completed (completed) after approval",
			toolCompleted,
		);
		check(toolCompleted.seq === lastSeq + 1, "seq did not continue after approval", toolCompleted);
		lastSeq = toolCompleted.seq;

		const trailingDelta = await browser.waitFor(
			"session.event",
			(candidate) => candidate.sessionId === sessionId,
		);
		check(
			trailingDelta.event.type === "assistant.delta" && trailingDelta.seq === lastSeq + 1,
			"expected trailing assistant.delta",
			trailingDelta,
		);
		lastSeq = trailingDelta.seq;

		const turnDone = await browser.waitFor(
			"session.event",
			(candidate) => candidate.sessionId === sessionId,
		);
		check(
			turnDone.event.type === "turn.done" &&
				turnDone.event.finishReason === "completed" &&
				turnDone.event.iterations === 2 &&
				turnDone.event.usage?.totalCost === 0.002,
			"expected turn.done (completed, iterations 2, usage totalCost 0.002)",
			turnDone,
		);
		lastSeq = turnDone.seq;

		// 7. sessions.send (dispatch → immediate accepted) streams deltas then turn.done.
		browser.send({
			t: "command",
			id: "send",
			machineId,
			method: "sessions.send",
			params: { sessionId, prompt: "Continue please", mode: "act" },
		});
		const sendReply = await browser.waitFor("reply", (frame) => frame.id === "send");
		check(sendReply.ok === true, "sessions.send reply not ok", sendReply);
		const accepted = (sendReply.result as { accepted?: boolean }).accepted;
		check(accepted === true, "sessions.send reply missing accepted:true", sendReply);

		let deltas = 0;
		let sendDone: FrameOf<"session.event"> | undefined;
		while (sendDone === undefined) {
			const frame = await browser.waitFor(
				"session.event",
				(candidate) => candidate.sessionId === sessionId,
			);
			if (frame.event.type === "assistant.delta") {
				check(frame.seq === lastSeq + 1, "out-of-order delta seq after sessions.send", frame);
				lastSeq = frame.seq;
				deltas += 1;
				continue;
			}
			if (frame.event.type === "turn.done") {
				check(frame.seq === lastSeq + 1, "out-of-order turn.done seq", frame);
				sendDone = frame;
				break;
			}
			fail("unexpected event in sessions.send stream", frame);
		}
		check(deltas >= 1, "sessions.send stream had no assistant.delta", sendDone);
		check(
			sendDone.event.finishReason === "completed",
			"turn.done finishReason not completed",
			sendDone,
		);

		check(
			agent.approvalResponses.some(
				(response) => response.approvalId === approval.approvalId && response.approved,
			),
			"fake agent never received the approval response",
		);
	} finally {
		browser?.terminate();
		agent?.terminate();
		await built.close();
	}
}

runSmoke()
	.then(() => {
		console.log("SMOKE OK");
	})
	.catch((error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`SMOKE FAILED: ${message}`);
		if (!(error instanceof SmokeFailure) && error instanceof Error && error.stack) {
			console.error(error.stack);
		}
		process.exitCode = 1;
	});
