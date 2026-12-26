import type { MessageWithMetadata } from "@cline/core";
import type { ChatMessage, ToolEventView } from "@cline-remote/protocol";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PendingToolResult {
	toolUseId: string;
	text: string;
	isError: boolean;
}

/** Renders a `tool_result` payload (string or content-block array) as plain text. */
function toolResultText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((block) => {
				if (typeof block === "string") return block;
				if (isRecord(block)) {
					if (typeof block.text === "string") return block.text;
					if (typeof block.content === "string") return block.content;
				}
				return "";
			})
			.filter((part) => part.length > 0)
			.join("\n");
	}
	return "";
}

/** Reads a message timestamp from `ts` (canonical), `metadata.createdAt`, or a legacy `createdAt`. */
function readCreatedAt(message: MessageWithMetadata): number | undefined {
	if (typeof message.ts === "number") return message.ts;
	if (isRecord(message.metadata) && typeof message.metadata.createdAt === "number") {
		return message.metadata.createdAt;
	}
	const legacy = (message as { createdAt?: unknown }).createdAt;
	return typeof legacy === "number" ? legacy : undefined;
}

/**
 * Converts Cline's persisted transcript (`MessageWithMetadata[]`) into the UI's `ChatMessage[]`:
 *
 * - one `ChatMessage` per non-empty source message (`id` from message id, else `m_<index>`);
 * - `text` = concatenated `text` blocks; `reasoning` = `thinking` blocks joined with `\n\n`;
 * - `tool_use` blocks become `ToolEventView`s (initially `input-available`) and are paired with
 *   the matching `tool_result` block (`tool_use_id`), which may live in a following message;
 *   `is_error` results become `output-error` with the result text as `error`;
 * - roles other than `user`/`assistant` map to `meta`; unknown blocks are ignored;
 * - messages with no text, reasoning, or tool events are dropped;
 * - `createdAt` is copied when present.
 */
export function mapHistoryToChatMessages(messages: readonly MessageWithMetadata[]): ChatMessage[] {
	const toolEventsById = new Map<string, ToolEventView>();
	const pendingToolResults: PendingToolResult[] = [];
	const chatMessages: ChatMessage[] = [];

	messages.forEach((message, index) => {
		const textParts: string[] = [];
		const thinkingParts: string[] = [];
		const toolEvents: ToolEventView[] = [];

		const content: unknown = message.content;
		if (typeof content === "string") {
			if (content.length > 0) textParts.push(content);
		} else if (Array.isArray(content)) {
			for (const block of content) {
				if (!isRecord(block)) continue;
				switch (block.type) {
					case "text":
						if (typeof block.text === "string") textParts.push(block.text);
						break;
					case "thinking":
						if (typeof block.thinking === "string") thinkingParts.push(block.thinking);
						break;
					case "tool_use": {
						if (typeof block.id !== "string" || typeof block.name !== "string") break;
						const event: ToolEventView = {
							id: block.id,
							toolCallId: block.id,
							name: block.name,
							state: "input-available",
						};
						if (block.input !== undefined) event.input = block.input;
						toolEvents.push(event);
						toolEventsById.set(block.id, event);
						break;
					}
					case "tool_result": {
						if (typeof block.tool_use_id !== "string") break;
						pendingToolResults.push({
							toolUseId: block.tool_use_id,
							text: toolResultText(block.content),
							isError: block.is_error === true,
						});
						break;
					}
					default:
						// Unknown blocks (images, files, media, redacted thinking…) are ignored.
						break;
				}
			}
		}

		const text = textParts.join("");
		const reasoning = thinkingParts.join("\n\n");
		const sourceRole = (message as { role?: unknown }).role;
		const role: ChatMessage["role"] =
			sourceRole === "user" ? "user" : sourceRole === "assistant" ? "assistant" : "meta";

		if (text.length === 0 && reasoning.length === 0 && toolEvents.length === 0) return;

		const chatMessage: ChatMessage = {
			id: typeof message.id === "string" && message.id.length > 0 ? message.id : `m_${index}`,
			role,
			text,
		};
		if (reasoning.length > 0) chatMessage.reasoning = reasoning;
		if (toolEvents.length > 0) chatMessage.toolEvents = toolEvents;
		const createdAt = readCreatedAt(message);
		if (createdAt !== undefined) chatMessage.createdAt = createdAt;
		chatMessages.push(chatMessage);
	});

	// Pair results after the first pass so a `tool_result` in a following message (or a later
	// block of the same message) updates the originating `tool_use` event.
	for (const result of pendingToolResults) {
		const event = toolEventsById.get(result.toolUseId);
		if (!event) continue;
		event.output = result.text;
		if (result.isError) {
			event.state = "output-error";
			event.error = result.text;
		} else {
			event.state = "output-available";
		}
	}

	return chatMessages;
}
