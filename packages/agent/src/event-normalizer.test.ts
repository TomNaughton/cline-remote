import type { AgentEvent, CoreSessionEvent } from "@cline/core";
import { describe, expect, it } from "vitest";
import { normalizeAgentEvent, normalizeCoreSessionEvent } from "./event-normalizer.js";

type ContentEndEvent = Extract<AgentEvent, { type: "content_end" }>;

describe("normalizeCoreSessionEvent", () => {
	it("maps string chunks to assistant.delta with the session id", () => {
		const event: CoreSessionEvent = {
			type: "chunk",
			payload: { sessionId: "s1", stream: "agent", chunk: "hello", ts: 1 },
		};
		expect(normalizeCoreSessionEvent(event)).toEqual({
			sessionId: "s1",
			event: { type: "assistant.delta", text: "hello" },
		});
	});

	it("extracts text from { text } chunks and content-block arrays", () => {
		const objectChunk = {
			type: "chunk",
			payload: { sessionId: "s1", stream: "agent", chunk: { text: "obj" }, ts: 1 },
		} as unknown as CoreSessionEvent;
		expect(normalizeCoreSessionEvent(objectChunk)).toEqual({
			sessionId: "s1",
			event: { type: "assistant.delta", text: "obj" },
		});

		const blocksChunk = {
			type: "chunk",
			payload: {
				sessionId: "s1",
				stream: "agent",
				chunk: [
					{ type: "text", text: "a" },
					{ type: "text", text: "b" },
				],
				ts: 1,
			},
		} as unknown as CoreSessionEvent;
		expect(normalizeCoreSessionEvent(blocksChunk)).toEqual({
			sessionId: "s1",
			event: { type: "assistant.delta", text: "ab" },
		});
	});

	it("drops empty and non-text chunks", () => {
		const empty: CoreSessionEvent = {
			type: "chunk",
			payload: { sessionId: "s1", stream: "stdout", chunk: "", ts: 1 },
		};
		expect(normalizeCoreSessionEvent(empty)).toBeNull();

		const jsonChunk = {
			type: "chunk",
			payload: { sessionId: "s1", stream: "agent", chunk: { foo: "bar" }, ts: 1 },
		} as unknown as CoreSessionEvent;
		expect(normalizeCoreSessionEvent(jsonChunk)).toBeNull();
	});

	it("maps status and ended events", () => {
		const status: CoreSessionEvent = {
			type: "status",
			payload: { sessionId: "s1", status: "running" },
		};
		expect(normalizeCoreSessionEvent(status)).toEqual({
			sessionId: "s1",
			event: { type: "session.status", status: "running" },
		});

		const ended: CoreSessionEvent = {
			type: "ended",
			payload: { sessionId: "s1", reason: "completed", ts: 5 },
		};
		expect(normalizeCoreSessionEvent(ended)).toEqual({
			sessionId: "s1",
			event: { type: "session.ended", reason: "completed" },
		});
	});

	it("expands lead agent_event payloads and drops teammate payloads", () => {
		const lead: CoreSessionEvent = {
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: { type: "content_start", contentType: "text", text: "hi" },
				teamRole: "lead",
				teamAgentId: "lead",
			},
		};
		expect(normalizeCoreSessionEvent(lead)).toEqual({
			sessionId: "s1",
			event: { type: "assistant.delta", text: "hi" },
		});

		const teammate: CoreSessionEvent = {
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: { type: "content_start", contentType: "text", text: "hi" },
				teamRole: "teammate",
			},
		};
		expect(normalizeCoreSessionEvent(teammate)).toBeNull();
	});

	it("returns null for unmapped core events and unexpandable agent events", () => {
		const iteration: CoreSessionEvent = {
			type: "agent_event",
			payload: { sessionId: "s1", event: { type: "iteration_start", iteration: 1 } },
		};
		expect(normalizeCoreSessionEvent(iteration)).toBeNull();

		const hook: CoreSessionEvent = {
			type: "hook",
			payload: { sessionId: "s1", hookEventName: "tool_call" },
		};
		expect(normalizeCoreSessionEvent(hook)).toBeNull();

		const pending: CoreSessionEvent = {
			type: "pending_prompts",
			payload: { sessionId: "s1", prompts: [] },
		};
		expect(normalizeCoreSessionEvent(pending)).toBeNull();
	});
});

describe("normalizeAgentEvent", () => {
	it("maps text content_start events carrying text", () => {
		expect(
			normalizeAgentEvent({ type: "content_start", contentType: "text", text: "Hello" }),
		).toEqual([{ type: "assistant.delta", text: "Hello" }]);
	});

	it("drops text content_start events without text", () => {
		expect(normalizeAgentEvent({ type: "content_start", contentType: "text" })).toEqual([]);
		expect(normalizeAgentEvent({ type: "content_start", contentType: "text", text: "" })).toEqual(
			[],
		);
	});

	it("maps reasoning content_start events including the redacted flag", () => {
		expect(
			normalizeAgentEvent({
				type: "content_start",
				contentType: "reasoning",
				reasoning: "thinking",
				redacted: true,
			}),
		).toEqual([{ type: "reasoning.delta", text: "thinking", redacted: true }]);
		expect(
			normalizeAgentEvent({ type: "content_start", contentType: "reasoning", text: "fallback" }),
		).toEqual([{ type: "reasoning.delta", text: "fallback" }]);
		expect(normalizeAgentEvent({ type: "content_start", contentType: "reasoning" })).toEqual([
			{ type: "reasoning.delta", text: "" },
		]);
	});

	it("maps tool content_start events to tool.started", () => {
		expect(
			normalizeAgentEvent({
				type: "content_start",
				contentType: "tool",
				toolCallId: "t1",
				toolName: "read_file",
				input: { path: "a.ts" },
			}),
		).toEqual([
			{
				type: "tool.started",
				toolCallId: "t1",
				toolName: "read_file",
				input: { path: "a.ts" },
			},
		]);
		expect(
			normalizeAgentEvent({ type: "content_start", contentType: "tool", toolName: "read_file" }),
		).toEqual([]);
	});

	it("maps tool updates to tool.updated", () => {
		expect(
			normalizeAgentEvent({
				type: "content_update",
				contentType: "tool",
				toolCallId: "t1",
				toolName: "read_file",
				update: { partial: "x" },
			}),
		).toEqual([
			{
				type: "tool.updated",
				toolCallId: "t1",
				toolName: "read_file",
				output: { partial: "x" },
			},
		]);
		expect(
			normalizeAgentEvent({ type: "content_update", contentType: "tool", update: "x" }),
		).toEqual([]);
	});

	it("maps tool completion to completed or failed", () => {
		expect(
			normalizeAgentEvent({
				type: "content_end",
				contentType: "tool",
				toolCallId: "t1",
				toolName: "read_file",
				output: "contents",
			}),
		).toEqual([
			{
				type: "tool.completed",
				toolCallId: "t1",
				toolName: "read_file",
				status: "completed",
				output: "contents",
			},
		]);
		expect(
			normalizeAgentEvent({
				type: "content_end",
				contentType: "tool",
				toolCallId: "t1",
				toolName: "run_command",
				error: "boom",
			}),
		).toEqual([
			{
				type: "tool.completed",
				toolCallId: "t1",
				toolName: "run_command",
				status: "failed",
				error: "boom",
			},
		]);
		expect(
			normalizeAgentEvent({ type: "content_end", contentType: "tool", toolCallId: "t1" }),
		).toEqual([]);
	});

	it("maps media content_end and ignores text/reasoning content_end", () => {
		const media = { id: "m1", kind: "image" } as unknown as NonNullable<ContentEndEvent["media"]>;
		expect(normalizeAgentEvent({ type: "content_end", contentType: "media", media })).toEqual([
			{ type: "media", media },
		]);
		expect(normalizeAgentEvent({ type: "content_end", contentType: "media" })).toEqual([]);
		expect(normalizeAgentEvent({ type: "content_end", contentType: "text", text: "done" })).toEqual(
			[],
		);
		expect(
			normalizeAgentEvent({ type: "content_end", contentType: "reasoning", reasoning: "r" }),
		).toEqual([]);
	});

	it("maps notices to notice events", () => {
		expect(
			normalizeAgentEvent({ type: "notice", noticeType: "status", message: "Heads up" }),
		).toEqual([{ type: "notice", text: "Heads up" }]);
	});

	it("maps done events with and without usage", () => {
		expect(
			normalizeAgentEvent({
				type: "done",
				reason: "completed",
				text: "all done",
				iterations: 3,
				usage: {
					inputTokens: 100,
					outputTokens: 20,
					cacheReadTokens: 10,
					cacheWriteTokens: 5,
					totalCost: 0.25,
				},
			}),
		).toEqual([
			{
				type: "turn.done",
				finishReason: "completed",
				iterations: 3,
				usage: {
					inputTokens: 100,
					outputTokens: 20,
					cacheReadTokens: 10,
					cacheWriteTokens: 5,
					totalCost: 0.25,
				},
			},
		]);
		expect(
			normalizeAgentEvent({ type: "done", reason: "aborted", text: "", iterations: 1 }),
		).toEqual([{ type: "turn.done", finishReason: "aborted", iterations: 1 }]);
	});

	it("maps error events with the recoverable flag", () => {
		expect(
			normalizeAgentEvent({
				type: "error",
				error: new Error("Boom"),
				recoverable: true,
				iteration: 2,
			}),
		).toEqual([{ type: "turn.error", message: "Boom", recoverable: true }]);
		expect(
			normalizeAgentEvent({
				type: "error",
				error: new Error("Fatal"),
				recoverable: false,
				iteration: 1,
			}),
		).toEqual([{ type: "turn.error", message: "Fatal", recoverable: false }]);
	});

	it("returns no events for unmapped agent events", () => {
		expect(normalizeAgentEvent({ type: "iteration_start", iteration: 1 })).toEqual([]);
		expect(
			normalizeAgentEvent({
				type: "iteration_end",
				iteration: 1,
				hadToolCalls: false,
				toolCallCount: 0,
			}),
		).toEqual([]);
		expect(
			normalizeAgentEvent({
				type: "usage",
				inputTokens: 1,
				outputTokens: 2,
				totalInputTokens: 1,
				totalOutputTokens: 2,
			}),
		).toEqual([]);
	});
});
