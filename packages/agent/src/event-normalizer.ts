import type { AgentEvent, CoreSessionEvent } from "@cline/core";
import type { ChatEvent, Usage } from "@cline-remote/protocol";
import type { NormalizedSessionEvent } from "./runtime.js";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extracts displayable text from a chunk: string, `{ text }`, or a content-block array. */
function extractChunkText(chunk: unknown): string {
	if (typeof chunk === "string") return chunk;
	if (Array.isArray(chunk)) {
		let text = "";
		for (const block of chunk) {
			if (typeof block === "string") {
				text += block;
				continue;
			}
			if (isRecord(block) && typeof block.text === "string") text += block.text;
		}
		return text;
	}
	if (isRecord(chunk) && typeof chunk.text === "string") return chunk.text;
	return "";
}

function mapUsage(usage: {
	inputTokens?: number;
	outputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	totalCost?: number;
}): Usage {
	const mapped: Usage = {};
	if (usage.inputTokens !== undefined) mapped.inputTokens = usage.inputTokens;
	if (usage.outputTokens !== undefined) mapped.outputTokens = usage.outputTokens;
	if (usage.cacheReadTokens !== undefined) mapped.cacheReadTokens = usage.cacheReadTokens;
	if (usage.cacheWriteTokens !== undefined) mapped.cacheWriteTokens = usage.cacheWriteTokens;
	if (usage.totalCost !== undefined) mapped.totalCost = usage.totalCost;
	return mapped;
}

/**
 * Normalizes one `CoreSessionEvent` from Cline's hub runtime into the single chat event
 * vocabulary streamed to browsers. Returns `null` for events that carry nothing displayable.
 */
export function normalizeCoreSessionEvent(event: CoreSessionEvent): NormalizedSessionEvent | null {
	switch (event.type) {
		case "chunk": {
			const text = extractChunkText(event.payload.chunk);
			if (text.length === 0) return null;
			return { sessionId: event.payload.sessionId, event: { type: "assistant.delta", text } };
		}
		case "agent_event": {
			if (event.payload.teamRole === "teammate") return null;
			const [first] = normalizeAgentEvent(event.payload.event);
			if (!first) return null;
			return { sessionId: event.payload.sessionId, event: first };
		}
		case "status":
			return {
				sessionId: event.payload.sessionId,
				event: { type: "session.status", status: event.payload.status },
			};
		case "ended":
			return {
				sessionId: event.payload.sessionId,
				event: { type: "session.ended", reason: event.payload.reason },
			};
		default:
			return null;
	}
}

/**
 * Normalizes one `AgentEvent` into 0..N chat events. Every mapped event currently yields at most
 * one chat event; unmapped event kinds (iterations, usage totals) yield an empty array.
 */
export function normalizeAgentEvent(event: AgentEvent): ChatEvent[] {
	switch (event.type) {
		case "content_start": {
			switch (event.contentType) {
				case "text": {
					if (!event.text) return [];
					return [{ type: "assistant.delta", text: event.text }];
				}
				case "reasoning": {
					const chatEvent: ChatEvent = {
						type: "reasoning.delta",
						text: event.reasoning ?? event.text ?? "",
					};
					if (event.redacted !== undefined) chatEvent.redacted = event.redacted;
					return [chatEvent];
				}
				case "tool": {
					if (!event.toolCallId || !event.toolName) return [];
					return [
						{
							type: "tool.started",
							toolCallId: event.toolCallId,
							toolName: event.toolName,
							input: event.input,
						},
					];
				}
				default:
					return [];
			}
		}
		case "content_update": {
			if (!event.toolCallId || !event.toolName) return [];
			return [
				{
					type: "tool.updated",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					output: event.update,
				},
			];
		}
		case "content_end": {
			if (event.contentType === "tool") {
				if (!event.toolCallId || !event.toolName) return [];
				const chatEvent: ChatEvent = {
					type: "tool.completed",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					status: event.error ? "failed" : "completed",
				};
				if (event.output !== undefined) chatEvent.output = event.output;
				if (event.error !== undefined) chatEvent.error = event.error;
				return [chatEvent];
			}
			if (event.contentType === "media") {
				if (event.media === undefined) return [];
				return [{ type: "media", media: event.media }];
			}
			return [];
		}
		case "notice":
			return [{ type: "notice", text: event.message }];
		case "done": {
			const chatEvent: ChatEvent = {
				type: "turn.done",
				finishReason: event.reason,
				iterations: event.iterations,
			};
			if (event.usage) chatEvent.usage = mapUsage(event.usage);
			return [chatEvent];
		}
		case "error": {
			const message = event.error instanceof Error ? event.error.message : String(event.error);
			return [{ type: "turn.error", message, recoverable: event.recoverable }];
		}
		default:
			return [];
	}
}
