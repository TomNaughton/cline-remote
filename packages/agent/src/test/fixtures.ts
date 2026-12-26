import type { MessageWithMetadata, ToolApprovalRequest } from "@cline/core";

/** Plain user + assistant text messages with timestamps. */
export const plainTextHistory: MessageWithMetadata[] = [
	{ id: "u1", role: "user", content: "Hello", ts: 1_000 },
	{ id: "a1", role: "assistant", content: [{ type: "text", text: "Hi there" }], ts: 2_000 },
];

/** One assistant message with two thinking blocks followed by a text block. */
export const reasoningHistory: MessageWithMetadata[] = [
	{
		id: "a1",
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "First thought" },
			{ type: "thinking", thinking: "Second thought" },
			{ type: "text", text: "Answer" },
		],
	},
];

/** A tool call whose `tool_result` success lives in the following user message. */
export const toolSuccessHistory: MessageWithMetadata[] = [
	{ id: "u1", role: "user", content: "Read a.ts" },
	{
		id: "a1",
		role: "assistant",
		content: [{ type: "tool_use", id: "call_1", name: "read_file", input: { path: "a.ts" } }],
	},
	{
		id: "u2",
		role: "user",
		content: [
			{ type: "tool_result", tool_use_id: "call_1", name: "read_file", content: "file body" },
		],
	},
	{ id: "a2", role: "assistant", content: [{ type: "text", text: "Done" }] },
];

/** A tool call whose `tool_result` is an error. */
export const toolErrorHistory: MessageWithMetadata[] = [
	{
		id: "a1",
		role: "assistant",
		content: [{ type: "tool_use", id: "call_2", name: "run_command", input: { command: "false" } }],
	},
	{
		id: "u2",
		role: "user",
		content: [
			{
				type: "tool_result",
				tool_use_id: "call_2",
				name: "run_command",
				content: "command failed",
				is_error: true,
			},
		],
	},
];

/** A tool call with no matching `tool_result`. */
export const unmatchedToolUseHistory: MessageWithMetadata[] = [
	{
		id: "a1",
		role: "assistant",
		content: [
			{ type: "tool_use", id: "call_3", name: "write_file", input: { path: "b.ts", content: "x" } },
		],
	},
];

/** A non-user/assistant role, mixed with unknown blocks that must be ignored. */
export const unknownBlocksHistory = [
	{
		id: "sys-1",
		role: "system",
		content: [
			{ type: "mystery", payload: 1 },
			{ type: "text", text: "System note" },
			{ type: "redacted_thinking", data: "secret" },
		],
	},
] as unknown as MessageWithMetadata[];

/** Messages without ids resolve to `m_<index>`; empty messages are dropped. */
export const idFallbackHistory = [
	{ role: "user", content: "first" },
	{ id: "u2", role: "user", content: "second" },
] as unknown as MessageWithMetadata[];

/** An empty assistant message followed by a kept message. */
export const emptyHistory = [
	{ role: "assistant", content: [] },
	{ id: "a2", role: "assistant", content: [{ type: "text", text: "kept" }] },
] as unknown as MessageWithMetadata[];

export function makeApprovalRequest(
	overrides: Partial<ToolApprovalRequest> = {},
): ToolApprovalRequest {
	return {
		sessionId: "session-1",
		agentId: "agent-1",
		conversationId: "conversation-1",
		iteration: 2,
		toolCallId: "tool-call-1",
		toolName: "read_file",
		input: { path: "src/index.ts" },
		policy: { enabled: true, autoApprove: false },
		...overrides,
	};
}
