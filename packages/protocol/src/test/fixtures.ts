/**
 * Shared, compile-time-checked sample payloads for the protocol tests.
 * Every fixture is validated against the protocol types, so a schema change that
 * breaks the wire contract fails `npm run typecheck` before any test runs.
 */
import type { AgentToServerFrame, ServerToAgentFrame } from "../agent-frame.js";
import type { BrowserToServerFrame, ServerToBrowserFrame } from "../browser-frame.js";
import type { ChatEvent, ChatMessage, PendingPromptView, ToolEventView, Usage } from "../chat.js";
import type {
	AccountInfo,
	ApprovalRequestView,
	CheckpointView,
	ConnectorChannel,
	ConnectorStartResult,
	CoreSettingsSnapshot,
	HubStatus,
	LocalModelsStatusView,
	LocalPullProgress,
	MachineView,
	McpServerView,
	PluginCommandView,
	PluginStatusView,
	ProviderCatalogItem,
	ProviderModelView,
	ProviderSettingsView,
	QuestionRequestView,
	RecommendedModels,
	ScheduleExecutionView,
	ScheduleView,
	SendParams,
	SessionPluginIssue,
	SessionSearchHit,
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
	images: ["data:image/png;base64,AAAA"],
	createdAt: 1_700_000_000_500,
	checkpointRunCount: 2,
};

export const pendingPromptViewFixture: PendingPromptView = {
	promptId: "pp_1",
	prompt: "Also run the tests",
	mode: "act",
	delivery: "queue",
	createdAt: 1_700_000_000_000,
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
		agentId: "researcher",
		teamRole: "teammate",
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
		context: { usedTokens: 12_400, maxInputTokens: 200_000 },
	},
	"turn.error": { type: "turn.error", message: "Provider rate limited", recoverable: true },
	"session.status": { type: "session.status", status: "running" },
	"session.ended": { type: "session.ended", reason: "deleted" },
	"pending.prompts": { type: "pending.prompts", prompts: [pendingPromptViewFixture] },
	"message.upsert": { type: "message.upsert", message: chatMessageFixture },
	"team.progress": {
		type: "team.progress",
		teamName: "cline-remote",
		lifecycle: {
			teamName: "cline-remote",
			sessionId: "s_1",
			eventType: "task_completed",
			ts: "2023-11-14T22:13:20.000Z",
		},
		summary: {
			teamName: "cline-remote",
			updatedAt: "2023-11-14T22:13:20.000Z",
			members: { total: 3, leadCount: 1, teammateCount: 2 },
			tasks: { total: 5, blockedTaskIds: [], readyTaskIds: ["t_1"], completionPct: 60 },
		},
	},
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

export const checkpointViewFixture: CheckpointView = {
	runCount: 2,
	createdAt: 1_700_000_000_000,
	kind: "stash",
};

export const sessionSummaryFixture: SessionSummary = {
	sessionId: "s_1",
	title: "Fix the failing test",
	status: "running",
	providerId: "anthropic",
	modelId: "claude-sonnet-4-5",
	source: "web",
	reasonLevel: "high",
	compaction: { enabled: true, strategy: "agentic" },
	workspaceRoot: "/srv/repo",
	createdAt: 1_700_000_000_000,
	updatedAt: 1_700_000_001_000,
	usage: usagePartialFixture,
	activeRunId: "run_1",
	checkpoints: {
		latest: checkpointViewFixture,
		history: [{ runCount: 1, createdAt: 1_699_999_000_000, kind: "stash" }, checkpointViewFixture],
	},
};

export const sessionSearchHitFixture: SessionSearchHit = {
	sessionId: "s_1",
	title: "Fix the failing test",
	workspaceRoot: "/srv/repo",
	snippet: "…the failing test is in session-groups.test.ts…",
	role: "assistant",
	ordinal: 4,
	startedAt: "2023-11-14T22:13:20.000Z",
	score: 0.87,
};

export const providerModelFixture: ProviderModelView = {
	id: "claude-sonnet-4-5",
	name: "Claude Sonnet 4.5",
	supportsReasoning: true,
	contextWindow: 200_000,
	maxInputTokens: 180_000,
};

export const providerCatalogItemFixture: ProviderCatalogItem = {
	id: "anthropic",
	name: "Anthropic",
	models: [providerModelFixture],
	configured: true,
	currentModelId: "claude-sonnet-4-5",
	currentReasoning: { enabled: true, effort: "xhigh" },
};

export const providerSettingsViewFixture: ProviderSettingsView = {
	providerId: "anthropic",
	enabled: true,
	configured: true,
	fields: [{ key: "apiKey", label: "API key", secret: true, required: true }],
};

export const recommendedModelsFixture: RecommendedModels = {
	cline: [{ id: "anthropic/claude-sonnet-4.5", providerId: "cline", name: "Claude Sonnet 4.5" }],
	free: [{ id: "openrouter/free-model", name: "Free model" }],
	clinePass: [{ id: "anthropic/claude-opus-4.5", name: "Claude Opus 4.5" }],
};

export const accountInfoFixture: AccountInfo = {
	authenticated: true,
	email: "dev@example.com",
	organizationName: "Acme",
	organizationId: "org_1",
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
	compaction: { enabled: true, strategy: "basic" },
	userImages: ["data:image/png;base64,AAAA"],
};

export const sendParamsFixture: SendParams = {
	sessionId: "s_1",
	prompt: "Now run the tests",
	mode: "act",
	autoApproveTools: true,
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

export const questionRequestViewFixture: QuestionRequestView = {
	questionId: "question_1",
	sessionId: "s_1",
	question: "Which file should I edit?",
	options: ["README.md", "src/index.ts"],
	requestedAt: 1_700_000_000_000,
	expiresAt: 1_700_000_600_000,
};

export const hubStatusFixture: HubStatus = {
	healthy: true,
	hubUrl: "ws://127.0.0.1:7777/hub",
	coreVersion: "0.2.3",
	clineVersion: "4.1.30",
	workspaceRoot: "/srv/repo",
};

export const settingsSnapshotFixture: CoreSettingsSnapshot = {
	workflows: [
		{
			id: "wf-1",
			name: "release-notes",
			path: "/srv/repo/.cline/workflows/release-notes.md",
			kind: "workflow",
			source: "workspace",
			enabled: true,
			description: "Draft release notes",
			toggleable: true,
		},
	],
	rules: [
		{
			id: "rule-1",
			name: "style-guide",
			path: "/srv/repo/.clinerules/style-guide.md",
			kind: "rule",
			source: "workspace",
			enabled: true,
			toggleable: true,
		},
	],
	plugins: [
		{
			id: "plugin-1",
			name: "example-plugin",
			path: "/srv/plugins/example",
			kind: "plugin",
			source: "workspace-plugin",
			enabled: true,
			toggleable: true,
			pluginName: "example-plugin",
			contributions: {
				inspectionStatus: "available",
				capabilities: ["tools"],
				tools: ["lint"],
				skills: ["review"],
				rules: [],
				hooks: ["pre_tool_use"],
				commands: ["check"],
				mcpServers: [],
				providers: [],
			},
		},
	],
	skills: [
		{
			id: "skill-1",
			name: "unity-pipeline",
			path: "/srv/repo/.cline/skills/unity-pipeline/SKILL.md",
			kind: "skill",
			source: "workspace",
			enabled: true,
			description: "Drive Unity from the CLI",
			toggleable: true,
		},
	],
	tools: [
		{
			id: "tool-1",
			name: "read_file",
			path: "builtin:read_file",
			kind: "tool",
			source: "builtin",
			enabled: true,
			toggleable: true,
		},
	],
	mcp: [
		{
			id: "mcp-1",
			name: "filesystem",
			path: "/srv/mcp/filesystem.json",
			kind: "mcp",
			source: "workspace",
			enabled: false,
			toggleable: true,
			loadError: "Server failed to start",
		},
	],
};

export const mcpServerViewFixture: McpServerView = {
	name: "filesystem",
	disabled: false,
	transport: {
		type: "stdio",
		command: "npx",
		args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
		envKeys: ["API_KEY"],
	},
	autoApprove: ["read_file"],
	status: "ok",
	oauth: { supported: false, configured: false, authorizationRequired: false },
};

export const mcpRemoteServerViewFixture: McpServerView = {
	name: "github",
	disabled: false,
	transport: {
		type: "streamableHttp",
		url: "https://api.githubcopilot.com/mcp/",
		headerKeys: ["Authorization"],
	},
	status: "error",
	error: "OAuth authorization required",
	oauth: { supported: true, configured: false, authorizationRequired: true },
};

export const pluginStatusViewFixture: PluginStatusView = {
	name: "example-plugin",
	status: "ready",
	path: "/srv/plugins/example/index.js",
};

export const pluginErrorStatusViewFixture: PluginStatusView = {
	name: "broken-plugin",
	status: "error",
	error: "Plugin failed during setup: missing manifest",
	path: "/srv/plugins/broken/index.js",
};

export const pluginCommandViewFixture: PluginCommandView = {
	name: "check",
	description: "Run the workspace checks",
};

export const sessionPluginIssueFixture: SessionPluginIssue = {
	plugin: "broken-plugin",
	reason: "Plugin failed during setup: missing manifest",
};

export const teleConnectorChannelFixture: ConnectorChannel = {
	channel: "telegram",
	configured: true,
	running: true,
	status: "running",
	fields: [{ key: "botToken", required: true, secret: true, set: true }],
};

export const slackConnectorChannelFixture: ConnectorChannel = {
	channel: "slack",
	configured: true,
	running: false,
	status: "stopped",
	fields: [
		{ key: "botToken", required: true, secret: true, set: true },
		{ key: "baseUrl", required: false, secret: false, value: "https://example.com" },
		{ key: "signingSecret", required: false, secret: true, set: true },
		{ key: "appToken", required: false, secret: true },
	],
};

export const connectorStartResultFixture: ConnectorStartResult = {
	ok: true,
	channel: "telegram",
};

export const scheduleViewFixture: ScheduleView = {
	scheduleId: "sched_1",
	name: "Nightly triage",
	cronPattern: "0 9 * * MON-FRI",
	timezone: "UTC",
	prompt: "Review open pull requests and summarise blockers.",
	workspaceRoot: "/srv/repo",
	modelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
	enabled: true,
	mode: "act",
	timeoutSeconds: 600,
	maxParallel: 1,
	tags: ["triage"],
	nextRunAt: 1_700_000_600_000,
	lastRunAt: 1_700_000_000_000,
	createdAt: 1_699_000_000_000,
	updatedAt: 1_699_000_500_000,
};

export const scheduleExecutionViewFixture: ScheduleExecutionView = {
	executionId: "exec_1",
	scheduleId: "sched_1",
	status: "success",
	startedAt: 1_700_000_000_000,
	finishedAt: 1_700_000_012_000,
	durationMs: 12_000,
	inputTokens: 1200,
	outputTokens: 300,
	cost: 0.002,
};

export const localModelsStatusViewFixture: LocalModelsStatusView = {
	runtimes: [
		{
			runtime: "ollama",
			installed: true,
			running: true,
			serverUrl: "http://localhost:11434",
			models: [
				{
					id: "llama3.2:3b",
					sizeBytes: 2_019_393_280,
					loaded: true,
					contextLength: 131_072,
				},
				{ id: "qwen2.5-coder:7b", sizeBytes: 4_683_075_840, loaded: false },
			],
		},
		{
			runtime: "lmstudio",
			installed: false,
			running: false,
			models: [],
		},
	],
	hardware: {
		cpu: "Apple M3 Pro (12 cores)",
		memoryBytes: 36_000_000_000,
		gpu: "Unified memory",
	},
};

export const localPullProgressFixture: LocalPullProgress = {
	runtime: "ollama",
	model: "llama3.2:3b",
	status: "downloading",
	completedBytes: 500_000_000,
	totalBytes: 2_000_000_000,
	percent: 25,
};

// ----------------------------------------------------------------- rpc

export type RpcFixtureMap = {
	[M in AgentRpcMethod]: { params: AgentRpcParams<M>; result: AgentRpcResult<M> };
};

export const rpcFixtures: RpcFixtureMap = {
	"hub.status": { params: {}, result: hubStatusFixture },
	"sessions.list": { params: { limit: 20 }, result: { sessions: [sessionSummaryFixture] } },
	"sessions.get": { params: { sessionId: "s_1" }, result: { session: sessionSummaryFixture } },
	"sessions.search": {
		params: { query: "failing test", limit: 20, workspaceRoot: "/srv/repo" },
		result: { hits: [sessionSearchHitFixture] },
	},
	"sessions.messages": { params: { sessionId: "s_1" }, result: { messages: [chatMessageFixture] } },
	"sessions.context": {
		params: { sessionId: "s_1" },
		result: {
			usedTokens: 12_400,
			maxInputTokens: 200_000,
			aggregateUsage: usageFullFixture,
			compaction: { updatedAt: "2023-11-14T22:13:20.000Z", sourceMessageCount: 42 },
		},
	},
	"sessions.setCompaction": {
		params: { sessionId: "s_1", enabled: true, strategy: "basic" },
		result: { ok: true },
	},
	"sessions.create": {
		params: startSessionParamsFixture,
		result: { sessionId: "s_1", pluginIssues: [sessionPluginIssueFixture] },
	},
	"sessions.send": { params: sendParamsFixture, result: { accepted: true } },
	"sessions.pendingPrompts": {
		params: { sessionId: "s_1" },
		result: { prompts: [pendingPromptViewFixture] },
	},
	"sessions.steerPendingPrompt": {
		params: { sessionId: "s_1", promptId: "pp_1" },
		result: { prompts: [] },
	},
	"sessions.updatePendingPrompt": {
		params: {
			sessionId: "s_1",
			promptId: "pp_1",
			prompt: "Also run the tests twice",
			mode: "act",
			delivery: "queue",
		},
		result: { prompts: [pendingPromptViewFixture] },
	},
	"sessions.removePendingPrompt": {
		params: { sessionId: "s_1", promptId: "pp_1" },
		result: { prompts: [] },
	},
	"sessions.takeOver": { params: { sessionId: "s_1" }, result: { ok: true } },
	"sessions.abort": { params: { sessionId: "s_1" }, result: { ok: true } },
	"sessions.stop": { params: { sessionId: "s_1" }, result: { ok: true } },
	"sessions.delete": { params: { sessionId: "s_1" }, result: { deleted: true } },
	"sessions.updateMetadata": {
		params: { sessionId: "s_1", metadata: { title: "Renamed" } },
		result: { ok: true },
	},
	"sessions.fork": {
		params: { sessionId: "s_1", upToMessageId: "m_2" },
		result: { sessionId: "s_fork" },
	},
	"sessions.update": {
		params: {
			sessionId: "s_1",
			title: "Renamed",
			prompt: "Fix the failing test",
			metadata: { tag: "triage" },
		},
		result: { ok: true },
	},
	"sessions.compareCheckpoint": {
		params: { sessionId: "s_1", runCount: 2 },
		result: {
			checkpoint: checkpointViewFixture,
			cwd: "/srv/repo",
			diffs: [{ filePath: "README.md", leftContent: "old\n", rightContent: "new\n" }],
			truncated: false,
		},
	},
	"sessions.restoreCheckpoint": {
		params: {
			sessionId: "s_1",
			runCount: 2,
			restore: { messages: true, workspace: false },
		},
		result: { sessionId: "s_fork", restored: true, messages: [chatMessageFixture] },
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
	"providers.detail": {
		params: { providerId: "anthropic" },
		result: { provider: providerSettingsViewFixture },
	},
	"providers.saveSettings": {
		params: { providerId: "anthropic", settings: { apiKey: "sk-ant-example" } },
		result: { saved: true, enabled: true },
	},
	"providers.add": {
		params: { providerId: "openrouter" },
		result: { providerId: "openrouter", modelsCount: 0 },
	},
	"providers.updateModels": {
		params: { providerId: "anthropic", models: ["claude-sonnet-4-5", "claude-opus-4-1"] },
		result: { providerId: "anthropic", modelsCount: 2 },
	},
	"providers.recommended": {
		params: {},
		result: { recommended: recommendedModelsFixture },
	},
	"account.current": {
		params: {},
		result: { account: accountInfoFixture },
	},
	"local.status": {
		params: {},
		result: { status: localModelsStatusViewFixture },
	},
	"local.pull": {
		params: { runtime: "ollama", model: "llama3.2:3b" },
		result: { progress: localPullProgressFixture },
	},
	"local.pullProgress": {
		params: { runtime: "ollama", model: "llama3.2:3b" },
		result: { progress: localPullProgressFixture },
	},
	"local.cancelPull": {
		params: { runtime: "ollama", model: "llama3.2:3b" },
		result: { ok: true },
	},
	"local.load": {
		params: { runtime: "ollama", model: "llama3.2:3b", contextLength: 32_768 },
		result: { ok: true },
	},
	"local.unload": {
		params: { runtime: "ollama", model: "llama3.2:3b" },
		result: { ok: true },
	},
	"local.delete": {
		params: { runtime: "ollama", model: "llama3.2:3b" },
		result: { ok: true },
	},
	"local.setServer": {
		params: { runtime: "ollama", serverUrl: "http://localhost:11434" },
		result: { ok: true },
	},
	"approvals.pending": { params: {}, result: { approvals: [approvalRequestViewFixture] } },
	"questions.pending": { params: {}, result: { questions: [questionRequestViewFixture] } },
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
	"settings.list": {
		params: { workspaceRoot: "/srv/repo" },
		result: { snapshot: settingsSnapshotFixture },
	},
	"settings.toggle": {
		params: {
			workspaceRoot: "/srv/repo",
			type: "rules",
			id: "rule-1",
			path: "/srv/repo/.clinerules/style-guide.md",
			name: "style-guide",
			enabled: false,
		},
		result: {
			snapshot: settingsSnapshotFixture,
			changedTypes: ["rules"],
		},
	},
	"settings.create": {
		params: {
			workspaceRoot: "/srv/repo",
			type: "rule",
			name: "Style guide",
			content: "# Style guide\n",
		},
		result: { path: "/srv/repo/.clinerules/style-guide.md" },
	},
	"plugins.list": {
		params: {},
		result: { plugins: [pluginStatusViewFixture, pluginErrorStatusViewFixture] },
	},
	"plugins.reload": {
		params: { name: "example-plugin" },
		result: { plugins: [pluginStatusViewFixture] },
	},
	"plugins.commands": {
		params: { workspaceRoot: "/srv/repo", sessionId: "s_1" },
		result: { status: "ready", commands: [pluginCommandViewFixture] },
	},
	"plugins.runCommand": {
		params: { workspaceRoot: "/srv/repo", prompt: "/check" },
		result: { reply: "All checks passed.", submitPrompt: "Continue with the report" },
	},
	"mcp.list": {
		params: {},
		result: {
			servers: [mcpServerViewFixture, mcpRemoteServerViewFixture],
			settingsPath: "/home/dev/.cline/data/settings/cline_mcp_settings.json",
		},
	},
	"mcp.upsert": {
		params: {
			server: {
				name: "filesystem",
				transport: {
					type: "stdio",
					command: "npx",
					args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
					env: { API_KEY: "secret" },
				},
				autoApprove: ["read_file"],
			},
		},
		result: { servers: [mcpServerViewFixture] },
	},
	"mcp.setDisabled": {
		params: { name: "filesystem", disabled: true },
		result: { servers: [mcpServerViewFixture] },
	},
	"mcp.delete": {
		params: { name: "filesystem" },
		result: { servers: [] },
	},
	"mcp.inspect": {
		params: { name: "filesystem" },
		result: {
			inspection: {
				name: "filesystem",
				connected: true,
				tools: [{ name: "read_file", description: "Read a file" }],
			},
		},
	},
	"mcp.install": {
		params: {
			args: ["filesystem", "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "."],
		},
		result: {
			name: "filesystem",
			transport: {
				type: "stdio",
				command: "npx",
				args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
			},
			warnings: [],
		},
	},
	"mcp.oauthStart": {
		params: { name: "github" },
		result: { loginId: "mcp_oauth_1", url: "https://example.com/oauth" },
	},
	"mcp.oauthNext": {
		params: { loginId: "mcp_oauth_1" },
		result: {
			snapshot: {
				urls: ["https://example.com/oauth"],
				result: { name: "github", authorized: true },
			},
			done: true,
		},
	},
	"mcp.oauthCancel": {
		params: { loginId: "mcp_oauth_1" },
		result: { cancelled: true },
	},
	"connectors.channels": {
		params: {},
		result: { channels: [teleConnectorChannelFixture, slackConnectorChannelFixture] },
	},
	"connectors.configure": {
		params: { channel: "telegram", config: { botToken: "123:secret" } },
		result: { channels: [teleConnectorChannelFixture] },
	},
	"connectors.delete": {
		params: { channel: "telegram" },
		result: { channels: [slackConnectorChannelFixture] },
	},
	"connectors.start": {
		params: { channel: "telegram" },
		result: {
			result: connectorStartResultFixture,
			channels: [teleConnectorChannelFixture],
		},
	},
	"connectors.stop": {
		params: { channel: "telegram" },
		result: { channels: [teleConnectorChannelFixture] },
	},
	"schedules.list": {
		params: { limit: 20 },
		result: { schedules: [scheduleViewFixture] },
	},
	"schedules.get": { params: { scheduleId: "sched_1" }, result: { schedule: scheduleViewFixture } },
	"schedules.create": {
		params: {
			input: {
				name: "Nightly triage",
				cronPattern: "0 9 * * MON-FRI",
				prompt: "Review open pull requests and summarise blockers.",
				workspaceRoot: "/srv/repo",
				modelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
				mode: "act",
				timeoutSeconds: 600,
				maxParallel: 1,
				tags: ["triage"],
			},
		},
		result: { schedule: scheduleViewFixture },
	},
	"schedules.update": {
		params: {
			scheduleId: "sched_1",
			input: { name: "Nightly triage", cronPattern: "*/5 * * * *", enabled: true },
		},
		result: { schedule: scheduleViewFixture },
	},
	"schedules.delete": { params: { scheduleId: "sched_1" }, result: { deleted: true } },
	"schedules.setEnabled": {
		params: { scheduleId: "sched_1", enabled: false },
		result: { schedule: scheduleViewFixture },
	},
	"schedules.trigger": {
		params: { scheduleId: "sched_1" },
		result: { execution: scheduleExecutionViewFixture },
	},
	"schedules.executions": {
		params: { scheduleId: "sched_1", limit: 20 },
		result: { executions: [scheduleExecutionViewFixture] },
	},
	"schedules.stats": {
		params: { scheduleId: "sched_1" },
		result: { stats: { totalRuns: 3, successRate: 0.66, avgDurationSeconds: 12.5 } },
	},
	"schedules.upcoming": {
		params: { limit: 10 },
		result: { runs: [{ scheduleId: "sched_1", name: "Nightly triage", runAt: 1_700_000_600_000 }] },
	},
	"schedules.active": { params: {}, result: { executions: [] } },
	"workspace.dirs": {
		params: { path: "/srv" },
		result: {
			path: "/srv",
			parent: "/",
			entries: [{ name: "repo", path: "/srv/repo" }],
			shortcuts: [{ label: "Home", path: "/home/dev" }],
		},
	},
	"workspace.createWorktree": {
		params: { workspaceRoot: "/srv/repo", name: "fix-login" },
		result: { path: "/home/dev/.cline/worktrees/fix-login", baseCommit: "abc1234" },
	},
	"workspace.removeWorktree": {
		params: { workspaceRoot: "/srv/repo", path: "/home/dev/.cline/worktrees/fix-login" },
		result: { ok: true },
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
	questionRequest: {
		t: "question.request",
		...questionRequestViewFixture,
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
	questionResponse: {
		t: "question.response",
		questionId: "question_1",
		sessionId: "s_1",
		answer: "README.md",
		answeredBy: "browser_1",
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
	questionRespond: {
		t: "question.respond",
		machineId: "m_1",
		questionId: "question_1",
		answer: "README.md",
	} satisfies BrowserToServerFrame,
	ping: { t: "ping", ts: 1_700_000_000_300 } satisfies BrowserToServerFrame,
};

export const serverToBrowserFrameFixtures = {
	welcome: {
		t: "welcome",
		protocolVersion: "1",
		user: { id: "u_admin", username: "admin", role: "admin" },
	} satisfies ServerToBrowserFrame,
	welcomeWithEpoch: {
		t: "welcome",
		protocolVersion: "1",
		user: { id: "u_admin", username: "admin", role: "admin" },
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
	questionRequested: {
		t: "question.requested",
		machineId: "m_1",
		...questionRequestViewFixture,
	} satisfies ServerToBrowserFrame,
	questionResolved: {
		t: "question.resolved",
		machineId: "m_1",
		questionId: "question_1",
		sessionId: "s_1",
	} satisfies ServerToBrowserFrame,
	notify: { t: "notify", level: "warn", text: "Agent reconnecting" } satisfies ServerToBrowserFrame,
	error: {
		t: "error",
		code: "invalid_frame",
		message: "Malformed frame",
	} satisfies ServerToBrowserFrame,
	pong: { t: "pong", ts: 1_700_000_000_400 } satisfies ServerToBrowserFrame,
};
