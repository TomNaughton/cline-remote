import type { AgentToServerFrame } from "@cline-remote/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuestionBroker } from "./question-broker.js";

const TIMEOUT_MS = 5_000;
const NOW = 1_700_000_000_000;

function createHarness(): {
	broker: QuestionBroker;
	frames: AgentToServerFrame[];
	connected: { value: boolean };
} {
	const frames: AgentToServerFrame[] = [];
	const connected = { value: true };
	const broker = new QuestionBroker(
		(frame) => {
			frames.push(frame);
		},
		{
			timeoutMs: TIMEOUT_MS,
			isConnected: () => connected.value,
			now: () => NOW,
		},
	);
	return { broker, frames, connected };
}

function requestedFrame(frames: AgentToServerFrame[]) {
	const frame = frames[0];
	if (frame?.t !== "question.request") throw new Error("expected question.request");
	return frame;
}

describe("QuestionBroker", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends question.request and resolves with the first answer", async () => {
		const { broker, frames } = createHarness();
		const promise = broker.requestQuestion("s1", "Which file?", ["a.ts", "b.ts"]);

		expect(frames).toHaveLength(1);
		const frame = requestedFrame(frames);
		expect(frame.questionId.startsWith("question_")).toBe(true);
		expect(frame).toEqual({
			t: "question.request",
			questionId: frame.questionId,
			sessionId: "s1",
			question: "Which file?",
			options: ["a.ts", "b.ts"],
			requestedAt: NOW,
			expiresAt: NOW + TIMEOUT_MS,
		});

		const pending = broker.pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]).toEqual({
			questionId: frame.questionId,
			sessionId: "s1",
			question: "Which file?",
			options: ["a.ts", "b.ts"],
			requestedAt: NOW,
			expiresAt: NOW + TIMEOUT_MS,
		});

		expect(broker.resolve(frame.questionId, "a.ts")).toBe(true);
		await expect(promise).resolves.toBe("a.ts");
		expect(broker.pending()).toEqual([]);
		// First response wins; later answers are ignored.
		expect(broker.resolve(frame.questionId, "b.ts")).toBe(false);
	});

	it("resolves a blank answer on timeout", async () => {
		const { broker, frames } = createHarness();
		const promise = broker.requestQuestion("s1", "Which file?", ["a.ts", "b.ts"]);
		const frame = requestedFrame(frames);

		vi.advanceTimersByTime(TIMEOUT_MS - 1);
		expect(broker.pending()).toHaveLength(1);
		vi.advanceTimersByTime(1);

		await expect(promise).resolves.toBe("");
		expect(broker.pending()).toEqual([]);
		expect(broker.resolve(frame.questionId, "a.ts")).toBe(false);
		// No extra frame is emitted on timeout; the relay expires the request itself.
		expect(frames).toHaveLength(1);
	});

	it("resolves blank answers on cancelAll and cancelSession", async () => {
		const { broker, frames } = createHarness();
		const first = broker.requestQuestion("s1", "Q1", ["a", "b"]);
		const second = broker.requestQuestion("s2", "Q2", ["a", "b"]);
		const third = broker.requestQuestion("s1", "Q3", ["a", "b"]);
		expect(broker.pending()).toHaveLength(3);

		broker.cancelSession("s1");
		await expect(first).resolves.toBe("");
		await expect(third).resolves.toBe("");
		expect(broker.pending().map((q) => q.question)).toEqual(["Q2"]);

		broker.cancelAll("Agent disconnected from relay.");
		await expect(second).resolves.toBe("");
		expect(broker.pending()).toEqual([]);

		vi.advanceTimersByTime(TIMEOUT_MS * 2);
		expect(frames).toHaveLength(3);
	});

	it("resolves immediately with a blank answer when disconnected", async () => {
		const { broker, frames, connected } = createHarness();
		connected.value = false;

		await expect(broker.requestQuestion("s1", "Q", ["a", "b"])).resolves.toBe("");
		expect(frames).toEqual([]);
		expect(broker.pending()).toEqual([]);
	});

	it("supports multiple concurrent questions and returns defensive snapshots", async () => {
		const { broker, frames } = createHarness();
		const p1 = broker.requestQuestion("s1", "Q1", ["a", "b"]);
		const p2 = broker.requestQuestion("s1", "Q2", ["c", "d"]);
		expect(broker.pending()).toHaveLength(2);

		const snapshot = broker.pending();
		snapshot[0]?.options.push("forged");
		expect(broker.pending()[0]?.options).not.toContain("forged");

		const f1 = requestedFrame(frames);
		const f2 = frames[1];
		if (f2?.t !== "question.request") throw new Error("expected second question.request");
		expect(broker.resolve(f2.questionId, "d")).toBe(true);
		await expect(p2).resolves.toBe("d");
		expect(broker.resolve(f1.questionId, "a")).toBe(true);
		await expect(p1).resolves.toBe("a");
	});

	it("returns false for unknown question ids", () => {
		const { broker } = createHarness();
		expect(broker.resolve("question_missing", "a")).toBe(false);
	});
});
