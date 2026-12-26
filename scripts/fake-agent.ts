/**
 * Fake agent for local development, smoke tests and integration tests — no Cline install or API
 * key required.
 *
 * CLI:
 *   npm run dev:agent -- --server http://localhost:8080 --token crp_... [--name fake-agent]
 *     [--workspace /path] [--script approve|reject|slow]
 * Env fallbacks: CLINE_REMOTE_SERVER, CLINE_REMOTE_TOKEN, CLINE_REMOTE_NAME,
 * CLINE_REMOTE_WORKSPACE, CLINE_REMOTE_SCRIPT.
 *
 * Scripted scenario (step 05):
 * - `sessions.create` → `{sessionId:"fake-<n>"}`, then `session.status running`, two
 *   `assistant.delta`s, a `reasoning.delta`, `tool.started (read_file)`, then `approval.requested`
 *   (waits up to 30 s for `approval.response`); on approve → `tool.completed`, another
 *   `assistant.delta`, `turn.done`; on reject → `tool.completed` failed + `turn.done` cancelled.
 * - `sessions.send` → delta stream, then `turn.done`.
 * - `sessions.abort` → `session.status idle` + `turn.done {finishReason:"aborted"}`.
 * `--script approve|reject` auto-answers approval requests; `--script slow` (default) waits for a
 * browser/UI response.
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	type AgentRpcMethod,
	type AgentToServerFrame,
	type ApprovalRequestView,
	type ChatEvent,
	PROTOCOL_VERSION,
	parseServerFrame,
	type ServerToAgentFrame,
	type SessionSummary,
	validateRpcParams,
	validateRpcResult,
	WS_CLOSE,
} from "@cline-remote/protocol";
import WebSocket from "ws";

const HEARTBEAT_INTERVAL_MS = 15_000;
const APPROVAL_TIMEOUT_MS = 30_000;

export type FakeScript = "approve" | "reject" | "slow";

export interface FakeAgentOptions {
	serverUrl: string;
	token: string;
	name?: string;
	workspace?: string;
	/** All workspaces announced in `hello` (defaults to `[workspace]`). */
	workspaces?: string[];
	/** `approve`/`reject` auto-answer approvals; `slow` (default) waits for a browser response. */
	script?: FakeScript;
	log?: (direction: "→" | "←", payload: unknown) => void;
	/** Delay between streamed events; defaults to 150 ms for `slow` and 0 otherwise. */
	stepDelayMs?: number;
	/** Delay before `script: "approve"|"reject"` answers an approval request. */
	autoDecisionDelayMs?: number;
}

type ApprovalOutcome = "approved" | "rejected" | "aborted";

interface PendingApprovalState {
	sessionId: string;
	approvalId: string;
	settle: (outcome: ApprovalOutcome) => void;
}

function cannedSessions(now: number, workspace: string): SessionSummary[] {
	return [
		{
			sessionId: "fake-session-1",
			title: "Fix the failing tests",
			status: "idle",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			source: "web",
			workspaceRoot: workspace,
			createdAt: now - 3_600_000,
			updatedAt: now - 600_000,
		},
		{
			sessionId: "fake-session-2",
			title: "Add a README section",
			status: "idle",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			source: "web",
			workspaceRoot: workspace,
			createdAt: now - 7_200_000,
			updatedAt: now - 1_800_000,
		},
	];
}

const FAKE_MODELS = [
	{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", supportsReasoning: true },
	{ id: "claude-haiku-4-5", name: "Claude Haiku 4.5", supportsReasoning: false },
];

/** Canned workspace file listing served by `workspace.files`. */
const FAKE_WORKSPACE_FILES = [
	"README.md",
	"package.json",
	"docs/guide.md",
	"src/app.ts",
	"src/index.ts",
];

/** Canned runtime slash commands served by `workspace.commands`. */
const FAKE_WORKSPACE_COMMANDS = [
	{ name: "release-notes", kind: "workflow", description: "Draft release notes" },
];

const FAKE_HOME = "/home/fake";

/** Canned directory tree served by `workspace.dirs` (POSIX-style paths). */
const FAKE_DIR_TREE: Record<string, string[]> = {
	"/": ["home", "repo"],
	"/home": ["fake"],
	"/home/fake": ["projects"],
	"/home/fake/projects": ["demo"],
	"/home/fake/projects/demo": ["src"],
	"/home/fake/projects/demo/src": [],
	"/repo": ["docs", "src"],
	"/repo/docs": [],
	"/repo/src": [],
};

/**
 * In-process fake agent speaking the real agent wire protocol: connects with a pairing token,
 * handshakes (`hello`/`welcome`) and answers RPCs with a scripted streaming + approval scenario.
 * `ready` resolves once `welcome` arrives.
 */
export class FakeAgent {
	readonly socket: WebSocket;
	readonly ready: Promise<{ machineId: string }>;
	/** Every `approval.response` frame the agent received (for assertions in tests). */
	readonly approvalResponses: Array<{ approvalId: string; approved: boolean; reason?: string }> =
		[];
	private readonly log: (direction: "→" | "←", payload: unknown) => void;
	private readonly name: string;
	private readonly workspace: string;
	private readonly workspaces: string[];
	private readonly script: FakeScript;
	private readonly stepDelayMs: number;
	private readonly autoDecisionDelayMs: number;
	private readonly timers = new Set<NodeJS.Timeout>();
	private readonly seqBySession = new Map<string, number>();
	private readonly createdSessions: SessionSummary[] = [];
	private readonly approvalState = new Map<string, PendingApprovalState>();
	private readonly approvalBySession = new Map<string, string>();
	private nextSessionNumber = 1;
	private resolveReady!: (value: { machineId: string }) => void;

	constructor(options: FakeAgentOptions) {
		this.log = options.log ?? (() => {});
		this.name = options.name ?? "fake-agent";
		this.workspaces = options.workspaces ?? [options.workspace ?? process.cwd()];
		this.workspace = this.workspaces[0] ?? process.cwd();
		this.script = options.script ?? "slow";
		this.stepDelayMs = options.stepDelayMs ?? (this.script === "slow" ? 150 : 0);
		this.autoDecisionDelayMs = options.autoDecisionDelayMs ?? 400;

		this.ready = new Promise<{ machineId: string }>((resolve) => {
			this.resolveReady = resolve;
		});

		const wsBase = options.serverUrl
			.replace(/^http:/i, "ws:")
			.replace(/^https:/i, "wss:")
			.replace(/\/+$/, "");
		this.socket = new WebSocket(`${wsBase}/ws/agent`, {
			headers: { authorization: `Bearer ${options.token}` },
		});
		this.socket.on("error", (error) => {
			this.log("←", `socket error: ${error.message}`);
		});
		this.socket.on("open", () => {
			this.send({
				t: "hello",
				protocolVersion: PROTOCOL_VERSION,
				agentVersion: "fake-agent",
				name: this.name,
				hostname: hostname(),
				platform: process.platform,
				arch: process.arch,
				workspaces: this.workspaces,
				hub: { healthy: true, coreVersion: "0.2.3" },
			});
		});
		this.socket.on("message", (data) => {
			this.handleMessage(data.toString());
		});
		this.socket.on("close", () => {
			this.clearTimers();
		});
	}

	get isOpen(): boolean {
		return this.socket.readyState === WebSocket.OPEN;
	}

	/** Sends a raw frame on the agent socket (no-op when the socket is not open). */
	send(frame: AgentToServerFrame | Record<string, unknown>): void {
		this.log("→", frame);
		if (this.socket.readyState !== WebSocket.OPEN) return;
		this.socket.send(JSON.stringify(frame));
	}

	/** Closes the socket and clears pending scripted timers. */
	close(): void {
		this.clearTimers();
		if (
			this.socket.readyState === WebSocket.OPEN ||
			this.socket.readyState === WebSocket.CONNECTING
		) {
			this.socket.close(1000, "shutdown");
		}
	}

	/** Terminates the socket immediately (simulates a crash / network drop). */
	terminate(): void {
		this.clearTimers();
		this.socket.terminate();
	}

	private sendRpcResult(method: AgentRpcMethod, id: string, result: unknown): void {
		this.send({ t: "rpc.reply", id, ok: true, result: validateRpcResult(method, result) });
	}

	private sendRpcError(id: string, code: string, message: string): void {
		this.send({ t: "rpc.reply", id, ok: false, error: { code, message } });
	}

	private handleMessage(text: string): void {
		let raw: unknown;
		try {
			raw = JSON.parse(text);
		} catch {
			return;
		}
		this.log("←", raw);
		let frame: ServerToAgentFrame;
		try {
			frame = parseServerFrame(raw);
		} catch {
			return;
		}
		this.handleServerFrame(frame);
	}

	private handleServerFrame(frame: ServerToAgentFrame): void {
		switch (frame.t) {
			case "welcome":
				this.resolveReady({ machineId: frame.machineId });
				return;
			case "rpc":
				this.handleRpc(frame.id, frame.method, frame.params);
				return;
			case "ping":
				this.send({ t: "pong", ts: frame.ts });
				return;
			case "approval.response": {
				this.approvalResponses.push({
					approvalId: frame.approvalId,
					approved: frame.approved,
					...(frame.reason !== undefined ? { reason: frame.reason } : {}),
				});
				const state = this.approvalState.get(frame.approvalId);
				state?.settle(frame.approved ? "approved" : "rejected");
				return;
			}
			case "bye":
				this.close();
				return;
		}
	}

	private handleRpc(id: string, method: AgentRpcMethod, params: unknown): void {
		let validated: unknown;
		try {
			validated = validateRpcParams(method, params);
		} catch (error) {
			this.sendRpcError(
				id,
				"invalid_params",
				error instanceof Error ? error.message : "Invalid params",
			);
			return;
		}
		const typed = validated as Record<string, unknown>;
		const now = Date.now();
		const allSessions = [...cannedSessions(now, this.workspace), ...this.createdSessions];

		switch (method) {
			case "hub.status":
				this.sendRpcResult(method, id, {
					healthy: true,
					hubUrl: "fake://local",
					coreVersion: "0.2.3",
				});
				return;
			case "sessions.list":
				this.sendRpcResult(method, id, { sessions: allSessions });
				return;
			case "sessions.get": {
				const sessionId = String(typed.sessionId);
				const session = allSessions.find((s) => s.sessionId === sessionId);
				this.sendRpcResult(method, id, session ? { session } : {});
				return;
			}
			case "sessions.messages":
				this.sendRpcResult(method, id, { messages: [] });
				return;
			case "sessions.create": {
				const sessionId = `fake-${this.nextSessionNumber++}`;
				const prompt = String(typed.prompt ?? "");
				this.createdSessions.push({
					sessionId,
					title: prompt.slice(0, 60),
					status: "running",
					providerId: String(typed.providerId ?? "anthropic"),
					modelId: String(typed.modelId ?? "claude-sonnet-4-5"),
					workspaceRoot:
						typeof typed.workspaceRoot === "string" ? typed.workspaceRoot : this.workspace,
					createdAt: now,
					updatedAt: now,
				});
				this.sendRpcResult(method, id, { sessionId });
				void this.runCreateScenario(sessionId, prompt);
				return;
			}
			case "sessions.send": {
				this.sendRpcResult(method, id, { accepted: true });
				void this.runSendScenario(String(typed.sessionId), String(typed.prompt ?? ""));
				return;
			}
			case "sessions.abort": {
				this.sendRpcResult(method, id, { ok: true });
				this.handleAbort(String(typed.sessionId));
				return;
			}
			case "sessions.stop":
				this.sendRpcResult(method, id, { ok: true });
				return;
			case "sessions.delete": {
				const sessionId = String(typed.sessionId);
				const index = this.createdSessions.findIndex((s) => s.sessionId === sessionId);
				if (index >= 0) this.createdSessions.splice(index, 1);
				this.sendRpcResult(method, id, { deleted: index >= 0 });
				return;
			}
			case "sessions.updateMetadata":
				this.sendRpcResult(method, id, { ok: true });
				return;
			case "providers.catalog":
				this.sendRpcResult(method, id, {
					providers: [
						{
							id: "anthropic",
							name: "Anthropic",
							models: FAKE_MODELS,
							configured: true,
							currentModelId: "claude-sonnet-4-5",
							currentReasoning: { enabled: true, effort: "high" },
						},
					],
					lastUsed: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
					defaults: { providerId: "anthropic", modelId: "claude-sonnet-4-5", reasonLevel: "high" },
				});
				return;
			case "providers.models":
				this.sendRpcResult(method, id, { models: FAKE_MODELS });
				return;
			case "approvals.pending":
				this.sendRpcResult(method, id, {
					approvals: [...this.approvalState.values()].map((state) => state.request),
				});
				return;
			case "workspace.files": {
				const query = String(typed.query ?? "")
					.trim()
					.toLowerCase();
				const limit = typeof typed.limit === "number" ? typed.limit : 50;
				const files = FAKE_WORKSPACE_FILES.filter(
					(file) => query.length === 0 || file.toLowerCase().includes(query),
				).slice(0, limit);
				this.sendRpcResult(method, id, { files });
				return;
			}
			case "workspace.commands":
				this.sendRpcResult(method, id, { commands: FAKE_WORKSPACE_COMMANDS });
				return;
			case "workspace.dirs": {
				const rawPath = typeof typed.path === "string" ? typed.path.trim() : "";
				const target = rawPath.length > 0 ? rawPath : FAKE_HOME;
				const normalized = target.length > 1 ? target.replace(/\/+$/, "") : target;
				const children = FAKE_DIR_TREE[normalized];
				if (children === undefined) {
					this.sendRpcError(
						id,
						"invalid_params",
						`Directory does not exist on this machine: ${normalized}`,
					);
					return;
				}
				const segments = normalized.split("/").filter((part) => part.length > 0);
				let parent: string | undefined;
				if (normalized !== "/") {
					parent = segments.length > 1 ? `/${segments.slice(0, -1).join("/")}` : "/";
				}
				this.sendRpcResult(method, id, {
					path: normalized,
					...(parent !== undefined ? { parent } : {}),
					entries: children.map((name) => ({
						name,
						path: `${normalized === "/" ? "" : normalized}/${name}`,
					})),
					shortcuts: [
						{ label: "Home", path: FAKE_HOME },
						...this.workspaces.map((workspace) => ({
							label:
								workspace
									.split("/")
									.filter((part) => part.length > 0)
									.at(-1) ?? workspace,
							path: workspace,
						})),
					],
				});
				return;
			}
			default:
				this.sendRpcError(id, "unknown_method", `fake-agent does not implement ${String(method)}`);
				return;
		}
	}

	private emitEvent(sessionId: string, event: ChatEvent): void {
		const seq = (this.seqBySession.get(sessionId) ?? 0) + 1;
		this.seqBySession.set(sessionId, seq);
		this.send({ t: "session.event", sessionId, seq, event });
	}

	private delay(ms: number): Promise<void> {
		if (ms <= 0) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				this.timers.delete(timer);
				resolve();
			}, ms);
			this.timers.add(timer);
		});
	}

	private clearTimers(): void {
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
	}

	private markSessionIdle(sessionId: string): void {
		const session = this.createdSessions.find((s) => s.sessionId === sessionId);
		if (session) session.status = "idle";
	}

	private async runCreateScenario(sessionId: string, prompt: string): Promise<void> {
		const step = this.stepDelayMs;
		this.emitEvent(sessionId, { type: "session.status", status: "running" });
		await this.delay(step);
		this.emitEvent(sessionId, { type: "assistant.delta", text: "I'll take a look at " });
		await this.delay(step);
		this.emitEvent(sessionId, {
			type: "assistant.delta",
			text: `that request: "${prompt.slice(0, 60)}".`,
		});
		await this.delay(step);
		this.emitEvent(sessionId, {
			type: "reasoning.delta",
			text: "I should read the relevant file before editing.",
		});
		await this.delay(step);
		this.emitEvent(sessionId, {
			type: "tool.started",
			toolCallId: "call_1",
			toolName: "read_file",
			input: { path: "README.md" },
		});
		await this.delay(step);

		const approvalId = `appr_${randomUUID()}`;
		const request: ApprovalRequestView = {
			approvalId,
			sessionId,
			toolName: "read_file",
			input: { path: "README.md" },
			iteration: 1,
			agentId: "fake-agent",
			conversationId: sessionId,
		};
		const outcome = await this.requestApproval(sessionId, approvalId, request);
		if (outcome === "aborted") return;

		if (outcome === "approved") {
			this.emitEvent(sessionId, {
				type: "tool.completed",
				toolCallId: "call_1",
				toolName: "read_file",
				status: "completed",
				output: { content: "# Demo README" },
			});
			await this.delay(step);
			this.emitEvent(sessionId, { type: "assistant.delta", text: "Done reading README.md." });
			await this.delay(step);
			this.emitEvent(sessionId, {
				type: "turn.done",
				finishReason: "completed",
				iterations: 2,
				usage: { inputTokens: 1200, outputTokens: 300, totalCost: 0.002 },
			});
		} else {
			this.emitEvent(sessionId, {
				type: "tool.completed",
				toolCallId: "call_1",
				toolName: "read_file",
				status: "failed",
				error: "Rejected by user.",
			});
			await this.delay(step);
			this.emitEvent(sessionId, { type: "turn.done", finishReason: "cancelled" });
		}
		this.markSessionIdle(sessionId);
	}

	private async runSendScenario(sessionId: string, prompt: string): Promise<void> {
		this.emitEvent(sessionId, { type: "assistant.delta", text: "Continuing: " });
		await this.delay(this.stepDelayMs);
		this.emitEvent(sessionId, {
			type: "assistant.delta",
			text: `handled "${prompt.slice(0, 60)}".`,
		});
		await this.delay(this.stepDelayMs);
		this.emitEvent(sessionId, { type: "turn.done", finishReason: "completed" });
	}

	private requestApproval(
		sessionId: string,
		approvalId: string,
		request: ApprovalRequestView,
	): Promise<ApprovalOutcome> {
		return new Promise<ApprovalOutcome>((resolve) => {
			let settled = false;
			let timer: NodeJS.Timeout;
			const settle = (outcome: ApprovalOutcome): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				this.timers.delete(timer);
				this.approvalState.delete(approvalId);
				if (this.approvalBySession.get(sessionId) === approvalId) {
					this.approvalBySession.delete(sessionId);
				}
				resolve(outcome);
			};

			timer = setTimeout(() => {
				this.timers.delete(timer);
				settle("rejected");
			}, APPROVAL_TIMEOUT_MS);
			this.timers.add(timer);
			this.approvalState.set(approvalId, { sessionId, approvalId, settle });
			this.approvalBySession.set(sessionId, approvalId);

			const { approvalId: _approvalId, sessionId: _sessionId, ...requestPayload } = request;
			this.send({ t: "approval.requested", approvalId, sessionId, request: requestPayload });

			if (this.script === "approve" || this.script === "reject") {
				const auto = setTimeout(() => {
					this.timers.delete(auto);
					settle(this.script === "approve" ? "approved" : "rejected");
				}, this.autoDecisionDelayMs);
				this.timers.add(auto);
			}
		});
	}

	private handleAbort(sessionId: string): void {
		const approvalId = this.approvalBySession.get(sessionId);
		if (approvalId) {
			const state = this.approvalState.get(approvalId);
			if (state) {
				state.settle("aborted");
				this.send({
					t: "approval.resolved",
					approvalId,
					approved: false,
					reason: "Aborted",
				});
			}
		}
		this.emitEvent(sessionId, { type: "session.status", status: "idle" });
		this.emitEvent(sessionId, { type: "turn.done", finishReason: "aborted" });
		this.markSessionIdle(sessionId);
	}
}

function isMainModule(): boolean {
	const entry = process.argv[1];
	return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
}

function runCli(): void {
	const { values } = parseArgs({
		options: {
			server: { type: "string" },
			token: { type: "string" },
			name: { type: "string" },
			workspace: { type: "string", multiple: true },
			script: { type: "string" },
		},
	});

	const serverUrl = values.server ?? process.env.CLINE_REMOTE_SERVER;
	const token = values.token ?? process.env.CLINE_REMOTE_TOKEN;
	if (!serverUrl || !token) {
		console.error(
			"Missing --server/--token (or CLINE_REMOTE_SERVER/CLINE_REMOTE_TOKEN).\n" +
				"Usage: tsx scripts/fake-agent.ts --server http://localhost:8080 --token crp_... " +
				"[--name fake-agent] [--workspace /path ...] [--script approve|reject|slow]",
		);
		process.exit(1);
	}

	const scriptValue = values.script ?? process.env.CLINE_REMOTE_SCRIPT ?? "slow";
	const script: FakeScript =
		scriptValue === "approve" || scriptValue === "reject" ? scriptValue : "slow";
	const format = (direction: "→" | "←", payload: unknown): void => {
		const text = typeof payload === "string" ? payload : JSON.stringify(payload);
		console.log(`[fake-agent ${new Date().toISOString()}] ${direction} ${text}`);
	};

	const cliWorkspaces = Array.isArray(values.workspace) ? values.workspace : [];
	const envWorkspace = process.env.CLINE_REMOTE_WORKSPACE;
	const workspaces =
		cliWorkspaces.length > 0 ? cliWorkspaces : envWorkspace ? [envWorkspace] : [process.cwd()];

	const agent = new FakeAgent({
		serverUrl,
		token,
		name: values.name ?? process.env.CLINE_REMOTE_NAME ?? "fake-agent",
		workspace: workspaces[0],
		workspaces,
		script,
		log: format,
	});

	agent.ready.then(({ machineId }) => {
		console.log(`[fake-agent] connected as machine ${machineId}`);
	});

	const heartbeat = setInterval(() => {
		if (agent.socket.readyState === WebSocket.OPEN) {
			agent.send({ t: "heartbeat", ts: Date.now() });
		}
	}, HEARTBEAT_INTERVAL_MS);

	const shutdown = (): void => {
		clearInterval(heartbeat);
		agent.close();
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);

	agent.socket.on("close", (code, reason) => {
		clearInterval(heartbeat);
		const text = reason.toString();
		console.log(`[fake-agent] socket closed (${code}${text ? ` ${text}` : ""})`);
		// 4403 = revoked/unknown token: fail so supervisors notice.
		process.exitCode = code === WS_CLOSE.revoked ? 1 : 0;
	});
}

if (isMainModule()) runCli();
