import { z } from "zod";
import { UsageSchema } from "./chat.js";

export const MachineViewSchema = z.object({
	id: z.string(),
	name: z.string(),
	online: z.boolean(),
	hostname: z.string().optional(),
	platform: z.string().optional(),
	agentVersion: z.string().optional(),
	clineVersion: z.string().optional(),
	workspaces: z.array(z.string()),
	hubHealthy: z.boolean(),
	lastSeenAt: z.number().optional(),
	connectedAt: z.number().optional(),
});
export type MachineView = z.infer<typeof MachineViewSchema>;

/**
 * Reasoning efforts Cline accepts for a turn (`ClineCoreStartInput.config.reasoningEffort`
 * plus `"none"` for "reasoning disabled").
 */
export const ReasonLevelSchema = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);
export type ReasonLevel = z.infer<typeof ReasonLevelSchema>;

/** Compaction strategy accepted by Cline core (`CoreCompactionConfig.strategy`). */
export const CompactionStrategySchema = z.enum(["basic", "agentic"]);
export type CompactionStrategy = z.infer<typeof CompactionStrategySchema>;

/**
 * Compaction settings recorded on a session (`metadata.compaction`) and sent at session start
 * (`StartSessionParams.compaction`). Mirrors `CoreCompactionConfig.enabled` / `.strategy`; the
 * runtime rebuilds with the new `config.compaction` before the next turn when it changes.
 */
export const CompactionSettingsSchema = z.object({
	enabled: z.boolean().optional(),
	strategy: CompactionStrategySchema.optional(),
});
export type CompactionSettings = z.infer<typeof CompactionSettingsSchema>;

/** Persisted compaction sidecar summary (`cline.readSessionCompactionState`). */
export const SessionCompactionViewSchema = z.object({
	updatedAt: z.string().optional(),
	sourceMessageCount: z.number().optional(),
});
export type SessionCompactionView = z.infer<typeof SessionCompactionViewSchema>;

/** Result of `sessions.context`: context-window meter data for one session. */
export const SessionContextSchema = z.object({
	/** Input tokens the runtime's last provider request reported, when known. */
	usedTokens: z.number().optional(),
	/** Usable input-token budget for the session's model, when the provider reports one. */
	maxInputTokens: z.number().optional(),
	/** Session usage including teammates/subagents (`cline.getAccumulatedUsage`). */
	aggregateUsage: UsageSchema.optional(),
	/** Compaction state sidecar summary, when the session has been compacted. */
	compaction: SessionCompactionViewSchema.optional(),
});
export type SessionContext = z.infer<typeof SessionContextSchema>;

/** Params for `sessions.setCompaction`: persist per-session compaction settings. */
export const SetCompactionParamsSchema = z.object({
	sessionId: z.string().min(1),
	enabled: z.boolean().optional(),
	strategy: CompactionStrategySchema.optional(),
});
export type SetCompactionParams = z.infer<typeof SetCompactionParamsSchema>;

/** One checkpoint snapshot recorded on a session (`metadata.checkpoint` entry). */
export const CheckpointViewSchema = z.object({
	runCount: z.number().int(),
	createdAt: z.number(),
	kind: z.enum(["stash", "commit"]).optional(),
});
export type CheckpointView = z.infer<typeof CheckpointViewSchema>;

/**
 * Session checkpoint history, mapped from `metadata.checkpoint`. The agent caps `history` at
 * 50 entries (keeping the most recent ones).
 */
export const SessionCheckpointsSchema = z.object({
	latest: CheckpointViewSchema.optional(),
	history: z.array(CheckpointViewSchema),
});
export type SessionCheckpoints = z.infer<typeof SessionCheckpointsSchema>;

export const SessionSummarySchema = z.object({
	sessionId: z.string(),
	title: z.string().optional(),
	status: z.string().optional(),
	providerId: z.string().optional(),
	modelId: z.string().optional(),
	/** Originating Cline client: `web`, `cli`, `vscode`, … (from the session record `source`). */
	source: z.string().optional(),
	/** Interaction mode recorded on the session (web-created sessions store it in metadata). */
	mode: z.enum(["act", "plan"]).optional(),
	/** Cline agent teams enabled for the session (from `metadata.enableTeams`). */
	enableTeams: z.boolean().optional(),
	/** Subagent spawning allowed for the session (from `metadata.enableSubagents`). */
	enableSubagents: z.boolean().optional(),
	/**
	 * Auto-approve tool policy recorded on the session (from `metadata.autoApproveTools`).
	 * Absent means unknown/legacy — treat as `false` (tools ask for browser approval).
	 */
	autoApproveTools: z.boolean().optional(),
	/** Reasoning level recorded on the session (web-created sessions store it in metadata). */
	reasonLevel: ReasonLevelSchema.optional(),
	/** Compaction settings recorded on the session (web sessions store them in metadata). */
	compaction: CompactionSettingsSchema.optional(),
	workspaceRoot: z.string().optional(),
	/** Origin workspace when the session runs in a git worktree created for it (`metadata.worktreeOf`). */
	worktreeOf: z.string().optional(),
	createdAt: z.number().optional(),
	updatedAt: z.number().optional(),
	usage: UsageSchema.optional(),
	activeRunId: z.string().optional(),
	/** Checkpoints recorded by Cline for this session (absent when none / not a git repo). */
	checkpoints: SessionCheckpointsSchema.optional(),
	/** Original request prompt (only populated by `sessions.get`, omitted from list summaries). */
	prompt: z.string().optional(),
	/** Raw session metadata (only populated by `sessions.get`, omitted from list summaries). */
	metadata: z.record(z.string(), z.unknown()).optional(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

/** Params for `sessions.search`: ranked transcript-content search on the machine's hub. */
export const SessionSearchParamsSchema = z.object({
	query: z.string().min(1).max(500),
	limit: z.number().int().min(1).max(50).optional(),
	workspaceRoot: z.string().optional(),
});
export type SessionSearchParams = z.infer<typeof SessionSearchParamsSchema>;

/**
 * One ranked transcript-content hit from the hub's session index. `ordinal` is the message
 * position inside the session (used to order/pick hits); the hub's internal document id is not
 * exposed on the wire.
 */
export const SessionSearchHitSchema = z.object({
	sessionId: z.string(),
	title: z.string().optional(),
	workspaceRoot: z.string().optional(),
	snippet: z.string(),
	role: z.string(),
	ordinal: z.number(),
	startedAt: z.string().optional(),
	score: z.number(),
});
export type SessionSearchHit = z.infer<typeof SessionSearchHitSchema>;

export const ProviderModelViewSchema = z.object({
	id: z.string(),
	name: z.string(),
	supportsReasoning: z.boolean().optional(),
	/** Model context window reported by the provider catalog, when available. */
	contextWindow: z.number().optional(),
	/** Usable input-token limit reported by the provider catalog, when available. */
	maxInputTokens: z.number().optional(),
});
export type ProviderModelView = z.infer<typeof ProviderModelViewSchema>;

export const ProviderReasoningSettingsSchema = z.object({
	enabled: z.boolean().optional(),
	effort: z.string().optional(),
});
export type ProviderReasoningSettings = z.infer<typeof ProviderReasoningSettingsSchema>;

export const ProviderCatalogItemSchema = z.object({
	id: z.string(),
	name: z.string(),
	models: z.array(ProviderModelViewSchema).optional(),
	configured: z.boolean().optional(),
	/** Model currently configured for this provider in Cline's `providers.json`. */
	currentModelId: z.string().optional(),
	/** Reasoning settings currently configured for this provider in Cline's `providers.json`. */
	currentReasoning: ProviderReasoningSettingsSchema.optional(),
});
export type ProviderCatalogItem = z.infer<typeof ProviderCatalogItemSchema>;

/**
 * Defaults for a new session on this machine: Cline's own "current selection" (the VS Code
 * extension's act-mode provider/model/reasoning when available), then last-used, then the first
 * configured provider.
 */
export const ProviderCatalogDefaultsSchema = z.object({
	providerId: z.string().optional(),
	modelId: z.string().optional(),
	reasonLevel: ReasonLevelSchema.optional(),
});
export type ProviderCatalogDefaults = z.infer<typeof ProviderCatalogDefaultsSchema>;

/**
 * One configuration field of a provider (`providers.detail`). Secret fields never carry a
 * `value` — only the browser-side metadata and the provider-level `configured` flag are
 * returned, so stored credentials never leave the Cline machine as readable values.
 */
export const ProviderSettingsFieldSchema = z.object({
	/** Field key (e.g. `apiKey`, `baseUrl`, `awsRegion`). */
	key: z.string(),
	label: z.string(),
	secret: z.boolean(),
	required: z.boolean(),
	/** Stored value for non-secret fields only. */
	value: z.string().optional(),
});
export type ProviderSettingsField = z.infer<typeof ProviderSettingsFieldSchema>;

/** Provider configuration view returned by `providers.detail` (secrets are write-only). */
export const ProviderSettingsViewSchema = z.object({
	providerId: z.string(),
	enabled: z.boolean().optional(),
	configured: z.boolean(),
	fields: z.array(ProviderSettingsFieldSchema),
});
export type ProviderSettingsView = z.infer<typeof ProviderSettingsViewSchema>;

/** One model from the Cline recommended-models feed (`providers.recommended`). */
export const RecommendedModelSchema = z.object({
	id: z.string(),
	providerId: z.string().optional(),
	name: z.string().optional(),
});
export type RecommendedModel = z.infer<typeof RecommendedModelSchema>;

/** Recommended models grouped by feed tier (`providers.recommended`). Loose for forward compat. */
export const RecommendedModelsSchema = z.looseObject({
	cline: z.array(RecommendedModelSchema).optional(),
	coding: z.array(RecommendedModelSchema).optional(),
	free: z.array(RecommendedModelSchema).optional(),
	clinePass: z.array(RecommendedModelSchema).optional(),
});
export type RecommendedModels = z.infer<typeof RecommendedModelsSchema>;

/** Cline-account summary returned by `account.current` (tokens and secrets are stripped). */
export const AccountInfoSchema = z.object({
	authenticated: z.boolean(),
	email: z.string().optional(),
	organizationName: z.string().optional(),
	organizationId: z.string().optional(),
});
export type AccountInfo = z.infer<typeof AccountInfoSchema>;

/** Max images a single message may carry. */
export const MAX_USER_IMAGES = 8;
/** Max length of one image data URL (≈ 4 MiB of base64 payload). */
export const MAX_USER_IMAGE_LENGTH = 4 * 1024 * 1024;

/**
 * An inline image attachment as a base64 data URL (PNG/JPEG/WebP/GIF). Length-bounded so a
 * single chat frame cannot grow unbounded.
 */
export const UserImageSchema = z
	.string()
	.max(MAX_USER_IMAGE_LENGTH)
	.regex(/^data:image\/(png|jpeg|webp|gif);base64,/);
export type UserImage = z.infer<typeof UserImageSchema>;

export const StartSessionParamsSchema = z.object({
	prompt: z.string().min(1).max(200_000),
	mode: z.enum(["act", "plan"]),
	providerId: z.string().min(1),
	modelId: z.string().min(1),
	workspaceRoot: z.string().optional(),
	/** Auto-approve tool policy. Defaults to `true`; pass `false` to require browser approval. */
	autoApproveTools: z.boolean().optional(),
	reasonLevel: ReasonLevelSchema.optional(),
	/** Enable Cline agent teams (`/team`, coordinator + teammates). Defaults to `false`. */
	enableTeams: z.boolean().optional(),
	/** Allow spawning subagents. Defaults to `false` (opt in per session). */
	enableSubagents: z.boolean().optional(),
	systemPrompt: z.string().optional(),
	maxIterations: z.number().int().positive().optional(),
	/** Compaction configuration for the new session (`CoreCompactionConfig`). */
	compaction: CompactionSettingsSchema.optional(),
	/**
	 * When true the agent creates a detached git worktree from `workspaceRoot` under
	 * `~/.cline/worktrees/` and runs the session in it, leaving the main checkout untouched.
	 */
	worktree: z.boolean().optional(),
	/** Optional worktree name (slugified); defaults to a timestamp slug. */
	worktreeName: z.string().max(128).optional(),
	/** Inline image attachments carried by the first turn. */
	userImages: z.array(UserImageSchema).max(MAX_USER_IMAGES).optional(),
});
export type StartSessionParams = z.infer<typeof StartSessionParamsSchema>;

export const SendParamsSchema = z.object({
	sessionId: z.string().min(1),
	prompt: z.string().min(1).max(200_000),
	mode: z.enum(["act", "plan"]),
	/** Desired auto-approve tool policy for this turn (rebuilds the runtime when it differs). */
	autoApproveTools: z.boolean().optional(),
	/** Desired agent-teams flag for this turn (rebuilds the runtime when it differs). */
	enableTeams: z.boolean().optional(),
	/** Desired subagent flag for this turn (rebuilds the runtime when it differs). */
	enableSubagents: z.boolean().optional(),
	userImages: z.array(UserImageSchema).max(MAX_USER_IMAGES).optional(),
	/** Optional connection overrides applied to the session before the turn runs. */
	providerId: z.string().min(1).optional(),
	modelId: z.string().min(1).optional(),
	reasonLevel: ReasonLevelSchema.optional(),
	/**
	 * Delivery mode for a turn sent while another is running: `queue` waits for the current turn
	 * to finish, `steer` interrupts it. Omitted means the runtime's normal send behaviour.
	 */
	delivery: z.enum(["queue", "steer"]).optional(),
});
export type SendParams = z.infer<typeof SendParamsSchema>;

export const ApprovalRequestViewSchema = z.object({
	approvalId: z.string(),
	sessionId: z.string(),
	toolName: z.string(),
	input: z.unknown(),
	iteration: z.number(),
	agentId: z.string(),
	conversationId: z.string(),
	policy: z.record(z.string(), z.unknown()).optional(),
});
export type ApprovalRequestView = z.infer<typeof ApprovalRequestViewSchema>;

/**
 * A pending follow-up question issued by Cline's `ask_question` tool mid-turn. Mirrors the
 * approval view lifecycle: the agent asks, the browser answers, and the server tracks expiry.
 */
export const QuestionRequestViewSchema = z.object({
	questionId: z.string(),
	sessionId: z.string(),
	question: z.string(),
	options: z.array(z.string()),
	requestedAt: z.number(),
	expiresAt: z.number(),
});
export type QuestionRequestView = z.infer<typeof QuestionRequestViewSchema>;

export const HubStatusSchema = z.object({
	healthy: z.boolean(),
	hubUrl: z.string().optional(),
	coreVersion: z.string().optional(),
	clineVersion: z.string().optional(),
	workspaceRoot: z.string().optional(),
	error: z.string().optional(),
});
export type HubStatus = z.infer<typeof HubStatusSchema>;

/** Params for `workspace.files`: workspace file listing for `@` mention autocomplete. */
export const WorkspaceFilesParamsSchema = z.object({
	/** Session workspace to search; defaults to the agent's primary workspace. */
	workspaceRoot: z.string().optional(),
	/** Case-insensitive filter applied to workspace-relative paths. */
	query: z.string().max(500).optional(),
	limit: z.number().int().min(1).max(200).optional(),
});
export type WorkspaceFilesParams = z.infer<typeof WorkspaceFilesParamsSchema>;

/** A workspace runtime slash command (skill or workflow) discovered by the agent. */
export const WorkspaceCommandViewSchema = z.object({
	name: z.string(),
	kind: z.enum(["skill", "workflow"]),
	description: z.string().optional(),
});
export type WorkspaceCommandView = z.infer<typeof WorkspaceCommandViewSchema>;

/** Params for `workspace.commands`: runtime slash commands available in a workspace. */
export const WorkspaceCommandsParamsSchema = z.object({
	workspaceRoot: z.string().optional(),
});
export type WorkspaceCommandsParams = z.infer<typeof WorkspaceCommandsParamsSchema>;

/** Settings categories exposed by Cline core's customisation surface. */
export const CoreSettingsTypeSchema = z.enum([
	"skills",
	"workflows",
	"rules",
	"plugins",
	"tools",
	"mcp",
]);
export type CoreSettingsType = z.infer<typeof CoreSettingsTypeSchema>;

/** Kind of one customisation item (matches `CoreSettingsItemKind`). */
export const CoreSettingsItemKindSchema = z.enum([
	"skill",
	"workflow",
	"rule",
	"plugin",
	"tool",
	"mcp",
]);
export type CoreSettingsItemKind = z.infer<typeof CoreSettingsItemKindSchema>;

/** Where a customisation item was loaded from. */
export const CoreSettingsItemSourceSchema = z.enum([
	"global",
	"workspace",
	"builtin",
	"global-plugin",
	"workspace-plugin",
]);
export type CoreSettingsItemSource = z.infer<typeof CoreSettingsItemSourceSchema>;

/** What a plugin contributes (tools/skills/rules/hooks/commands/mcp servers/providers). */
export const CorePluginContributionsSchema = z.object({
	inspectionStatus: z.enum(["available", "disabled", "failed"]),
	capabilities: z.array(z.string()),
	tools: z.array(z.string()),
	skills: z.array(z.string()),
	rules: z.array(z.string()),
	hooks: z.array(z.string()),
	commands: z.array(z.string()),
	mcpServers: z.array(z.string()),
	providers: z.array(z.string()),
});
export type CorePluginContributions = z.infer<typeof CorePluginContributionsSchema>;

/** One customisation item from `cline.settings.list` / `toggle`. */
export const CoreSettingsItemSchema = z.object({
	id: z.string(),
	name: z.string(),
	path: z.string(),
	kind: CoreSettingsItemKindSchema,
	source: CoreSettingsItemSourceSchema,
	enabled: z.boolean().optional(),
	description: z.string().optional(),
	toggleable: z.boolean().optional(),
	pluginName: z.string().optional(),
	loadError: z.string().optional(),
	contributions: CorePluginContributionsSchema.optional(),
});
export type CoreSettingsItem = z.infer<typeof CoreSettingsItemSchema>;

/** Complete customisation snapshot across all six categories. */
export const CoreSettingsSnapshotSchema = z.object({
	workflows: z.array(CoreSettingsItemSchema),
	rules: z.array(CoreSettingsItemSchema),
	plugins: z.array(CoreSettingsItemSchema),
	skills: z.array(CoreSettingsItemSchema),
	tools: z.array(CoreSettingsItemSchema),
	mcp: z.array(CoreSettingsItemSchema),
});
export type CoreSettingsSnapshot = z.infer<typeof CoreSettingsSnapshotSchema>;

/** Result of toggling a customisation item: the new snapshot plus changed categories. */
export const CoreSettingsMutationResultSchema = z.object({
	snapshot: CoreSettingsSnapshotSchema,
	changedTypes: z.array(CoreSettingsTypeSchema),
});
export type CoreSettingsMutationResult = z.infer<typeof CoreSettingsMutationResultSchema>;

// ----------------------------------------------------------------- Plugins

/**
 * One plugin's lifecycle status as reported by the machine's hub (`PluginStatusRecord`). The hub
 * states `loading` / `ready` / `degraded` / `failed` / `disabled` are mapped to
 * `loading` / `ready` / `error` / `disabled` (degraded and failed both surface as `error` with
 * the plugin's last error message).
 */
export const PluginStatusViewSchema = z.object({
	name: z.string(),
	status: z.string(),
	/** Last error message when the plugin is in the `error` state. */
	error: z.string().optional(),
	/** Module path of the plugin on the machine. */
	path: z.string().optional(),
});
export type PluginStatusView = z.infer<typeof PluginStatusViewSchema>;

/** One slash command contributed by an installed plugin (`PluginSlashCommand`). */
export const PluginCommandViewSchema = z.object({
	name: z.string(),
	description: z.string().optional(),
});
export type PluginCommandView = z.infer<typeof PluginCommandViewSchema>;

/** A plugin a session asked for but does not have (`StartSessionResult.pluginIssues`). */
export const SessionPluginIssueSchema = z.object({
	plugin: z.string(),
	reason: z.string(),
});
export type SessionPluginIssue = z.infer<typeof SessionPluginIssueSchema>;

/** Direct outcome of running a plugin slash command (`PluginCommandResult`). */
export const PluginCommandResultSchema = z.object({
	/** Direct answer from the command, shown to the user without starting a turn. */
	reply: z.string().optional(),
	/** Prompt the command wants submitted as the next user turn (single level). */
	submitPrompt: z.string().optional(),
});
export type PluginCommandResult = z.infer<typeof PluginCommandResultSchema>;

// ----------------------------------------------------------------- MCP

/**
 * Read-only view of a local STDIO MCP server. Secret `env` values never cross the wire —
 * only the configured key names are reported.
 */
export const McpStdioTransportViewSchema = z.object({
	type: z.literal("stdio"),
	command: z.string(),
	args: z.array(z.string()).optional(),
	cwd: z.string().optional(),
	/** Names of the configured `env` entries (values are never returned). */
	envKeys: z.array(z.string()).optional(),
});

/**
 * Read-only view of a remote HTTP/SSE MCP server. Header values never cross the wire —
 * only the configured key names are reported.
 */
export const McpRemoteTransportViewSchema = z.object({
	type: z.enum(["sse", "streamableHttp"]),
	url: z.string(),
	/** Names of the configured `headers` entries (values are never returned). */
	headerKeys: z.array(z.string()).optional(),
});

export const McpServerTransportViewSchema = z.union([
	McpStdioTransportViewSchema,
	McpRemoteTransportViewSchema,
]);
export type McpServerTransportView = z.infer<typeof McpServerTransportViewSchema>;

/** Coarse server health inferred from the hub's settings/probe response. */
export const McpServerStatusSchema = z.enum(["ok", "error", "unknown"]);
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>;

/** OAuth state summary for a remote MCP server (from the hub's `oauthStatus`). */
export const McpServerOAuthViewSchema = z.object({
	supported: z.boolean(),
	configured: z.boolean(),
	authorizationRequired: z.boolean(),
	lastError: z.string().optional(),
	lastAuthenticatedAt: z.number().optional(),
});
export type McpServerOAuthView = z.infer<typeof McpServerOAuthViewSchema>;

/** One MCP server as listed in the web app. Secrets never appear in this shape. */
export const McpServerViewSchema = z.object({
	name: z.string(),
	disabled: z.boolean(),
	transport: McpServerTransportViewSchema,
	/** Tool names auto-approved for this server (`metadata.autoApprove`). */
	autoApprove: z.array(z.string()).optional(),
	status: McpServerStatusSchema.optional(),
	error: z.string().optional(),
	oauth: McpServerOAuthViewSchema.optional(),
});
export type McpServerView = z.infer<typeof McpServerViewSchema>;

/** Write-side transport for `mcp.upsert`; secret values are sent here on create/update. */
export const McpServerTransportInputSchema = z.union([
	z.object({
		type: z.literal("stdio"),
		command: z.string().min(1),
		args: z.array(z.string()).optional(),
		cwd: z.string().min(1).optional(),
		env: z.record(z.string(), z.string()).optional(),
	}),
	z.object({
		type: z.enum(["sse", "streamableHttp"]),
		url: z.string().min(1),
		headers: z.record(z.string(), z.string()).optional(),
	}),
]);
export type McpServerTransportInput = z.infer<typeof McpServerTransportInputSchema>;

/**
 * Upsert payload for one MCP server. Secret entries with an empty value keep the stored value
 * (so editing a server never requires re-entering secrets); omitting a key removes it.
 */
export const McpServerInputSchema = z.object({
	name: z.string().min(1).max(128),
	disabled: z.boolean().optional(),
	transport: McpServerTransportInputSchema,
	autoApprove: z.array(z.string()).optional(),
});
export type McpServerInput = z.infer<typeof McpServerInputSchema>;

/** Params for `workspace.dirs`: browse directories on the agent machine. */
export const WorkspaceDirsParamsSchema = z.object({
	/** Directory to list; defaults to the agent user's home directory. */
	path: z.string().max(4096).optional(),
});
export type WorkspaceDirsParams = z.infer<typeof WorkspaceDirsParamsSchema>;

export const WorkspaceDirEntrySchema = z.object({
	name: z.string(),
	path: z.string(),
});
export type WorkspaceDirEntry = z.infer<typeof WorkspaceDirEntrySchema>;

export const WorkspaceDirShortcutSchema = z.object({
	label: z.string(),
	path: z.string(),
});
export type WorkspaceDirShortcut = z.infer<typeof WorkspaceDirShortcutSchema>;

export const WorkspaceDirsResultSchema = z.object({
	/** The listed directory (absolute path). */
	path: z.string(),
	/** Parent directory; omitted at the filesystem root. */
	parent: z.string().optional(),
	entries: z.array(WorkspaceDirEntrySchema),
	/** Quick-jump locations: home, configured workspaces, Windows drives. */
	shortcuts: z.array(WorkspaceDirShortcutSchema).optional(),
	/** True when the directory has more subdirectories than the entry cap. */
	truncated: z.boolean().optional(),
});
export type WorkspaceDirsResult = z.infer<typeof WorkspaceDirsResultSchema>;

/** Params for `workspace.createWorktree`: create a detached worktree from a git repo. */
export const WorkspaceCreateWorktreeParamsSchema = z.object({
	/** Git repository (or a directory inside it) to branch the worktree from. */
	workspaceRoot: z.string().min(1).max(4096),
	/** Optional worktree name (slugified to `[A-Za-z0-9._-]{1,48}`; unique suffix on collision). */
	name: z.string().max(128).optional(),
});
export type WorkspaceCreateWorktreeParams = z.infer<typeof WorkspaceCreateWorktreeParamsSchema>;

export const WorkspaceCreateWorktreeResultSchema = z.object({
	/** Absolute path of the created worktree under `~/.cline/worktrees/`. */
	path: z.string(),
	/** Commit the worktree's detached HEAD points at, when known. */
	baseCommit: z.string().optional(),
});
export type WorkspaceCreateWorktreeResult = z.infer<typeof WorkspaceCreateWorktreeResultSchema>;

/** Params for `workspace.removeWorktree`: remove a worktree created under the worktrees root. */
export const WorkspaceRemoveWorktreeParamsSchema = z.object({
	/** Git repository the worktree belongs to. */
	workspaceRoot: z.string().min(1).max(4096),
	/** Absolute worktree path (must live under `~/.cline/worktrees/`). */
	path: z.string().min(1).max(4096),
	/** Force removal even when the worktree has uncommitted changes. */
	force: z.boolean().optional(),
});
export type WorkspaceRemoveWorktreeParams = z.infer<typeof WorkspaceRemoveWorktreeParamsSchema>;

export const WorkspaceRemoveWorktreeResultSchema = z.object({
	ok: z.literal(true),
});
export type WorkspaceRemoveWorktreeResult = z.infer<typeof WorkspaceRemoveWorktreeResultSchema>;

// ----------------------------------------------------------------- Schedules

/** Interaction modes a scheduled run accepts (Cline's `yolo` auto-approves tool calls). */
export const ScheduleModeSchema = z.enum(["act", "plan", "yolo"]);
export type ScheduleMode = z.infer<typeof ScheduleModeSchema>;

/** Provider/model selection for a schedule (`modelSelection` on hub records). */
export const ScheduleModelSelectionSchema = z.object({
	providerId: z.string().optional(),
	modelId: z.string().optional(),
});
export type ScheduleModelSelection = z.infer<typeof ScheduleModelSelectionSchema>;

/** True when a cron pattern has exactly five whitespace-separated fields. */
export function isFiveFieldCron(value: string): boolean {
	const fields = value.trim().split(/\s+/);
	if (fields.length !== 5) return false;
	return fields.every((field) => /^[0-9A-Za-z*/,?#-]+$/.test(field));
}

/** True when a path looks absolute on POSIX (`/srv`), Windows (`C:\srv`) or a UNC share. */
export function isAbsolutePathLike(value: string): boolean {
	return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value.trim());
}

/** One scheduled agent as listed by the hub (IDs/timestamps normalized for the browser). */
export const ScheduleViewSchema = z.object({
	scheduleId: z.string(),
	name: z.string(),
	cronPattern: z.string(),
	timezone: z.string().optional(),
	prompt: z.string(),
	workspaceRoot: z.string(),
	cwd: z.string().optional(),
	modelSelection: ScheduleModelSelectionSchema.optional(),
	enabled: z.boolean(),
	mode: ScheduleModeSchema.optional(),
	systemPrompt: z.string().optional(),
	maxIterations: z.number().int().positive().optional(),
	timeoutSeconds: z.number().int().positive().optional(),
	maxParallel: z.number().int().positive().optional(),
	tags: z.array(z.string()).optional(),
	nextRunAt: z.number().optional(),
	lastRunAt: z.number().optional(),
	createdAt: z.number().optional(),
	updatedAt: z.number().optional(),
});
export type ScheduleView = z.infer<typeof ScheduleViewSchema>;

/** Write-side schedule fields shared by `schedules.create` and update. */
export const ScheduleInputSchema = z.object({
	name: z.string().min(1).max(100),
	cronPattern: z
		.string()
		.min(1)
		.max(200)
		.refine(isFiveFieldCron, { message: "cronPattern must be a five-field cron expression" }),
	timezone: z.string().min(1).max(100).optional(),
	prompt: z.string().min(1).max(200_000),
	workspaceRoot: z
		.string()
		.min(1)
		.max(4096)
		.refine(isAbsolutePathLike, { message: "workspaceRoot must be an absolute path" }),
	cwd: z.string().min(1).max(4096).optional(),
	modelSelection: ScheduleModelSelectionSchema.optional(),
	enabled: z.boolean().optional(),
	mode: ScheduleModeSchema.optional(),
	systemPrompt: z.string().max(100_000).optional(),
	maxIterations: z.number().int().positive().optional(),
	timeoutSeconds: z.number().int().positive().optional(),
	maxParallel: z.number().int().positive().optional(),
	tags: z.array(z.string().min(1).max(64)).max(50).optional(),
});
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;

/** Update payload: every create field is optional (the hub keeps omitted fields). */
export const ScheduleUpdateInputSchema = z.object({
	name: z.string().min(1).max(100).optional(),
	cronPattern: z
		.string()
		.min(1)
		.max(200)
		.refine(isFiveFieldCron, { message: "cronPattern must be a five-field cron expression" })
		.optional(),
	timezone: z.string().min(1).max(100).optional(),
	prompt: z.string().min(1).max(200_000).optional(),
	workspaceRoot: z
		.string()
		.min(1)
		.max(4096)
		.refine(isAbsolutePathLike, { message: "workspaceRoot must be an absolute path" })
		.optional(),
	cwd: z.string().min(1).max(4096).optional(),
	modelSelection: ScheduleModelSelectionSchema.optional(),
	enabled: z.boolean().optional(),
	mode: ScheduleModeSchema.optional(),
	systemPrompt: z.string().max(100_000).optional(),
	maxIterations: z.number().int().positive().optional(),
	timeoutSeconds: z.number().int().positive().optional(),
	maxParallel: z.number().int().positive().optional(),
	tags: z.array(z.string().min(1).max(64)).max(50).optional(),
});
export type ScheduleUpdateInput = z.infer<typeof ScheduleUpdateInputSchema>;

/** One run of a schedule mapped from hub execution records. */
export const ScheduleExecutionViewSchema = z.object({
	executionId: z.string().optional(),
	scheduleId: z.string(),
	status: z.string(),
	startedAt: z.number().optional(),
	finishedAt: z.number().optional(),
	durationMs: z.number().optional(),
	inputTokens: z.number().optional(),
	outputTokens: z.number().optional(),
	cost: z.number().optional(),
	error: z.string().optional(),
});
export type ScheduleExecutionView = z.infer<typeof ScheduleExecutionViewSchema>;

/** Aggregate stats for one schedule; the hub returns a loose record. */
export const ScheduleStatsSchema = z.looseObject({
	totalRuns: z.number().optional(),
	successRate: z.number().optional(),
	avgDurationSeconds: z.number().optional(),
	lastFailure: z.unknown().optional(),
});
export type ScheduleStats = z.infer<typeof ScheduleStatsSchema>;

/** One upcoming scheduled run (`schedules.upcoming`). */
export const ScheduleUpcomingRunSchema = z.object({
	scheduleId: z.string(),
	name: z.string(),
	runAt: z.number(),
});
export type ScheduleUpcomingRun = z.infer<typeof ScheduleUpcomingRunSchema>;

// ------------------------------------------------------------- Connectors

/**
 * One configuration field of a chat connector channel. Secret fields never carry a `value`;
 * `set` reports whether a value is stored so edit forms can show "unchanged" placeholders.
 * Non-secret fields (like `baseUrl`) include their stored `value`.
 */
export const ConnectorFieldViewSchema = z.object({
	key: z.string(),
	required: z.boolean(),
	secret: z.boolean(),
	/** True when a secret value is stored (never the value itself). */
	set: z.boolean().optional(),
	/** Stored value for non-secret fields only. */
	value: z.string().optional(),
});
export type ConnectorFieldView = z.infer<typeof ConnectorFieldViewSchema>;

/** Live status of one chat connector channel. */
export const ConnectorChannelStatusSchema = z.enum(["running", "stopped", "error"]);
export type ConnectorChannelStatus = z.infer<typeof ConnectorChannelStatusSchema>;

/**
 * One chat connector channel (Telegram, Slack, Discord, Google Chat, WhatsApp, Linear) as shown
 * in the web app. Secret configuration values are write-only and never returned.
 */
export const ConnectorChannelSchema = z.object({
	channel: z.string(),
	configured: z.boolean(),
	running: z.boolean(),
	status: ConnectorChannelStatusSchema.optional(),
	error: z.string().optional(),
	fields: z.array(ConnectorFieldViewSchema),
});
export type ConnectorChannel = z.infer<typeof ConnectorChannelSchema>;

/** Outcome of starting one connector channel (`connectors.start`). */
export const ConnectorStartResultSchema = z.object({
	ok: z.boolean(),
	channel: z.string(),
	error: z.string().optional(),
});
export type ConnectorStartResult = z.infer<typeof ConnectorStartResultSchema>;

// ------------------------------------------------------------- Local models

/** Local model runtimes managed on the agent machine. Also the local provider ids. */
export const LocalRuntimeIdSchema = z.enum(["ollama", "lmstudio"]);
export type LocalRuntimeId = z.infer<typeof LocalRuntimeIdSchema>;

/** One model installed in (or loaded by) a local runtime. */
export const LocalModelViewSchema = z.object({
	id: z.string(),
	sizeBytes: z.number().nonnegative().optional(),
	loaded: z.boolean().optional(),
	contextLength: z.number().int().nonnegative().optional(),
	modifiedAt: z.string().optional(),
});
export type LocalModelView = z.infer<typeof LocalModelViewSchema>;

/** One local runtime (Ollama / LM Studio) on the machine, with its installed models. */
export const LocalRuntimeViewSchema = z.object({
	runtime: z.string().min(1),
	installed: z.boolean(),
	running: z.boolean(),
	serverUrl: z.string().optional(),
	models: z.array(LocalModelViewSchema),
});
export type LocalRuntimeView = z.infer<typeof LocalRuntimeViewSchema>;

/** Machine hardware summary formatted from the core local-models status. */
export const LocalHardwareViewSchema = z.object({
	cpu: z.string().optional(),
	memoryBytes: z.number().nonnegative().optional(),
	gpu: z.string().optional(),
});
export type LocalHardwareView = z.infer<typeof LocalHardwareViewSchema>;

/** `local.status` result: local runtimes + installed models + hardware summary. */
export const LocalModelsStatusViewSchema = z.object({
	runtimes: z.array(LocalRuntimeViewSchema),
	hardware: LocalHardwareViewSchema.optional(),
});
export type LocalModelsStatusView = z.infer<typeof LocalModelsStatusViewSchema>;

/** Progress of one local model download (`local.pull` / `local.pullProgress`). */
export const LocalPullProgressSchema = z.object({
	runtime: z.string().min(1),
	model: z.string().min(1),
	status: z.enum(["downloading", "done", "error"]),
	completedBytes: z.number().nonnegative().optional(),
	totalBytes: z.number().nonnegative().optional(),
	percent: z.number().min(0).max(100).optional(),
	error: z.string().optional(),
});
export type LocalPullProgress = z.infer<typeof LocalPullProgressSchema>;

/** Outcome of a local model mutation (load / unload / delete / cancel / setServer). */
export const LocalActionResultSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type LocalActionResult = z.infer<typeof LocalActionResultSchema>;
