import type { ChatEvent, ChatMessage } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { applyChatEvent, type ChatState, emptyChatState, hydrate } from "./chat-reducer";

function run(events: ChatEvent[], initial: ChatState = emptyChatState()): ChatState {
	return events.reduce(applyChatEvent, initial);
}

const running: ChatEvent = { type: "session.status", status: "running" };

describe("chat-reducer", () => {
	it("coalesces assistant deltas into a single trailing assistant message", () => {
		const state = run([
			{ type: "assistant.delta", text: "Hello" },
			{ type: "assistant.delta", text: ", " },
			{ type: "assistant.delta", text: "world" },
		]);
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]).toMatchObject({ role: "assistant", text: "Hello, world" });
		expect(state.streaming).toBe(true);
	});

	it("starts a new assistant message after a turn finished", () => {
		const state = run([
			{ type: "assistant.delta", text: "first" },
			{ type: "turn.done" },
			{ type: "assistant.delta", text: "second" },
		]);
		expect(state.messages).toHaveLength(2);
		expect(state.messages[0]?.text).toBe("first");
		expect(state.messages[1]?.text).toBe("second");
	});

	it("appends reasoning to the trailing assistant message and stores the redacted placeholder", () => {
		const state = run([
			running,
			{ type: "reasoning.delta", text: "Thinking" },
			{ type: "reasoning.delta", text: " hard" },
			{ type: "assistant.delta", text: "Answer" },
		]);
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]?.reasoning).toBe("Thinking hard");
		expect(state.messages[0]?.text).toBe("Answer");

		const redacted = run([
			running,
			{ type: "reasoning.delta", text: "", redacted: true },
			{ type: "assistant.delta", text: "Hidden thoughts" },
		]);
		expect(redacted.messages[0]?.reasoning).toBe("[reasoning redacted]");
	});

	it("creates a message for reasoning when none exists yet", () => {
		const state = run([{ type: "reasoning.delta", text: "Let me check" }]);
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]).toMatchObject({
			role: "assistant",
			text: "",
			reasoning: "Let me check",
		});
	});

	it("upserts tool events by toolCallId and patches state/output", () => {
		const started = run([
			running,
			{ type: "tool.started", toolCallId: "call_1", toolName: "read_file", input: { path: "a" } },
		]);
		expect(started.messages).toHaveLength(1);
		expect(started.messages[0]?.toolEvents).toEqual([
			{
				id: "call_1",
				toolCallId: "call_1",
				name: "read_file",
				state: "input-available",
				input: { path: "a" },
			},
		]);

		const updated = applyChatEvent(started, {
			type: "tool.updated",
			toolCallId: "call_1",
			toolName: "read_file",
			output: { progress: 50 },
		});
		expect(updated.messages[0]?.toolEvents?.[0]?.output).toEqual({ progress: 50 });
		expect(updated.messages[0]?.toolEvents?.[0]?.state).toBe("input-available");

		const completed = applyChatEvent(updated, {
			type: "tool.completed",
			toolCallId: "call_1",
			toolName: "read_file",
			status: "completed",
			output: { content: "hi" },
		});
		expect(completed.messages[0]?.toolEvents?.[0]).toMatchObject({
			state: "output-available",
			output: { content: "hi" },
		});
		expect(completed.messages[0]?.toolEvents).toHaveLength(1);
	});

	it("marks a failed tool call as output-error with its error", () => {
		const state = run([
			running,
			{ type: "tool.started", toolCallId: "call_1", toolName: "shell" },
			{
				type: "tool.completed",
				toolCallId: "call_1",
				toolName: "shell",
				status: "failed",
				error: "rejected",
			},
		]);
		expect(state.messages[0]?.toolEvents?.[0]).toMatchObject({
			state: "output-error",
			error: "rejected",
		});
	});

	it("creates an assistant message when a tool event arrives without one", () => {
		const state = run([
			{ type: "tool.started", toolCallId: "call_9", toolName: "list_dir", input: {} },
			{ type: "tool.completed", toolCallId: "call_9", toolName: "list_dir", status: "completed" },
		]);
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]?.toolEvents).toHaveLength(1);
		expect(state.messages[0]?.toolEvents?.[0]?.state).toBe("output-available");
	});

	it("pushes a meta message for media payloads", () => {
		const state = run([{ type: "media", media: { kind: "image", mimeType: "image/png" } }]);
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]?.role).toBe("meta");
		expect(state.messages[0]?.text).toContain("image/png");
	});

	it("renders compaction_summary notices as a meta divider message", () => {
		const state = run([
			{
				type: "notice",
				text: "Context compacted — 42 messages summarized",
				kind: "compaction_summary",
			},
		]);
		expect(state.statusLine).toBeUndefined();
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]).toMatchObject({
			role: "meta",
			text: "Context compacted — 42 messages summarized",
			kind: "compaction_summary",
		});
	});

	it("tracks the status line via notice and clears it on turn.done", () => {
		const noticed = run([{ type: "notice", text: "Retrying" }]);
		expect(noticed.statusLine).toBe("Retrying");

		const done = applyChatEvent(
			{ ...noticed, streaming: true },
			{
				type: "turn.done",
				finishReason: "completed",
				usage: { inputTokens: 10, outputTokens: 5, totalCost: 0.002 },
			},
		);
		expect(done.streaming).toBe(false);
		expect(done.statusLine).toBeUndefined();
		expect(done.lastUsage).toEqual({ inputTokens: 10, outputTokens: 5, totalCost: 0.002 });
	});

	it("handles recoverable and fatal turn errors differently", () => {
		const base = run([running, { type: "assistant.delta", text: "partial" }]);

		const recoverable = applyChatEvent(base, {
			type: "turn.error",
			message: "rate limited",
			recoverable: true,
		});
		expect(recoverable.streaming).toBe(true);
		expect(recoverable.messages).toHaveLength(2);
		expect(recoverable.messages[1]).toMatchObject({ role: "meta", text: "rate limited" });
		expect(recoverable.lastError).toBeUndefined();

		const fatal = applyChatEvent(base, { type: "turn.error", message: "boom" });
		expect(fatal.streaming).toBe(false);
		expect(fatal.lastError).toBe("boom");
		expect(fatal.messages).toHaveLength(1);
	});

	it("tracks whether stream content is actively arriving", () => {
		const runningState = applyChatEvent(emptyChatState(), {
			type: "session.status",
			status: "running",
		});
		expect(runningState.streaming).toBe(true);
		expect(runningState.streamingContent).toBe(false);

		const reasoning = applyChatEvent(runningState, { type: "reasoning.delta", text: "thinking" });
		expect(reasoning.streamingContent).toBe(true);

		const upserted = applyChatEvent(reasoning, {
			type: "message.upsert",
			message: { id: "m1", role: "assistant", text: "settled" },
		});
		// A complete message is settled content: the turn is still running, but nothing streams.
		expect(upserted.streaming).toBe(true);
		expect(upserted.streamingContent).toBe(false);

		const done = applyChatEvent(upserted, { type: "turn.done" });
		expect(done.streaming).toBe(false);
		expect(done.streamingContent).toBe(false);
	});

	it("tracks streaming from session.status and session.ended", () => {
		const idle = run([running, { type: "session.status", status: "idle" }]);
		expect(idle.streaming).toBe(false);
		expect(idle.statusLine).toBe("idle");

		const ended = run([running, { type: "session.ended", reason: "deleted" }]);
		expect(ended.streaming).toBe(false);
	});

	it("appends new messages from message.upsert and replaces matching ids in place", () => {
		const hydrated = hydrate([
			{ id: "u1", role: "user", text: "hi" },
			{ id: "a1", role: "assistant", text: "part" },
		]);
		const appended = applyChatEvent(hydrated, {
			type: "message.upsert",
			message: { id: "a2", role: "assistant", text: "next" },
		});
		expect(appended.messages.map((message) => message.id)).toEqual(["u1", "a1", "a2"]);
		expect(appended.streaming).toBe(false);

		const replaced = applyChatEvent(appended, {
			type: "message.upsert",
			message: { id: "a1", role: "assistant", text: "part two", reasoning: "because" },
		});
		expect(replaced.messages.map((message) => message.id)).toEqual(["u1", "a1", "a2"]);
		expect(replaced.messages[1]).toEqual({
			id: "a1",
			role: "assistant",
			text: "part two",
			reasoning: "because",
		});
		expect(replaced.streaming).toBe(false);
	});

	it("replaces the pending-prompt queue from pending.prompts snapshots", () => {
		const queued = applyChatEvent(emptyChatState(), {
			type: "pending.prompts",
			prompts: [
				{ promptId: "pp_1", prompt: "First follow-up", delivery: "queue" },
				{ promptId: "pp_2", prompt: "Second follow-up", delivery: "steer" },
			],
		});
		expect(queued.pendingPrompts).toHaveLength(2);
		expect(queued.pendingPrompts[0]).toEqual({
			promptId: "pp_1",
			prompt: "First follow-up",
			delivery: "queue",
		});

		const replaced = applyChatEvent(queued, {
			type: "pending.prompts",
			prompts: [{ promptId: "pp_2", prompt: "Second follow-up", delivery: "queue" }],
		});
		expect(replaced.pendingPrompts.map((item) => item.promptId)).toEqual(["pp_2"]);

		const drained = applyChatEvent(replaced, { type: "pending.prompts", prompts: [] });
		expect(drained.pendingPrompts).toEqual([]);
	});

	it("replaces the optimistic user message when a queued prompt is submitted", () => {
		const initial: ChatState = {
			...emptyChatState(),
			messages: [
				{ id: "u0", role: "user", text: "earlier" },
				{ id: "local_1_user", role: "user", text: "Also run tests" },
				{ id: "a1", role: "assistant", text: "working on it" },
			],
		};
		const submitted = applyChatEvent(initial, {
			type: "message.upsert",
			message: {
				id: "pending-pp_1",
				role: "user",
				text: "Also run tests",
				createdAt: 1_700_000_000_000,
			},
		});
		expect(submitted.messages).toHaveLength(3);
		expect(submitted.messages[1]).toEqual({
			id: "pending-pp_1",
			role: "user",
			text: "Also run tests",
			createdAt: 1_700_000_000_000,
		});
		expect(submitted.messages.some((message) => message.id === "local_1_user")).toBe(false);

		// A submitted user message with no optimistic match is appended normally.
		const appended = applyChatEvent(initial, {
			type: "message.upsert",
			message: { id: "pending-pp_2", role: "user", text: "And lint" },
		});
		expect(appended.messages).toHaveLength(4);
		expect(appended.messages[3]?.id).toBe("pending-pp_2");
	});

	it("tracks subagent/team attribution on tool events", () => {
		const started = run([
			running,
			{
				type: "tool.started",
				toolCallId: "call_sub",
				toolName: "read_file",
				input: { path: "a.ts" },
				agentId: "researcher",
				teamRole: "teammate",
			},
		]);
		expect(started.messages[0]?.toolEvents?.[0]).toMatchObject({
			agentId: "researcher",
			teamRole: "teammate",
		});

		const completed = applyChatEvent(started, {
			type: "tool.completed",
			toolCallId: "call_sub",
			toolName: "read_file",
			status: "completed",
			output: { content: "hi" },
			agentId: "researcher",
			teamRole: "teammate",
		});
		expect(completed.messages[0]?.toolEvents?.[0]).toMatchObject({
			agentId: "researcher",
			teamRole: "teammate",
			state: "output-available",
		});
	});

	it("sets the team banner state on team.progress and clears it on turn.done", () => {
		const summary = {
			teamName: "cline-remote",
			members: { total: 3, leadCount: 1, teammateCount: 2 },
			tasks: { total: 4, blockedTaskIds: [], readyTaskIds: [], completionPct: 50 },
		};
		const updated = applyChatEvent(emptyChatState(), {
			type: "team.progress",
			teamName: "cline-remote",
			lifecycle: { teamName: "cline-remote", eventType: "task_completed", ts: "t" },
			summary,
		});
		expect(updated.team).toMatchObject({
			teamName: "cline-remote",
			summary,
			lifecycle: { teamName: "cline-remote", eventType: "task_completed", ts: "t" },
		});
		expect(typeof updated.team?.updatedAt).toBe("number");

		const cleared = applyChatEvent(updated, { type: "turn.done" });
		expect(cleared.team).toBeUndefined();
	});

	it("does not mutate the input state or its messages", () => {
		const message: ChatMessage = {
			id: "m1",
			role: "assistant",
			text: "a",
			reasoning: "r",
			toolEvents: [{ id: "t1", toolCallId: "call_1", name: "x", state: "input-available" }],
		};
		const initial: ChatState = { ...emptyChatState(), messages: [message], streaming: true };
		const before = JSON.stringify(initial);

		const next = applyChatEvent(initial, { type: "assistant.delta", text: "b" });
		expect(JSON.stringify(initial)).toBe(before);
		expect(next).not.toBe(initial);
		expect(next.messages[0]).not.toBe(message);
		expect(message.text).toBe("a");

		const toolNext = applyChatEvent(initial, {
			type: "tool.completed",
			toolCallId: "call_1",
			toolName: "x",
			status: "completed",
		});
		expect(JSON.stringify(initial)).toBe(before);
		expect(toolNext.messages[0]).not.toBe(message);
		expect(toolNext.messages[0]?.toolEvents?.[0]).not.toBe(message.toolEvents?.[0]);
	});
});

describe("hydrate", () => {
	it("copies hydrated messages and starts non-streaming", () => {
		const input: ChatMessage[] = [
			{ id: "u1", role: "user", text: "hi" },
			{
				id: "a1",
				role: "assistant",
				text: "hello",
				toolEvents: [{ id: "t1", toolCallId: "c1", name: "read_file", state: "output-available" }],
			},
		];
		const state = hydrate(input);
		expect(state.streaming).toBe(false);
		expect(state.messages).toEqual(input);
		expect(state.messages).not.toBe(input);
		expect(state.messages[1]).not.toBe(input[1]);
		expect(state.messages[1]?.toolEvents).not.toBe(input[1]?.toolEvents);
		expect(input).toHaveLength(2);
	});
});
