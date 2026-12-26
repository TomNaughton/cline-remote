import type { MessageWithMetadata } from "@cline/core";
import { describe, expect, it } from "vitest";
import {
	emptyHistory,
	idFallbackHistory,
	plainTextHistory,
	reasoningHistory,
	toolErrorHistory,
	toolSuccessHistory,
	unknownBlocksHistory,
	unmatchedToolUseHistory,
} from "./test/fixtures.js";
import { mapHistoryToChatMessages } from "./transcript.js";

describe("mapHistoryToChatMessages", () => {
	it("maps plain text messages and copies timestamps", () => {
		expect(mapHistoryToChatMessages(plainTextHistory)).toEqual([
			{ id: "u1", role: "user", text: "Hello", createdAt: 1_000 },
			{ id: "a1", role: "assistant", text: "Hi there", createdAt: 2_000 },
		]);
	});

	it("joins thinking blocks with blank lines and keeps reasoning out of text", () => {
		expect(mapHistoryToChatMessages(reasoningHistory)).toEqual([
			{
				id: "a1",
				role: "assistant",
				text: "Answer",
				reasoning: "First thought\n\nSecond thought",
			},
		]);
	});

	it("pairs tool_use with a following tool_result and drops result-only messages", () => {
		expect(mapHistoryToChatMessages(toolSuccessHistory)).toEqual([
			{ id: "u1", role: "user", text: "Read a.ts" },
			{
				id: "a1",
				role: "assistant",
				text: "",
				toolEvents: [
					{
						id: "call_1",
						toolCallId: "call_1",
						name: "read_file",
						state: "output-available",
						input: { path: "a.ts" },
						output: "file body",
					},
				],
			},
			{ id: "a2", role: "assistant", text: "Done" },
		]);
	});

	it("marks failed tool results as output-error with the error text", () => {
		expect(mapHistoryToChatMessages(toolErrorHistory)).toEqual([
			{
				id: "a1",
				role: "assistant",
				text: "",
				toolEvents: [
					{
						id: "call_2",
						toolCallId: "call_2",
						name: "run_command",
						state: "output-error",
						input: { command: "false" },
						output: "command failed",
						error: "command failed",
					},
				],
			},
		]);
	});

	it("leaves unmatched tool_use blocks as input-available", () => {
		expect(mapHistoryToChatMessages(unmatchedToolUseHistory)).toEqual([
			{
				id: "a1",
				role: "assistant",
				text: "",
				toolEvents: [
					{
						id: "call_3",
						toolCallId: "call_3",
						name: "write_file",
						state: "input-available",
						input: { path: "b.ts", content: "x" },
					},
				],
			},
		]);
	});

	it("pairs tool_result blocks inside the same message and joins block contents", () => {
		const history: MessageWithMetadata[] = [
			{
				id: "a1",
				role: "assistant",
				content: [
					{ type: "tool_use", id: "call_9", name: "echo", input: {} },
					{
						type: "tool_result",
						tool_use_id: "call_9",
						name: "echo",
						content: [
							{ type: "text", text: "line1" },
							{ type: "text", text: "line2" },
						],
					},
				],
			},
		];
		expect(mapHistoryToChatMessages(history)).toEqual([
			{
				id: "a1",
				role: "assistant",
				text: "",
				toolEvents: [
					{
						id: "call_9",
						toolCallId: "call_9",
						name: "echo",
						state: "output-available",
						input: {},
						output: "line1\nline2",
					},
				],
			},
		]);
	});

	it("ignores unknown blocks and maps unknown roles to meta", () => {
		expect(mapHistoryToChatMessages(unknownBlocksHistory)).toEqual([
			{ id: "sys-1", role: "meta", text: "System note" },
		]);
	});

	it("drops empty messages and falls back to m_<index> ids", () => {
		expect(mapHistoryToChatMessages(idFallbackHistory)).toEqual([
			{ id: "m_0", role: "user", text: "first" },
			{ id: "u2", role: "user", text: "second" },
		]);
		expect(mapHistoryToChatMessages(emptyHistory)).toEqual([
			{ id: "a2", role: "assistant", text: "kept" },
		]);
	});
});
