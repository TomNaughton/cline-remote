import type { AgentEvent, CoreSessionEvent } from "@cline/core";
import type { ChatEvent, ChatMessage, PendingPromptView, Usage } from "@cline-remote/protocol";
import type { NormalizedSessionEvent } from "./runtime.js";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Maps one Cline `SessionPendingPrompt` (from `pending_prompts` / `pending_prompt_submitted` /
 * `cline.pendingPrompts.*`) onto the protocol `PendingPromptView`. Accepts both core's `id` and
 * the already-mapped `promptId` so the mapping is idempotent.
 */
export function mapPendingPrompt(raw: unknown): PendingPromptView | undefined {
	if (!isRecord(raw)) return undefined;
	const promptId =
		typeof raw.id === "string" ? raw.id : typeof raw.promptId === "string" ? raw.promptId : "";
	if (promptId.length === 0) return undefined;
	const view: PendingPromptView = {
		promptId,
		prompt: typeof raw.prompt === "string" ? raw.prompt : "",
	};
	if (raw.mode === "act" || raw.mode === "plan") view.mode = raw.mode;
	if (raw.delivery === "queue" || raw.delivery === "steer") view.delivery = raw.delivery;
	if (typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)) {
		view.createdAt = raw.createdAt;
	}
	return view;
}

/** Maps a list of pending-prompt records, dropping malformed entries. */
export function mapPendingPrompts(raw: unknown): PendingPromptView[] {
	if (!Array.isArray(raw)) return [];
	const views: PendingPromptView[] = [];
	for (const item of raw) {
		const view = mapPendingPrompt(item);
		if (view !== undefined) views.push(view);
	}
	return views;
}

/** Max serialized size kept for a team progress payload (the web only renders a banner). */
const MAX_TEAM_PROGRESS_JSON_CHARS = 32_000;

/**
 * Bounds an arbitrary JSON value from a `team_progress` payload so a runaway team summary cannot
 * grow a chat frame without limit. Small payloads round-trip unchanged; oversized ones become a
 * `{ truncated: true, excerpt }` object.
 */
export function boundTeamJson(value: unknown): unknown {
	if (value === undefined) return undefined;
	try {
		const json = JSON.stringify(value);
		if (json === undefined) return undefined;
		if (json.length <= MAX_TEAM_PROGRESS_JSON_CHARS) return JSON.parse(json);
		return { truncated: true, excerpt: json.slice(0, MAX_TEAM_PROGRESS_JSON_CHARS) };
	} catch {
		return undefined;
	}
}

/** Copies Cline's per-agent identity onto a normalized tool event. */
function attachToolAgentIdentity(
	event: ChatEvent,
	teamAgentId: string | undefined,
	teamRole: "lead" | "teammate" | undefined,
): ChatEvent {
	if (
		event.type !== "tool.started" &&
		event.type !== "tool.updated" &&
		event.type !== "tool.completed"
	) {
		return event;
	}
	const next = { ...event };
	if (teamAgentId !== undefined) next.agentId = teamAgentId;
	if (teamRole !== undefined) next.teamRole = teamRole;
	return next;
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
			const [first] = normalizeAgentEvent(event.payload.event);
			if (!first) return null;
			const isToolEvent =
				first.type === "tool.started" ||
				first.type === "tool.updated" ||
				first.type === "tool.completed";
			// Teammate text/reasoning would interleave with the lead transcript; only their tool
			// calls are surfaced (grouped by agent in the web chat view).
			if (event.payload.teamRole === "teammate" && !isToolEvent) return null;
			const withAgent = attachToolAgentIdentity(
				first,
				typeof event.payload.teamAgentId === "string" ? event.payload.teamAgentId : undefined,
				event.payload.teamRole,
			);
			return { sessionId: event.payload.sessionId, event: withAgent };
		}
		case "team_progress":
			return {
				sessionId: event.payload.sessionId,
				event: {
					type: "team.progress",
					teamName: event.payload.teamName,
					lifecycle: boundTeamJson(event.payload.lifecycle),
					summary: boundTeamJson(event.payload.summary),
				},
			};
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
		case "pending_prompts":
			return {
				sessionId: event.payload.sessionId,
				event: {
					type: "pending.prompts",
					prompts: mapPendingPrompts(event.payload.prompts),
				},
			};
		case "pending_prompt_submitted": {
			// A queued prompt was handed to the model: surface it as a user message through the
			// existing full-message path (the reducer dedupes against any optimistic echo).
			const payload = event.payload;
			const message: ChatMessage = {
				id: `pending-${payload.id}`,
				role: "user",
				text: payload.prompt,
				createdAt: Date.now(),
			};
			if (payload.userImages !== undefined && payload.userImages.length > 0) {
				message.images = payload.userImages;
			}
			return { sessionId: payload.sessionId, event: { type: "message.upsert", message } };
		}
		default:
			return null;
	}
}

function nonNegativeNumber(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
	return value;
}

/**
 * Maps Cline's compaction-completed status notice (`reason: auto_compaction | manual_compaction`,
 * `metadata.phase: "completed"`) to a system-divider label, or `undefined` for other notices.
 */
function compactionNoticeText(event: Extract<AgentEvent, { type: "notice" }>): string | undefined {
	const metadata = isRecord(event.metadata) ? event.metadata : undefined;
	if (metadata?.phase !== "completed") return undefined;
	const reason =
		typeof event.reason === "string"
			? event.reason
			: typeof metadata.reason === "string"
				? metadata.reason
				: undefined;
	if (
		reason !== "auto_compaction" &&
		reason !== "manual_compaction" &&
		reason !== "overflow_recovery_compaction"
	) {
		return undefined;
	}
	const before = nonNegativeNumber(metadata.messagesBefore);
	const after = nonNegativeNumber(metadata.messagesAfter);
	const summarized =
		before !== undefined && after !== undefined ? Math.max(0, before - after) : undefined;
	if (summarized === undefined) return "Context compacted";
	return `Context compacted — ${summarized} ${summarized === 1 ? "message" : "messages"} summarized`;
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
		case "notice": {
			const compactionText = compactionNoticeText(event);
			if (compactionText !== undefined) {
				return [{ type: "notice", text: compactionText, kind: "compaction_summary" }];
			}
			return [{ type: "notice", text: event.message }];
		}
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
