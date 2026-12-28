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

	it("copies teamAgentId/teamRole onto tool events and keeps teammate tool calls", () => {
		const teammateTool: CoreSessionEvent = {
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: {
					type: "content_start",
					contentType: "tool",
					toolCallId: "t_sub",
					toolName: "read_file",
					input: { path: "a.ts" },
				},
				teamRole: "teammate",
				teamAgentId: "researcher",
			},
		};
		expect(normalizeCoreSessionEvent(teammateTool)).toEqual({
			sessionId: "s1",
			event: {
				type: "tool.started",
				toolCallId: "t_sub",
				toolName: "read_file",
				input: { path: "a.ts" },
				agentId: "researcher",
				teamRole: "teammate",
			},
		});

		const leadCompleted: CoreSessionEvent = {
			type: "agent_event",
			payload: {
				sessionId: "s1",
				event: {
					type: "content_end",
					contentType: "tool",
					toolCallId: "t_lead",
					toolName: "spawn_agent",
					output: { ok: true },
				},
				teamRole: "lead",
				teamAgentId: "coordinator",
			},
		};
		expect(normalizeCoreSessionEvent(leadCompleted)).toEqual({
			sessionId: "s1",
			event: {
				type: "tool.completed",
				toolCallId: "t_lead",
				toolName: "spawn_agent",
				status: "completed",
				output: { ok: true },
				agentId: "coordinator",
				teamRole: "lead",
			},
		});
	});

	it("maps team_progress to team.progress with bounded JSON", () => {
		const progress = {
			type: "team_progress",
			payload: {
				sessionId: "s1",
				teamName: "cline-remote",
				lifecycle: {
					teamName: "cline-remote",
					sessionId: "s1",
					eventType: "task_completed",
					ts: "2026-01-01T00:00:00.000Z",
				},
				summary: {
					teamName: "cline-remote",
					updatedAt: "2026-01-01T00:00:00.000Z",
					members: {
						total: 3,
						byStatus: { idle: 1, running: 2, stopped: 0 },
						leadCount: 1,
						teammateCount: 2,
					},
					tasks: {
						total: 4,
						byStatus: { pending: 1, in_progress: 1, blocked: 0, completed: 2 },
						blockedTaskIds: [],
						readyTaskIds: [],
						completionPct: 50,
					},
				},
			},
		} as unknown as CoreSessionEvent;
		expect(normalizeCoreSessionEvent(progress)).toEqual({
			sessionId: "s1",
			event: {
				type: "team.progress",
				teamName: "cline-remote",
				lifecycle: {
					teamName: "cline-remote",
					sessionId: "s1",
					eventType: "task_completed",
					ts: "2026-01-01T00:00:00.000Z",
				},
				summary: {
					teamName: "cline-remote",
					updatedAt: "2026-01-01T00:00:00.000Z",
					members: {
						total: 3,
						byStatus: { idle: 1, running: 2, stopped: 0 },
						leadCount: 1,
						teammateCount: 2,
					},
					tasks: {
						total: 4,
						byStatus: { pending: 1, in_progress: 1, blocked: 0, completed: 2 },
						blockedTaskIds: [],
						readyTaskIds: [],
						completionPct: 50,
					},
				},
			},
		});

		const huge = normalizeCoreSessionEvent({
			type: "team_progress",
			payload: {
				sessionId: "s1",
				teamName: "cline-remote",
				lifecycle: { eventType: "tick" },
				summary: { blob: "x".repeat(40_000) },
			},
		} as unknown as CoreSessionEvent);
		if (huge === null) throw new Error("expected a normalized team.progress event");
		if (huge.event.type !== "team.progress") throw new Error("expected team.progress");
		const summary = huge.event.summary as { truncated?: boolean } | undefined;
		expect(summary?.truncated).toBe(true);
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
	});

	it("maps pending_prompts to a pending.prompts snapshot", () => {
		const event: CoreSessionEvent = {
			type: "pending_prompts",
			payload: {
				sessionId: "s1",
				prompts: [
					{ id: "pp_1", prompt: "Also run tests", delivery: "queue", attachmentCount: 0 },
					{ id: "pp_2", prompt: "And lint", delivery: "steer", attachmentCount: 0 },
				],
			},
		};
		expect(normalizeCoreSessionEvent(event)).toEqual({
			sessionId: "s1",
			event: {
				type: "pending.prompts",
				prompts: [
					{ promptId: "pp_1", prompt: "Also run tests", delivery: "queue" },
					{ promptId: "pp_2", prompt: "And lint", delivery: "steer" },
				],
			},
		});

		const drained: CoreSessionEvent = {
			type: "pending_prompts",
			payload: { sessionId: "s1", prompts: [] },
		};
		expect(normalizeCoreSessionEvent(drained)).toEqual({
			sessionId: "s1",
			event: { type: "pending.prompts", prompts: [] },
		});
	});

	it("maps pending_prompt_submitted to a user message upsert with images", () => {
		const event: CoreSessionEvent = {
			type: "pending_prompt_submitted",
			payload: {
				sessionId: "s1",
				id: "pp_1",
				prompt: "Also run tests",
				delivery: "queue",
				attachmentCount: 1,
				userImages: ["data:image/png;base64,AAAA"],
			},
		};
		const normalized = normalizeCoreSessionEvent(event);
		expect(normalized).toMatchObject({
			sessionId: "s1",
			event: {
				type: "message.upsert",
				message: {
					id: "pending-pp_1",
					role: "user",
					text: "Also run tests",
					images: ["data:image/png;base64,AAAA"],
				},
			},
		});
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

	it("maps compaction-completed notices to compaction_summary dividers", () => {
		expect(
			normalizeAgentEvent({
				type: "notice",
				noticeType: "status",
				message: "auto-compacted",
				reason: "auto_compaction",
				metadata: {
					phase: "completed",
					messagesBefore: 50,
					messagesAfter: 8,
					tokensBefore: 140_000,
					tokensAfter: 22_000,
				},
			}),
		).toEqual([
			{
				type: "notice",
				text: "Context compacted — 42 messages summarized",
				kind: "compaction_summary",
			},
		]);

		expect(
			normalizeAgentEvent({
				type: "notice",
				noticeType: "status",
				message: "auto-compacting",
				reason: "auto_compaction",
				metadata: { phase: "started", messagesBefore: 50 },
			}),
		).toEqual([{ type: "notice", text: "auto-compacting" }]);

		expect(
			normalizeAgentEvent({
				type: "notice",
				noticeType: "status",
				message: "auto-compacted",
				reason: "auto_compaction",
				metadata: { phase: "completed" },
			}),
		).toEqual([{ type: "notice", text: "Context compacted", kind: "compaction_summary" }]);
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
