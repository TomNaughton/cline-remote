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

export const SessionSummarySchema = z.object({
	sessionId: z.string(),
	title: z.string().optional(),
	status: z.string().optional(),
	providerId: z.string().optional(),
	modelId: z.string().optional(),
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

export const ProviderCatalogItemSchema = z.object({
	id: z.string(),
	name: z.string(),
	models: z.array(ProviderModelViewSchema).optional(),
	configured: z.boolean().optional(),
});
export type ProviderCatalogItem = z.infer<typeof ProviderCatalogItemSchema>;

export const ReasonLevelSchema = z.enum(["none", "low", "medium", "high"]);
export type ReasonLevel = z.infer<typeof ReasonLevelSchema>;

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
