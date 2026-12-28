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

/**
 * Extracts an inline image data URL from an image content block. Handles Cline's
 * `{ type: "image", data, mediaType }`, Anthropic-style `{ type: "image", source: { type:
 * "base64", media_type, data } }`, and OpenAI-style `{ type: "image_url", image_url: { url } }`.
 * Returns `undefined` for non-image or remote references.
 */
function imageDataUrl(block: Record<string, unknown>): string | undefined {
	if (typeof block.data === "string" && block.data.length > 0) {
		if (block.data.startsWith("data:image/")) return block.data;
		const mediaType =
			typeof block.mediaType === "string"
				? block.mediaType
				: typeof block.media_type === "string"
					? block.media_type
					: undefined;
		if (mediaType?.startsWith("image/")) {
			return `data:${mediaType};base64,${block.data}`;
		}
	}
	const source = block.source;
	if (isRecord(source)) {
		const mediaType =
			typeof source.media_type === "string"
				? source.media_type
				: typeof source.mediaType === "string"
					? source.mediaType
					: undefined;
		if (typeof source.data === "string" && source.data.length > 0) {
			if (source.data.startsWith("data:image/")) return source.data;
			if (mediaType?.startsWith("image/")) {
				return `data:${mediaType};base64,${source.data}`;
			}
		}
		if (typeof source.url === "string" && source.url.startsWith("data:image/")) return source.url;
	}
	const imageUrl = block.image_url;
	if (typeof imageUrl === "string" && imageUrl.startsWith("data:image/")) return imageUrl;
	if (
		isRecord(imageUrl) &&
		typeof imageUrl.url === "string" &&
		imageUrl.url.startsWith("data:image/")
	) {
		return imageUrl.url;
	}
	if (typeof block.url === "string" && block.url.startsWith("data:image/")) return block.url;
	return undefined;
}

function positiveRunCount(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
	if (isRecord(value)) {
		const runCount = value.runCount;
		if (typeof runCount === "number" && Number.isInteger(runCount) && runCount > 0) {
			return runCount;
		}
	}
	return undefined;
}

/**
 * Reads the checkpoint run a persisted message anchors. Cline stores it as `meta.checkpoint`
 * (the hub message shape); some transcripts carry the same object under `metadata.checkpoint` or
 * a bare `checkpoint` field. Returns `undefined` when the message has no checkpoint marker.
 */
function readCheckpointRunCount(message: MessageWithMetadata): number | undefined {
	const record = message as unknown as Record<string, unknown>;
	for (const key of ["meta", "metadata"]) {
		const container = record[key];
		if (!isRecord(container)) continue;
		const runCount = positiveRunCount(container.checkpoint);
		if (runCount !== undefined) return runCount;
	}
	return positiveRunCount(record.checkpoint);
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

/** Label for a persisted compaction summary message (`metadata.kind === "compaction_summary"`). */
function compactionSummaryLabel(metadata: Record<string, unknown>): string {
	const span = metadata.userRunSpan;
	if (typeof span === "number" && Number.isFinite(span) && span > 0) {
		const runs = Math.floor(span);
		return `Context compacted — ${runs} earlier ${runs === 1 ? "run" : "runs"} summarized`;
	}
	return "Context compacted — earlier messages summarized";
}

/**
 * Converts Cline's persisted transcript (`MessageWithMetadata[]`) into the UI's `ChatMessage[]`:
 *
 * - one `ChatMessage` per non-empty source message (`id` from message id, else `m_<index>`);
 * - `text` = concatenated `text` blocks; `reasoning` = `thinking` blocks joined with `\n\n`;
 * - `tool_use` blocks become `ToolEventView`s (initially `input-available`) and are paired with
 *   the matching `tool_result` block (`tool_use_id`), which may live in a following message;
 *   `is_error` results become `output-error` with the result text as `error`;
 * - `image`/`image_url` blocks become `images` data URLs (inline base64 only; remote links are
 *   dropped);
 * - roles other than `user`/`assistant` map to `meta`; unknown blocks are ignored;
 * - messages with no text, reasoning, tool events or images are dropped;
 * - `createdAt` is copied when present;
 * - `checkpointRunCount` is copied from `meta.checkpoint.runCount` (or `metadata.checkpoint`)
 *   when present.
 */
export function mapHistoryToChatMessages(messages: readonly MessageWithMetadata[]): ChatMessage[] {
	const toolEventsById = new Map<string, ToolEventView>();
	const pendingToolResults: PendingToolResult[] = [];
	const chatMessages: ChatMessage[] = [];

	messages.forEach((message, index) => {
		const metadata = isRecord(message.metadata) ? message.metadata : undefined;
		if (metadata?.kind === "compaction_summary") {
			const summaryMessage: ChatMessage = {
				id: typeof message.id === "string" && message.id.length > 0 ? message.id : `m_${index}`,
				role: "meta",
				text: compactionSummaryLabel(metadata),
				kind: "compaction_summary",
			};
			const summaryCreatedAt = readCreatedAt(message);
			if (summaryCreatedAt !== undefined) summaryMessage.createdAt = summaryCreatedAt;
			chatMessages.push(summaryMessage);
			return;
		}
		const textParts: string[] = [];
		const thinkingParts: string[] = [];
		const toolEvents: ToolEventView[] = [];
		const images: string[] = [];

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
					case "image":
					case "image_url": {
						const dataUrl = imageDataUrl(block);
						if (dataUrl !== undefined) images.push(dataUrl);
						break;
					}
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
						// Unknown blocks (files, media, redacted thinking…) are ignored.
						break;
				}
			}
		}

		const text = textParts.join("");
		const reasoning = thinkingParts.join("\n\n");
		const sourceRole = (message as { role?: unknown }).role;
		const role: ChatMessage["role"] =
			sourceRole === "user" ? "user" : sourceRole === "assistant" ? "assistant" : "meta";

		if (
			text.length === 0 &&
			reasoning.length === 0 &&
			toolEvents.length === 0 &&
			images.length === 0
		) {
			return;
		}

		const chatMessage: ChatMessage = {
			id: typeof message.id === "string" && message.id.length > 0 ? message.id : `m_${index}`,
			role,
			text,
		};
		if (reasoning.length > 0) chatMessage.reasoning = reasoning;
		if (toolEvents.length > 0) chatMessage.toolEvents = toolEvents;
		if (images.length > 0) chatMessage.images = images;
		const createdAt = readCreatedAt(message);
		if (createdAt !== undefined) chatMessage.createdAt = createdAt;
		const checkpointRunCount = readCheckpointRunCount(message);
		if (checkpointRunCount !== undefined) chatMessage.checkpointRunCount = checkpointRunCount;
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
