/**
 * Shared, compile-time-checked sample payloads for the protocol tests.
 * Every fixture is validated against the protocol types, so a schema change that
 * breaks the wire contract fails `npm run typecheck` before any test runs.
 */
import type { AgentToServerFrame, ServerToAgentFrame } from "../agent-frame.js";
import type { BrowserToServerFrame, ServerToBrowserFrame } from "../browser-frame.js";
import type { ChatEvent, ChatMessage, ToolEventView, Usage } from "../chat.js";
import type {
	ApprovalRequestView,
	HubStatus,
	MachineView,
	ProviderCatalogItem,
	ProviderModelView,
	SendParams,
	SessionSummary,
	StartSessionParams,
} from "../domain.js";
import type { AgentRpcMethod, AgentRpcParams, AgentRpcResult } from "../rpc.js";

// ---------------------------------------------------------------- chat

export const usageFullFixture: Usage = {
	inputTokens: 1200,
	outputTokens: 300,
	cacheReadTokens: 100,
	cacheWriteTokens: 0,
	totalCost: 0.002,
};

export const usagePartialFixture: Usage = { inputTokens: 10 };

type ChatEventByType = { [T in ChatEvent["type"]]: Extract<ChatEvent, { type: T }> };

export const toolEventFixture: ToolEventView = {
	id: "te_1",
	toolCallId: "call_1",
	name: "read_file",
	state: "output-available",
	input: { path: "README.md" },
	output: { content: "# Cline Remote" },
};

export const chatMessageFixture: ChatMessage = {
	id: "msg_1",
	role: "assistant",
	text: "I updated the README.",
	reasoning: "First inspect the file, then edit it.",
	toolEvents: [toolEventFixture],
	createdAt: 1_700_000_000_500,
};

export const chatEventFixtures: ChatEventByType = {
	"assistant.delta": { type: "assistant.delta", text: "Hello from Cline" },
	"reasoning.delta": {
		type: "reasoning.delta",
		text: "Inspecting the repository",
		redacted: false,
	},
	"tool.started": {
		type: "tool.started",
		toolCallId: "call_1",
		toolName: "read_file",
		input: { path: "README.md" },
	},
	"tool.updated": {
		type: "tool.updated",
		toolCallId: "call_1",
		toolName: "read_file",
		output: { bytesRead: 512 },
	},
	"tool.completed": {
		type: "tool.completed",
		toolCallId: "call_1",
		toolName: "read_file",
		status: "completed",
		output: { content: "# Cline Remote" },
	},
	media: { type: "media", media: { kind: "image", mimeType: "image/png", data: "AAAA" } },
	notice: { type: "notice", text: "Session resumed after reconnect" },
	"turn.done": {
		type: "turn.done",
		finishReason: "completed",
		iterations: 2,
		usage: usageFullFixture,
	},
	"turn.error": { type: "turn.error", message: "Provider rate limited", recoverable: true },
	"session.status": { type: "session.status", status: "running" },
	"session.ended": { type: "session.ended", reason: "deleted" },
	"message.upsert": { type: "message.upsert", message: chatMessageFixture },
};

// -------------------------------------------------------------- domain

export const machineViewFixture: MachineView = {
	id: "m_1",
	name: "dev-box",
	online: true,
	hostname: "dev-box",
	platform: "linux",
	agentVersion: "0.1.0",
	clineVersion: "4.1.30",
	workspaces: ["/srv/repo"],
	hubHealthy: true,
	lastSeenAt: 1_700_000_000_000,
	connectedAt: 1_700_000_000_000,
};

export const sessionSummaryFixture: SessionSummary = {
	sessionId: "s_1",
	title: "Fix the failing test",
	status: "running",
	providerId: "anthropic",
	modelId: "claude-sonnet-4-5",
	source: "web",
	reasonLevel: "high",
	workspaceRoot: "/srv/repo",
	createdAt: 1_700_000_000_000,
	updatedAt: 1_700_000_001_000,
	usage: usagePartialFixture,
	activeRunId: "run_1",
};

export const providerModelFixture: ProviderModelView = {
	id: "claude-sonnet-4-5",
	name: "Claude Sonnet 4.5",
	supportsReasoning: true,
};

export const providerCatalogItemFixture: ProviderCatalogItem = {
	id: "anthropic",
	name: "Anthropic",
	models: [providerModelFixture],
	configured: true,
	currentModelId: "claude-sonnet-4-5",
	currentReasoning: { enabled: true, effort: "xhigh" },
};

export const startSessionParamsFixture: StartSessionParams = {
	prompt: "Fix the failing test",
	mode: "act",
	providerId: "anthropic",
	modelId: "claude-sonnet-4-5",
	workspaceRoot: "/srv/repo",
	autoApproveTools: false,
	reasonLevel: "high",
	systemPrompt: "You are a helpful coding agent.",
	maxIterations: 10,
};

export const sendParamsFixture: SendParams = {
	sessionId: "s_1",
	prompt: "Now run the tests",
	mode: "act",
	userImages: ["data:image/png;base64,AAAA"],
	providerId: "anthropic",
	modelId: "claude-sonnet-4-5",
	reasonLevel: "xhigh",
};

export const approvalRequestViewFixture: ApprovalRequestView = {
	approvalId: "approval_1",
	sessionId: "s_1",
	toolName: "read_file",
	input: { path: "README.md" },
	iteration: 1,
	agentId: "agent_1",
	conversationId: "conv_1",
	policy: { autoApprove: false },
};

export const hubStatusFixture: HubStatus = {
	healthy: true,
	hubUrl: "ws://127.0.0.1:7777/hub",
	coreVersion: "0.2.3",
	clineVersion: "4.1.30",
	workspaceRoot: "/srv/repo",
};

// ----------------------------------------------------------------- rpc

export type RpcFixtureMap = {
	[M in AgentRpcMethod]: { params: AgentRpcParams<M>; result: AgentRpcResult<M> };
};

export const rpcFixtures: RpcFixtureMap = {
	"hub.status": { params: {}, result: hubStatusFixture },
	"sessions.list": { params: { limit: 20 }, result: { sessions: [sessionSummaryFixture] } },
	"sessions.get": { params: { sessionId: "s_1" }, result: { session: sessionSummaryFixture } },
	"sessions.messages": { params: { sessionId: "s_1" }, result: { messages: [chatMessageFixture] } },
	"sessions.create": { params: startSessionParamsFixture, result: { sessionId: "s_1" } },
	"sessions.send": { params: sendParamsFixture, result: { accepted: true } },
	"sessions.takeOver": { params: { sessionId: "s_1" }, result: { ok: true } },
	"sessions.abort": { params: { sessionId: "s_1" }, result: { ok: true } },
	"sessions.stop": { params: { sessionId: "s_1" }, result: { ok: true } },
	"sessions.delete": { params: { sessionId: "s_1" }, result: { deleted: true } },
	"sessions.updateMetadata": {
		params: { sessionId: "s_1", metadata: { title: "Renamed" } },
		result: { ok: true },
	},
	"providers.catalog": {
		params: {},
		result: {
			providers: [providerCatalogItemFixture],
			lastUsed: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
			defaults: { providerId: "anthropic", modelId: "claude-sonnet-4-5", reasonLevel: "xhigh" },
		},
	},
	"providers.models": {
		params: { providerId: "anthropic" },
		result: { models: [providerModelFixture] },
	},
	"approvals.pending": { params: {}, result: { approvals: [approvalRequestViewFixture] } },
	"workspace.files": {
		params: { workspaceRoot: "/srv/repo", query: "src", limit: 50 },
		result: { files: ["src/app.ts", "src/index.ts"] },
	},
	"workspace.commands": {
		params: { workspaceRoot: "/srv/repo" },
		result: {
			commands: [
				{ name: "release-notes", kind: "workflow", description: "Draft release notes" },
				{ name: "unity-pipeline", kind: "skill" },
			],
		},
	},
	"workspace.dirs": {
		params: { path: "/srv" },
		result: {
			path: "/srv",
			parent: "/",
			entries: [{ name: "repo", path: "/srv/repo" }],
			shortcuts: [{ label: "Home", path: "/home/dev" }],
		},
	},
};

// --------------------------------------------------------- agent frames

export const agentFrameFixtures = {
	hello: {
		t: "hello",
		protocolVersion: "1",
		agentVersion: "0.1.0",
		name: "dev-box",
		hostname: "dev-box",
		platform: "linux",
		arch: "x64",
		clineVersion: "4.1.30",
		workspaces: ["/srv/repo"],
		hub: { url: "ws://127.0.0.1:7777/hub", coreVersion: "0.2.3", healthy: true },
	} satisfies AgentToServerFrame,
	heartbeat: { t: "heartbeat", ts: 1_700_000_000_000 } satisfies AgentToServerFrame,
	rpcReplyOk: {
		t: "rpc.reply",
		id: "r_1",
		ok: true,
		result: { sessions: [] },
	} satisfies AgentToServerFrame,
	rpcReplyError: {
		t: "rpc.reply",
		id: "r_2",
		ok: false,
		error: { code: "rpc_failed", message: "Hub call failed" },
	} satisfies AgentToServerFrame,
	sessionEvent: {
		t: "session.event",
		sessionId: "s_1",
		seq: 3,
		event: { type: "assistant.delta", text: "Working on it" },
	} satisfies AgentToServerFrame,
	approvalRequested: {
		t: "approval.requested",
		approvalId: "approval_1",
		sessionId: "s_1",
		request: {
			toolName: "read_file",
			input: { path: "README.md" },
			iteration: 1,
			agentId: "agent_1",
			conversationId: "conv_1",
			policy: { autoApprove: false },
		},
	} satisfies AgentToServerFrame,
	approvalResolved: {
		t: "approval.resolved",
		approvalId: "approval_2",
		approved: false,
		reason: "Approval request timed out.",
	} satisfies AgentToServerFrame,
	status: { t: "status", hubHealthy: true, clineVersion: "4.1.30" } satisfies AgentToServerFrame,
	pong: { t: "pong", ts: 1_700_000_000_100 } satisfies AgentToServerFrame,
};

export const serverFrameFixtures = {
	welcome: {
		t: "welcome",
		protocolVersion: "1",
		machineId: "m_1",
		serverTime: 1_700_000_000_000,
	} satisfies ServerToAgentFrame,
	rpc: {
		t: "rpc",
		id: "r_10",
		method: "sessions.list",
		params: { limit: 20 },
	} satisfies ServerToAgentFrame,
	approvalResponse: {
		t: "approval.response",
		approvalId: "approval_1",
		approved: true,
		reason: "Looks good",
	} satisfies ServerToAgentFrame,
	ping: { t: "ping", ts: 1_700_000_000_200 } satisfies ServerToAgentFrame,
	pong: { t: "pong", ts: 1_700_000_000_000 } satisfies ServerToAgentFrame,
	bye: { t: "bye", reason: "Server shutting down" } satisfies ServerToAgentFrame,
};

// ------------------------------------------------------- browser frames

export const browserFrameFixtures = {
	subscribe: {
		t: "subscribe",
		machineId: "m_1",
		sessionId: "s_1",
		since: { s_1: 2 },
	} satisfies BrowserToServerFrame,
	subscribeMachine: { t: "subscribe", machineId: "m_1" } satisfies BrowserToServerFrame,
	unsubscribe: {
		t: "unsubscribe",
		machineId: "m_1",
		sessionId: "s_1",
	} satisfies BrowserToServerFrame,
	command: {
		t: "command",
		id: "c_1",
		machineId: "m_1",
		method: "sessions.create",
		params: startSessionParamsFixture,
	} satisfies BrowserToServerFrame,
	approvalRespond: {
		t: "approval.respond",
		machineId: "m_1",
		approvalId: "approval_1",
		approved: true,
		reason: "ok",
	} satisfies BrowserToServerFrame,
	ping: { t: "ping", ts: 1_700_000_000_300 } satisfies BrowserToServerFrame,
};

export const serverToBrowserFrameFixtures = {
	welcome: {
		t: "welcome",
		protocolVersion: "1",
		user: { name: "admin" },
	} satisfies ServerToBrowserFrame,
	welcomeWithEpoch: {
		t: "welcome",
		protocolVersion: "1",
		user: { name: "admin" },
		epoch: "epoch_1",
	} satisfies ServerToBrowserFrame,
	machines: { t: "machines", machines: [machineViewFixture] } satisfies ServerToBrowserFrame,
	replyOk: {
		t: "reply",
		id: "c_1",
		ok: true,
		result: { sessionId: "s_1" },
	} satisfies ServerToBrowserFrame,
	replyError: {
		t: "reply",
		id: "c_2",
		ok: false,
		error: { code: "machine_offline", message: "Machine is offline" },
	} satisfies ServerToBrowserFrame,
	sessionEvent: {
		t: "session.event",
		machineId: "m_1",
		sessionId: "s_1",
		seq: 4,
		event: {
			type: "turn.done",
			finishReason: "completed",
			iterations: 2,
			usage: usageFullFixture,
		},
	} satisfies ServerToBrowserFrame,
	approvalRequested: {
		t: "approval.requested",
		machineId: "m_1",
		approvalId: "approval_1",
		sessionId: "s_1",
		request: approvalRequestViewFixture,
		requestedAt: 1_700_000_000_000,
		expiresAt: 1_700_000_600_000,
	} satisfies ServerToBrowserFrame,
	approvalResolved: {
		t: "approval.resolved",
		machineId: "m_1",
		approvalId: "approval_1",
		approved: true,
		reason: "Approved",
		resolvedBy: "browser_1",
	} satisfies ServerToBrowserFrame,
	notify: { t: "notify", level: "warn", text: "Agent reconnecting" } satisfies ServerToBrowserFrame,
	error: {
		t: "error",
		code: "invalid_frame",
		message: "Malformed frame",
	} satisfies ServerToBrowserFrame,
	pong: { t: "pong", ts: 1_700_000_000_400 } satisfies ServerToBrowserFrame,
};
