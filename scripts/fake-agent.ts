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
	type ConnectorChannel,
	type PendingPromptView,
	PROTOCOL_VERSION,
	parseServerFrame,
	type QuestionRequestView,
	type ServerToAgentFrame,
	type SessionSummary,
	validateRpcParams,
	validateRpcResult,
	WS_CLOSE,
} from "@cline-remote/protocol";
import WebSocket from "ws";

const HEARTBEAT_INTERVAL_MS = 15_000;
const APPROVAL_TIMEOUT_MS = 30_000;

export type FakeScript = "approve" | "reject" | "slow" | "question";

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

interface PendingQuestionState {
	sessionId: string;
	questionId: string;
	request: QuestionRequestView;
	settle: (answer: string) => void;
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

/** Canned plugin lifecycle records served by `plugins.list` / `plugins.reload`. */
const FAKE_PLUGINS = [
	{
		name: "example-plugin",
		status: "ready",
		path: "/home/fake/.cline/plugins/example/index.js",
	},
];

/** Canned plugin slash commands served by `plugins.commands`. */
const FAKE_PLUGIN_COMMANDS = [{ name: "check", description: "Run workspace checks" }];

function fakeConnector(
	channel: string,
	fields: Array<{ key: string; required: boolean; secret: boolean }>,
): ConnectorChannel {
	return {
		channel,
		configured: false,
		running: false,
		fields: fields.map((field) => ({ ...field })),
	};
}

/** Canned connector channels served by `connectors.*` (in-memory, starts unconfigured). */
const FAKE_CONNECTORS: ConnectorChannel[] = [
	fakeConnector("telegram", [{ key: "botToken", required: true, secret: true }]),
	fakeConnector("slack", [
		{ key: "botToken", required: true, secret: true },
		{ key: "baseUrl", required: false, secret: false },
		{ key: "signingSecret", required: false, secret: true },
		{ key: "appToken", required: false, secret: true },
	]),
	fakeConnector("discord", [
		{ key: "applicationId", required: true, secret: false },
		{ key: "botToken", required: true, secret: true },
		{ key: "publicKey", required: true, secret: false },
		{ key: "baseUrl", required: true, secret: false },
	]),
	fakeConnector("gchat", [
		{ key: "credentialsJson", required: true, secret: true },
		{ key: "baseUrl", required: true, secret: false },
	]),
	fakeConnector("whatsapp", [
		{ key: "phoneNumberId", required: true, secret: false },
		{ key: "accessToken", required: true, secret: true },
		{ key: "appSecret", required: true, secret: true },
		{ key: "verifyToken", required: true, secret: true },
		{ key: "baseUrl", required: true, secret: false },
	]),
	fakeConnector("linear", [
		{ key: "apiKey", required: true, secret: true },
		{ key: "webhookSecret", required: true, secret: true },
		{ key: "baseUrl", required: true, secret: false },
	]),
];

/** Canned customisation snapshot served by `settings.list` / `settings.toggle`. */
const FAKE_SETTINGS_SNAPSHOT = {
	workflows: [
		{
			id: "release-notes",
			name: "release-notes",
			path: "/workspace/.cline/workflows/release-notes.md",
			kind: "workflow",
			source: "workspace",
			enabled: true,
			description: "Draft release notes",
			toggleable: true,
		},
	],
	rules: [
		{
			id: "style-guide",
			name: "style-guide",
			path: "/workspace/.clinerules/style-guide.md",
			kind: "rule",
			source: "workspace",
			enabled: true,
			toggleable: true,
		},
	],
	plugins: [],
	skills: [
		{
			id: "unity-pipeline",
			name: "unity-pipeline",
			path: "/workspace/.cline/skills/unity-pipeline/SKILL.md",
			kind: "skill",
			source: "workspace",
			enabled: true,
			description: "Drive Unity from the CLI",
			toggleable: true,
		},
	],
	tools: [
		{
			id: "read_file",
			name: "read_file",
			path: "builtin:read_file",
			kind: "tool",
			source: "builtin",
			enabled: true,
			toggleable: true,
		},
	],
	mcp: [],
};

/** Canned transcript excerpts served by `sessions.search` (the fake agent persists no messages). */
const FAKE_TRANSCRIPT_SNIPPETS: Record<string, string> = {
	"fake-session-1": "…the failing test is in session-groups.test.ts…",
	"fake-session-2": "…add a session search section to the README…",
};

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
	/** Every `question.response` frame the agent received (for assertions in tests). */
	readonly questionResponses: Array<{
		questionId: string;
		answer: string;
		answeredBy?: string;
	}> = [];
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
	private readonly questionState = new Map<string, PendingQuestionState>();
	private readonly questionBySession = new Map<string, string>();
	/** Prompts queued while a turn runs, per session (FIFO; steer moves the chosen one to head). */
	private readonly pendingPromptsBySession = new Map<string, PendingPromptView[]>();
	/** Sessions with a scripted turn in progress (new sends queue while set). */
	private readonly runningSessions = new Set<string>();
	private connectors: ConnectorChannel[] = FAKE_CONNECTORS.map((channel) => ({
		...channel,
		fields: channel.fields.map((field) => ({ ...field })),
	}));
	private pendingPromptCounter = 1;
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
			case "question.response": {
				this.questionResponses.push({
					questionId: frame.questionId,
					answer: frame.answer,
					...(frame.answeredBy !== undefined ? { answeredBy: frame.answeredBy } : {}),
				});
				const state = this.questionState.get(frame.questionId);
				state?.settle(frame.answer);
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
			case "sessions.search": {
				const query = String(typed.query ?? "").trim();
				const needle = query.toLowerCase();
				const limit = typeof typed.limit === "number" ? typed.limit : 20;
				const workspaceRoot =
					typeof typed.workspaceRoot === "string" && typed.workspaceRoot.length > 0
						? typed.workspaceRoot
						: undefined;
				const hits = allSessions
					.filter(
						(session) => workspaceRoot === undefined || session.workspaceRoot === workspaceRoot,
					)
					.map((session, index) => {
						const title = session.title ?? session.sessionId;
						const snippet =
							FAKE_TRANSCRIPT_SNIPPETS[session.sessionId] ??
							`Earlier in "${title}" the request came up.`;
						return {
							sessionId: session.sessionId,
							documentId: `fake-doc-${session.sessionId}-${index}`,
							ordinal: index,
							role: "assistant",
							startedAt: new Date(session.createdAt ?? now).toISOString(),
							workspaceRoot: session.workspaceRoot ?? this.workspace,
							title,
							snippet,
							score: 0.5,
						};
					})
					.filter(
						(hit) =>
							needle.length === 0 ||
							hit.title.toLowerCase().includes(needle) ||
							hit.snippet.toLowerCase().includes(needle),
					)
					.slice(0, limit);
				this.sendRpcResult(method, id, { hits });
				return;
			}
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
				void this.runTurn(sessionId, () => this.runCreateScenario(sessionId, prompt));
				return;
			}
			case "sessions.send": {
				this.sendRpcResult(method, id, { accepted: true });
				const sessionId = String(typed.sessionId);
				const prompt = String(typed.prompt ?? "");
				const delivery =
					typed.delivery === "steer" ? "steer" : typed.delivery === "queue" ? "queue" : undefined;
				if (delivery !== undefined || this.runningSessions.has(sessionId)) {
					this.enqueuePendingPrompt(sessionId, prompt, delivery ?? "queue");
					return;
				}
				void this.runTurn(sessionId, () => this.runSendScenario(sessionId, prompt));
				return;
			}
			case "sessions.pendingPrompts": {
				this.sendRpcResult(method, id, {
					prompts: this.pendingList(String(typed.sessionId)),
				});
				return;
			}
			case "sessions.context":
				this.sendRpcResult(method, id, {
					usedTokens: 12_400,
					maxInputTokens: 200_000,
					aggregateUsage: { inputTokens: 1_200, outputTokens: 300, totalCost: 0.002 },
				});
				return;
			case "sessions.setCompaction":
				this.sendRpcResult(method, id, { ok: true });
				return;
			case "sessions.steerPendingPrompt": {
				const sessionId = String(typed.sessionId);
				const promptId = typeof typed.promptId === "string" ? typed.promptId : undefined;
				const queue = this.pendingList(sessionId);
				const index =
					promptId === undefined ? 0 : queue.findIndex((entry) => entry.promptId === promptId);
				const chosen = index >= 0 ? queue[index] : undefined;
				if (chosen !== undefined) {
					const steered: PendingPromptView = { ...chosen, delivery: "steer" };
					const rest = queue.filter((_, itemIndex) => itemIndex !== index);
					this.publishPending(sessionId, [steered, ...rest]);
				}
				this.sendRpcResult(method, id, { prompts: this.pendingList(sessionId) });
				return;
			}
			case "sessions.updatePendingPrompt": {
				const sessionId = String(typed.sessionId);
				const promptId = String(typed.promptId);
				const next = this.pendingList(sessionId).map((entry): PendingPromptView => {
					if (entry.promptId !== promptId) return entry;
					const updated: PendingPromptView = { ...entry };
					if (typeof typed.prompt === "string") updated.prompt = typed.prompt;
					if (typed.mode === "act" || typed.mode === "plan") updated.mode = typed.mode;
					if (typed.delivery === "queue" || typed.delivery === "steer") {
						updated.delivery = typed.delivery;
					}
					return updated;
				});
				this.publishPending(sessionId, next);
				this.sendRpcResult(method, id, { prompts: this.pendingList(sessionId) });
				return;
			}
			case "sessions.removePendingPrompt": {
				const sessionId = String(typed.sessionId);
				const promptId = String(typed.promptId);
				this.publishPending(
					sessionId,
					this.pendingList(sessionId).filter((entry) => entry.promptId !== promptId),
				);
				this.sendRpcResult(method, id, { prompts: this.pendingList(sessionId) });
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
			case "sessions.update": {
				const sessionId = String(typed.sessionId);
				const title = typeof typed.title === "string" ? typed.title : undefined;
				const session = this.createdSessions.find((s) => s.sessionId === sessionId);
				if (session !== undefined && title !== undefined) session.title = title;
				this.sendRpcResult(method, id, { ok: true });
				return;
			}
			case "sessions.fork": {
				const sessionId = String(typed.sessionId);
				const source = allSessions.find((s) => s.sessionId === sessionId);
				const forkedId = `fake-fork-${this.nextSessionNumber++}`;
				this.createdSessions.push({
					sessionId: forkedId,
					title: source?.title ?? forkedId,
					status: "idle",
					providerId: source?.providerId ?? "anthropic",
					modelId: source?.modelId ?? "claude-sonnet-4-5",
					workspaceRoot: source?.workspaceRoot ?? this.workspace,
					createdAt: now,
					updatedAt: now,
				});
				this.sendRpcResult(method, id, { sessionId: forkedId });
				return;
			}
			case "sessions.compareCheckpoint": {
				const runCount = Number(typed.runCount);
				this.sendRpcResult(method, id, {
					checkpoint: { runCount, createdAt: now, kind: "stash" },
					cwd: this.workspace,
					diffs: [
						{
							filePath: "README.md",
							leftContent: `State at checkpoint #${runCount}\n`,
							rightContent: "Current workspace state\n",
						},
					],
					truncated: false,
				});
				return;
			}
			case "sessions.restoreCheckpoint":
				this.sendRpcResult(method, id, { restored: true });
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
			case "questions.pending":
				this.sendRpcResult(method, id, {
					questions: [...this.questionState.values()].map((state) => state.request),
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
			case "plugins.list":
			case "plugins.reload":
				this.sendRpcResult(method, id, { plugins: FAKE_PLUGINS });
				return;
			case "plugins.commands":
				this.sendRpcResult(method, id, { status: "ready", commands: FAKE_PLUGIN_COMMANDS });
				return;
			case "plugins.runCommand": {
				const prompt = String(typed.prompt ?? "");
				this.sendRpcResult(method, id, { reply: `Plugin command handled: ${prompt}` });
				return;
			}
			case "settings.list":
				this.sendRpcResult(method, id, { snapshot: FAKE_SETTINGS_SNAPSHOT });
				return;
			case "settings.toggle": {
				const settingsType = String(typed.type ?? "");
				const itemId = typed.id;
				const enabled = typed.enabled;
				const list = (
					FAKE_SETTINGS_SNAPSHOT as Record<string, Array<{ id: string; enabled?: boolean }>>
				)[settingsType];
				if (Array.isArray(list) && typeof itemId === "string") {
					const item = list.find((entry) => entry.id === itemId);
					if (item && typeof enabled === "boolean") item.enabled = enabled;
				}
				this.sendRpcResult(method, id, {
					snapshot: FAKE_SETTINGS_SNAPSHOT,
					changedTypes: [settingsType],
				});
				return;
			}
			case "settings.create": {
				const type = String(typed.type ?? "rule");
				const rawName = String(typed.name ?? "untitled");
				const slug = rawName
					.trim()
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, "-");
				const root = String(typed.workspaceRoot ?? "/workspace");
				const path =
					type === "rule"
						? `${root}/.clinerules/${slug}.md`
						: `${root}/.cline/skills/${slug}/SKILL.md`;
				this.sendRpcResult(method, id, { path });
				return;
			}
			case "connectors.channels":
				this.sendRpcResult(method, id, { channels: this.connectors });
				return;
			case "connectors.configure": {
				const channel = String(typed.channel ?? "");
				const config =
					typeof typed.config === "object" && typed.config !== null
						? (typed.config as Record<string, string>)
						: {};
				this.connectors = this.connectors.map((item) => {
					if (item.channel !== channel) return item;
					return {
						...item,
						configured: true,
						status: item.running ? "running" : "stopped",
						fields: item.fields.map((field) => {
							const value = config[field.key];
							if (field.secret) {
								return value !== undefined && value.length > 0 ? { ...field, set: true } : field;
							}
							if (value === undefined) return field;
							const { set: _set, ...rest } = field;
							return value.length > 0 ? { ...rest, value } : rest;
						}),
					};
				});
				this.sendRpcResult(method, id, { channels: this.connectors });
				return;
			}
			case "connectors.delete": {
				const channel = String(typed.channel ?? "");
				this.connectors = this.connectors.map((item) => {
					if (item.channel !== channel) return item;
					const { status: _status, error: _error, ...rest } = item;
					return {
						...rest,
						configured: false,
						running: false,
						fields: item.fields.map((field) => {
							const { value: _value, set: _set, ...restField } = field;
							return restField;
						}),
					};
				});
				this.sendRpcResult(method, id, { channels: this.connectors });
				return;
			}
			case "connectors.start": {
				const channel = String(typed.channel ?? "");
				const configured = this.connectors.some(
					(item) => item.channel === channel && item.configured,
				);
				if (!configured) {
					this.sendRpcResult(method, id, {
						result: { ok: false, channel, error: "Connector is not configured." },
						channels: this.connectors,
					});
					return;
				}
				this.connectors = this.connectors.map((item) =>
					item.channel === channel ? { ...item, running: true, status: "running" as const } : item,
				);
				this.sendRpcResult(method, id, {
					result: { ok: true, channel },
					channels: this.connectors,
				});
				return;
			}
			case "connectors.stop": {
				const channel = String(typed.channel ?? "");
				this.connectors = this.connectors.map((item) =>
					item.channel === channel
						? {
								...item,
								running: false,
								...(item.configured ? { status: "stopped" as const } : {}),
							}
						: item,
				);
				this.sendRpcResult(method, id, { channels: this.connectors });
				return;
			}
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
			case "workspace.createWorktree": {
				const name =
					typeof typed.name === "string" && typed.name.trim().length > 0
						? typed.name.trim().replace(/[^A-Za-z0-9._-]+/g, "-")
						: `wt-${Date.now()}`;
				this.sendRpcResult(method, id, {
					path: `${FAKE_HOME}/.cline/worktrees/${name}`,
					baseCommit: "abc1234",
				});
				return;
			}
			case "workspace.removeWorktree": {
				this.sendRpcResult(method, id, { ok: true });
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

	private pendingList(sessionId: string): PendingPromptView[] {
		return [...(this.pendingPromptsBySession.get(sessionId) ?? [])];
	}

	/** Replaces the session's pending queue and publishes the new snapshot to subscribers. */
	private publishPending(sessionId: string, prompts: PendingPromptView[]): void {
		if (prompts.length === 0) this.pendingPromptsBySession.delete(sessionId);
		else this.pendingPromptsBySession.set(sessionId, prompts);
		this.emitEvent(sessionId, { type: "pending.prompts", prompts });
	}

	private enqueuePendingPrompt(
		sessionId: string,
		prompt: string,
		delivery: "queue" | "steer",
	): void {
		const entry: PendingPromptView = {
			promptId: `fake-pending-${this.pendingPromptCounter++}`,
			prompt,
			delivery,
			createdAt: Date.now(),
		};
		this.publishPending(sessionId, [...this.pendingList(sessionId), entry]);
	}

	/** Runs one scripted turn, then drains any queued prompts in FIFO order. */
	private async runTurn(sessionId: string, run: () => Promise<void>): Promise<void> {
		this.runningSessions.add(sessionId);
		try {
			await run();
		} finally {
			this.runningSessions.delete(sessionId);
			void this.drainPending(sessionId);
		}
	}

	private async drainPending(sessionId: string): Promise<void> {
		if (this.runningSessions.has(sessionId)) return;
		const queue = this.pendingList(sessionId);
		const next = queue[0];
		if (next === undefined) return;
		this.publishPending(sessionId, queue.slice(1));
		this.emitEvent(sessionId, {
			type: "message.upsert",
			message: {
				id: `pending-${next.promptId}`,
				role: "user",
				text: next.prompt,
				createdAt: Date.now(),
			},
		});
		await this.runTurn(sessionId, () => this.runSendScenario(sessionId, next.prompt));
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

		if (this.script === "question") {
			await this.runQuestionStep(sessionId);
			this.markSessionIdle(sessionId);
			return;
		}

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

	private async runQuestionStep(sessionId: string): Promise<void> {
		const questionId = `question_${randomUUID()}`;
		const requestedAt = Date.now();
		const request: QuestionRequestView = {
			questionId,
			sessionId,
			question: "Which file should I edit?",
			options: ["README.md", "src/index.ts"],
			requestedAt,
			expiresAt: requestedAt + APPROVAL_TIMEOUT_MS,
		};
		this.emitEvent(sessionId, {
			type: "tool.started",
			toolCallId: "call_q1",
			toolName: "ask_question",
			input: { question: request.question, options: request.options },
		});
		await this.delay(this.stepDelayMs);
		const answer = await this.requestQuestion(sessionId, request);
		this.emitEvent(sessionId, {
			type: "tool.completed",
			toolCallId: "call_q1",
			toolName: "ask_question",
			status: "completed",
			output: { answer },
		});
		await this.delay(this.stepDelayMs);
		this.emitEvent(sessionId, {
			type: "assistant.delta",
			text:
				answer.length > 0
					? `Thanks — continuing with "${answer}".`
					: "No answer yet; I'll make a reasonable choice.",
		});
		await this.delay(this.stepDelayMs);
		this.emitEvent(sessionId, { type: "turn.done", finishReason: "completed", iterations: 2 });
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

	private requestQuestion(sessionId: string, request: QuestionRequestView): Promise<string> {
		return new Promise<string>((resolve) => {
			let settled = false;
			let timer: NodeJS.Timeout;
			const settle = (answer: string): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				this.timers.delete(timer);
				this.questionState.delete(request.questionId);
				if (this.questionBySession.get(sessionId) === request.questionId) {
					this.questionBySession.delete(sessionId);
				}
				resolve(answer);
			};

			timer = setTimeout(() => {
				this.timers.delete(timer);
				settle("");
			}, APPROVAL_TIMEOUT_MS);
			this.timers.add(timer);
			this.questionState.set(request.questionId, {
				sessionId,
				questionId: request.questionId,
				request,
				settle,
			});
			this.questionBySession.set(sessionId, request.questionId);
			this.send({ t: "question.request", ...request });
		});
	}

	private handleAbort(sessionId: string): void {
		const questionId = this.questionBySession.get(sessionId);
		if (questionId) {
			this.questionState.get(questionId)?.settle("");
		}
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
		scriptValue === "approve" || scriptValue === "reject" || scriptValue === "question"
			? scriptValue
			: "slow";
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
