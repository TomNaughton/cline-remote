import type {
	ChatEvent,
	ChatMessage,
	PendingPromptView,
	ToolEventView,
	Usage,
} from "@cline-remote/protocol";

export interface ChatState {
	messages: ChatMessage[];
	streaming: boolean;
	/**
	 * True while stream content (deltas / tool events) is actively arriving for the current turn.
	 * `streaming === true && streamingContent !== true` means the model has not produced its next
	 * chunk yet (Cline-style "thinking" gap, also the whole mirrored turn of a VS Code session).
	 */
	streamingContent?: boolean;
	/** Prompts queued / steered while a turn is running (replaced by `pending.prompts`). */
	pendingPrompts: PendingPromptView[];
	statusLine?: string;
	lastUsage?: Usage;
	lastError?: string;
	/** Active agent-team progress banner state (set by `team.progress`, cleared on `turn.done`). */
	team?: ChatTeamState;
}

/** Slim team banner state derived from `team.progress` snapshots. */
export interface ChatTeamState {
	teamName?: string;
	summary?: unknown;
	lifecycle?: unknown;
	updatedAt: number;
}

const REDACTED_REASONING = "[reasoning redacted]";

export function emptyChatState(): ChatState {
	return { messages: [], streaming: false, streamingContent: false, pendingPrompts: [] };
}

function nextMessageId(state: ChatState, role: ChatMessage["role"]): string {
	return `local_${state.messages.length}_${role}`;
}

function newMessage(state: ChatState, role: ChatMessage["role"], text: string): ChatMessage {
	return { id: nextMessageId(state, role), role, text };
}

function appendMessage(state: ChatState, role: ChatMessage["role"], text: string): ChatMessage[] {
	return [...state.messages, newMessage(state, role, text)];
}

function trailingAssistant(state: ChatState): ChatMessage | undefined {
	const last = state.messages[state.messages.length - 1];
	return last?.role === "assistant" ? last : undefined;
}

/** Upserts a tool event (matched by `toolCallId`) on the trailing assistant message. */
function upsertToolEvent(
	state: ChatState,
	toolCallId: string,
	create: () => ToolEventView,
	patch: (tool: ToolEventView) => ToolEventView,
): ChatState {
	const last = trailingAssistant(state);
	if (!last) {
		const created: ChatMessage = {
			id: nextMessageId(state, "assistant"),
			role: "assistant",
			text: "",
			toolEvents: [create()],
		};
		return { ...state, messages: [...state.messages, created] };
	}
	const tools = last.toolEvents ?? [];
	const index = tools.findIndex((tool) => (tool.toolCallId ?? tool.id) === toolCallId);
	const existing = index >= 0 ? tools[index] : undefined;
	const nextTools = existing
		? [...tools.slice(0, index), patch(existing), ...tools.slice(index + 1)]
		: [...tools, create()];
	return {
		...state,
		messages: [...state.messages.slice(0, -1), { ...last, toolEvents: nextTools }],
	};
}

function mediaToText(media: unknown): string {
	if (typeof media === "string") return media;
	try {
		return JSON.stringify(media) ?? String(media);
	} catch {
		return String(media);
	}
}

/**
 * Pure chat state transition for one normalized {@link ChatEvent}.
 * Returns a new state; the input state and its messages are never mutated.
 */
export function applyChatEvent(state: ChatState, event: ChatEvent): ChatState {
	switch (event.type) {
		case "assistant.delta": {
			const last = state.streaming ? trailingAssistant(state) : undefined;
			if (last) {
				return {
					...state,
					streaming: true,
					streamingContent: true,
					messages: [...state.messages.slice(0, -1), { ...last, text: last.text + event.text }],
				};
			}
			return {
				...state,
				streaming: true,
				streamingContent: true,
				messages: appendMessage(state, "assistant", event.text),
			};
		}

		case "reasoning.delta": {
			const chunk = event.redacted ? REDACTED_REASONING : event.text;
			const last = state.streaming ? trailingAssistant(state) : undefined;
			if (last) {
				return {
					...state,
					streaming: true,
					streamingContent: true,
					messages: [
						...state.messages.slice(0, -1),
						{ ...last, reasoning: `${last.reasoning ?? ""}${chunk}` },
					],
				};
			}
			const created: ChatMessage = {
				id: nextMessageId(state, "assistant"),
				role: "assistant",
				text: "",
				reasoning: chunk,
			};
			return {
				...state,
				streaming: true,
				streamingContent: true,
				messages: [...state.messages, created],
			};
		}

		case "tool.started": {
			const fields = {
				name: event.toolName,
				state: "input-available" as const,
				...(event.input !== undefined ? { input: event.input } : {}),
				...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
				...(event.teamRole !== undefined ? { teamRole: event.teamRole } : {}),
			};
			return {
				...upsertToolEvent(
					state,
					event.toolCallId,
					() => ({ id: event.toolCallId, toolCallId: event.toolCallId, ...fields }),
					(existing) => ({ ...existing, ...fields }),
				),
				streamingContent: true,
			};
		}

		case "tool.updated": {
			const fields = {
				...(event.output !== undefined ? { output: event.output } : {}),
				...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
				...(event.teamRole !== undefined ? { teamRole: event.teamRole } : {}),
			};
			return {
				...upsertToolEvent(
					state,
					event.toolCallId,
					() => ({
						id: event.toolCallId,
						toolCallId: event.toolCallId,
						name: event.toolName,
						state: "input-available",
						...fields,
					}),
					(existing) => ({ ...existing, ...fields }),
				),
				streamingContent: true,
			};
		}

		case "tool.completed": {
			const fields: Pick<ToolEventView, "state"> &
				Partial<Pick<ToolEventView, "output" | "error" | "agentId" | "teamRole">> = {
				state: event.status === "failed" ? "output-error" : "output-available",
				...(event.output !== undefined ? { output: event.output } : {}),
				...(event.error !== undefined ? { error: event.error } : {}),
				...(event.agentId !== undefined ? { agentId: event.agentId } : {}),
				...(event.teamRole !== undefined ? { teamRole: event.teamRole } : {}),
			};
			return {
				...upsertToolEvent(
					state,
					event.toolCallId,
					() => ({
						id: event.toolCallId,
						toolCallId: event.toolCallId,
						name: event.toolName,
						...fields,
					}),
					(existing) => ({ ...existing, ...fields }),
				),
				streamingContent: true,
			};
		}

		case "media":
			return {
				...state,
				streamingContent: true,
				messages: appendMessage(state, "meta", mediaToText(event.media)),
			};

		case "notice":
			if (event.kind === "compaction_summary") {
				// Compaction dividers live in the transcript (like checkpoint markers), not the status line.
				return {
					...state,
					messages: [
						...state.messages,
						{
							id: nextMessageId(state, "meta"),
							role: "meta",
							text: event.text,
							kind: "compaction_summary",
						},
					],
				};
			}
			return { ...state, statusLine: event.text };

		case "turn.done":
			return {
				...state,
				streaming: false,
				streamingContent: false,
				statusLine: undefined,
				team: undefined,
				...(event.usage !== undefined ? { lastUsage: event.usage } : {}),
			};

		case "turn.error":
			if (event.recoverable) {
				return {
					...state,
					streamingContent: false,
					messages: appendMessage(state, "meta", event.message),
				};
			}
			return { ...state, streaming: false, streamingContent: false, lastError: event.message };

		case "session.status":
			return {
				...state,
				statusLine: event.status,
				streaming: event.status === "running",
				streamingContent: false,
			};

		case "session.ended":
			return { ...state, streaming: false, streamingContent: false };

		case "pending.prompts":
			return { ...state, pendingPrompts: event.prompts };

		case "team.progress":
			return {
				...state,
				team: {
					teamName: event.teamName,
					summary: event.summary,
					lifecycle: event.lifecycle,
					updatedAt: Date.now(),
				},
			};

		case "message.upsert": {
			// A settled, complete message from the transcript mirror: content is not streaming
			// (the turn keeps its `streaming` flag until a session.status event flips it).
			const incoming = event.message;
			const index = state.messages.findIndex((message) => message.id === incoming.id);
			if (index >= 0) {
				return {
					...state,
					streamingContent: false,
					messages: [
						...state.messages.slice(0, index),
						incoming,
						...state.messages.slice(index + 1),
					],
				};
			}
			// A submitted queued prompt arrives as a user message: replace the matching optimistic
			// local echo (same text, most recent first) instead of duplicating it.
			if (incoming.role === "user") {
				const optimisticIndex = state.messages.findLastIndex(
					(message) =>
						message.role === "user" &&
						message.id.startsWith("local_") &&
						message.text === incoming.text,
				);
				if (optimisticIndex >= 0) {
					return {
						...state,
						streamingContent: false,
						messages: [
							...state.messages.slice(0, optimisticIndex),
							incoming,
							...state.messages.slice(optimisticIndex + 1),
						],
					};
				}
			}
			return { ...state, streamingContent: false, messages: [...state.messages, incoming] };
		}

		default: {
			const _exhaustive: never = event;
			return state;
		}
	}
}

/** Builds a chat state from hydrated session messages (a copy; input is not mutated). */
export function hydrate(messages: ChatMessage[]): ChatState {
	return {
		messages: messages.map((message) => ({
			...message,
			...(message.toolEvents !== undefined
				? { toolEvents: message.toolEvents.map((tool) => ({ ...tool })) }
				: {}),
		})),
		streaming: false,
		streamingContent: false,
		pendingPrompts: [],
	};
}
