import { z } from "zod";

export const UsageSchema = z.object({
	inputTokens: z.number().optional(),
	outputTokens: z.number().optional(),
	cacheReadTokens: z.number().optional(),
	cacheWriteTokens: z.number().optional(),
	totalCost: z.number().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const ToolEventViewSchema = z.object({
	id: z.string(),
	toolCallId: z.string().optional(),
	name: z.string(),
	state: z.enum(["input-available", "output-available", "output-error"]),
	input: z.unknown().optional(),
	output: z.unknown().optional(),
	error: z.string().optional(),
});
export type ToolEventView = z.infer<typeof ToolEventViewSchema>;

export const ChatMessageSchema = z.object({
	id: z.string(),
	role: z.enum(["user", "assistant", "meta", "error"]),
	text: z.string(),
	reasoning: z.string().optional(),
	toolEvents: z.array(ToolEventViewSchema).optional(),
	createdAt: z.number().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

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
	}),
	z.object({
		type: z.literal("tool.updated"),
		toolCallId: z.string(),
		toolName: z.string(),
		output: z.unknown().optional(),
	}),
	z.object({
		type: z.literal("tool.completed"),
		toolCallId: z.string(),
		toolName: z.string(),
		status: z.enum(["completed", "failed"]),
		output: z.unknown().optional(),
		error: z.string().optional(),
	}),
	z.object({ type: z.literal("media"), media: z.unknown() }),
	z.object({ type: z.literal("notice"), text: z.string() }),
	z.object({
		type: z.literal("turn.done"),
		finishReason: z.string().optional(),
		iterations: z.number().optional(),
		usage: UsageSchema.optional(),
	}),
	z.object({
		type: z.literal("turn.error"),
		message: z.string(),
		recoverable: z.boolean().optional(),
	}),
	z.object({ type: z.literal("session.status"), status: z.string() }),
	z.object({ type: z.literal("session.ended"), reason: z.string().optional() }),
	/**
	 * Full-message upsert used when a transcript is mirrored from persisted state rather than
	 * streamed delta-by-delta (e.g. sessions run by another Cline client such as the VS Code
	 * extension). The reducer replaces the message with the same `id` in place, or appends it.
	 */
	z.object({ type: z.literal("message.upsert"), message: ChatMessageSchema }),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
