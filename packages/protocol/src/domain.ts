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
	/** Reasoning level recorded on the session (web-created sessions store it in metadata). */
	reasonLevel: ReasonLevelSchema.optional(),
	workspaceRoot: z.string().optional(),
	createdAt: z.number().optional(),
	updatedAt: z.number().optional(),
	usage: UsageSchema.optional(),
	activeRunId: z.string().optional(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const ProviderModelViewSchema = z.object({
	id: z.string(),
	name: z.string(),
	supportsReasoning: z.boolean().optional(),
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

export const StartSessionParamsSchema = z.object({
	prompt: z.string().min(1).max(200_000),
	mode: z.enum(["act", "plan"]),
	providerId: z.string().min(1),
	modelId: z.string().min(1),
	workspaceRoot: z.string().optional(),
	autoApproveTools: z.boolean().optional(),
	reasonLevel: ReasonLevelSchema.optional(),
	systemPrompt: z.string().optional(),
	maxIterations: z.number().int().positive().optional(),
});
export type StartSessionParams = z.infer<typeof StartSessionParamsSchema>;

export const SendParamsSchema = z.object({
	sessionId: z.string().min(1),
	prompt: z.string().min(1).max(200_000),
	mode: z.enum(["act", "plan"]),
	userImages: z.array(z.string()).optional(),
	/** Optional connection overrides applied to the session before the turn runs. */
	providerId: z.string().min(1).optional(),
	modelId: z.string().min(1).optional(),
	reasonLevel: ReasonLevelSchema.optional(),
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
