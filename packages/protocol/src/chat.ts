import { z } from "zod";

export const UsageSchema = z.object({
	inputTokens: z.number().optional(),
	outputTokens: z.number().optional(),
	cacheReadTokens: z.number().optional(),
	cacheWriteTokens: z.number().optional(),
	totalCost: z.number().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

/** Context-window accounting attached to `turn.done` when the runtime reports it. */
export const TurnContextSchema = z.object({
	usedTokens: z.number().optional(),
	maxInputTokens: z.number().optional(),
});
export type TurnContext = z.infer<typeof TurnContextSchema>;

export const ToolEventViewSchema = z.object({
	id: z.string(),
	toolCallId: z.string().optional(),
	name: z.string(),
	state: z.enum(["input-available", "output-available", "output-error"]),
	input: z.unknown().optional(),
	output: z.unknown().optional(),
	error: z.string().optional(),
	/** Agent that issued the tool call (`teamAgentId` from Cline's event payload). */
	agentId: z.string().optional(),
	/** Role of the issuing agent within an agent team. */
	teamRole: z.enum(["lead", "teammate"]).optional(),
});
export type ToolEventView = z.infer<typeof ToolEventViewSchema>;

export const ChatMessageSchema = z.object({
	id: z.string(),
	role: z.enum(["user", "assistant", "meta", "error"]),
	text: z.string(),
	reasoning: z.string().optional(),
	toolEvents: z.array(ToolEventViewSchema).optional(),
	/** Inline image attachments (data URLs) for optimistic echo and hydrated transcripts. */
	images: z.array(z.string()).optional(),
	createdAt: z.number().optional(),
	/** Checkpoint run this message anchors (`meta.checkpoint` on the persisted transcript). */
	checkpointRunCount: z.number().int().optional(),
	/** Marks a system divider rendered for a compaction summary instead of a normal message. */
	kind: z.enum(["compaction_summary"]).optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

/**
 * A prompt queued or steered while a turn is running (`cline.pendingPrompts`). `promptId` is
 * Cline's pending-prompt id; `mode`/`createdAt` are optional extras the wire view may carry
 * (the hub itself only reports the prompt, delivery and attachments).
 */
export const PendingPromptViewSchema = z.object({
	promptId: z.string(),
	prompt: z.string(),
	mode: z.enum(["act", "plan"]).optional(),
	delivery: z.enum(["queue", "steer"]).optional(),
	createdAt: z.number().optional(),
});
export type PendingPromptView = z.infer<typeof PendingPromptViewSchema>;

/**
 * Normalized chat vocabulary: the single event set streamed from agent → server → browser.
 * `type` is the discriminant for every event.
 */
export const ChatEventSchema = z.discriminatedUnion("type", [
	z.object({ type: z.literal("assistant.delta"), text: z.string() }),
	z.object({
		type: z.literal("reasoning.delta"),
		text: z.string(),
		redacted: z.boolean().optional(),
	}),
	z.object({
		type: z.literal("tool.started"),
		toolCallId: z.string(),
		toolName: z.string(),
		input: z.unknown().optional(),
		agentId: z.string().optional(),
		teamRole: z.enum(["lead", "teammate"]).optional(),
	}),
	z.object({
		type: z.literal("tool.updated"),
		toolCallId: z.string(),
		toolName: z.string(),
		output: z.unknown().optional(),
		agentId: z.string().optional(),
		teamRole: z.enum(["lead", "teammate"]).optional(),
	}),
	z.object({
		type: z.literal("tool.completed"),
		toolCallId: z.string(),
		toolName: z.string(),
		status: z.enum(["completed", "failed"]),
		output: z.unknown().optional(),
		error: z.string().optional(),
		agentId: z.string().optional(),
		teamRole: z.enum(["lead", "teammate"]).optional(),
	}),
	z.object({ type: z.literal("media"), media: z.unknown() }),
	z.object({
		type: z.literal("notice"),
		text: z.string(),
		/** Set when the notice should render as a system divider (compaction summary). */
		kind: z.enum(["compaction_summary"]).optional(),
	}),
	z.object({
		type: z.literal("turn.done"),
		finishReason: z.string().optional(),
		iterations: z.number().optional(),
		usage: UsageSchema.optional(),
		/** Context-window accounting from the runtime's last provider request, when available. */
		context: TurnContextSchema.optional(),
	}),
	z.object({
		type: z.literal("turn.error"),
		message: z.string(),
		recoverable: z.boolean().optional(),
	}),
	z.object({ type: z.literal("session.status"), status: z.string() }),
	z.object({ type: z.literal("session.ended"), reason: z.string().optional() }),
	/**
	 * Full queue snapshot for prompts queued/steered while a turn is running. The reducer
	 * replaces the pending-prompt list; the hub also emits this with `[]` when the queue drains.
	 */
	z.object({ type: z.literal("pending.prompts"), prompts: z.array(PendingPromptViewSchema) }),
	/**
	 * Full-message upsert used when a transcript is mirrored from persisted state rather than
	 * streamed delta-by-delta (e.g. sessions run by another Cline client such as the VS Code
	 * extension). The reducer replaces the message with the same `id` in place, or appends it.
	 */
	z.object({ type: z.literal("message.upsert"), message: ChatMessageSchema }),
	/**
	 * Team progress snapshot from Cline's agent teams (`team_progress`). `lifecycle` and `summary`
	 * are bounded JSON; the web only renders a one-line team banner.
	 */
	z.object({
		type: z.literal("team.progress"),
		teamName: z.string(),
		lifecycle: z.unknown(),
		summary: z.unknown(),
	}),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
