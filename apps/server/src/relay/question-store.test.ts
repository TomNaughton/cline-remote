import type { QuestionRequestView } from "@cline-remote/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type PendingQuestion, QuestionStore } from "./question-store.js";

const NOW = 1_700_000_000_000;

function makeRequest(questionId: string, sessionId: string): QuestionRequestView {
	return {
		questionId,
		sessionId,
		question: "Which file?",
		options: ["a.ts", "b.ts"],
		requestedAt: NOW,
		expiresAt: NOW + 5_000,
	};
}

type PendingInput = Omit<PendingQuestion, "timer">;

function makePending(overrides: Partial<PendingInput> = {}): PendingInput {
	const questionId = overrides.questionId ?? "question_1";
	const sessionId = overrides.sessionId ?? "s1";
	const requestedAt = overrides.requestedAt ?? NOW;
	return {
		questionId,
		machineId: overrides.machineId ?? "m1",
		sessionId,
		request: overrides.request ?? makeRequest(questionId, sessionId),
		requestedAt,
		expiresAt: overrides.expiresAt ?? requestedAt + 5_000,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("QuestionStore", () => {
	it("stores pending questions and filters by machine and session", () => {
		const store = new QuestionStore();
		const onExpire = vi.fn();
		store.add(
			makePending({ questionId: "question_1", machineId: "m1", sessionId: "s1" }),
			onExpire,
		);
		store.add(
			makePending({ questionId: "question_2", machineId: "m1", sessionId: "s2" }),
			onExpire,
		);
		store.add(
			makePending({ questionId: "question_3", machineId: "m2", sessionId: "s1" }),
			onExpire,
		);

		expect(store.get("question_1")?.request.question).toBe("Which file?");
		expect(store.pendingFor("m1").map((p) => p.questionId)).toEqual(["question_1", "question_2"]);
		expect(store.pendingFor("m1", "s2").map((p) => p.questionId)).toEqual(["question_2"]);
		expect(store.pendingFor("m1", "s3")).toEqual([]);
		expect(store.pendingFor("m2", "s2")).toEqual([]);
		expect(store.pendingFor("m3")).toEqual([]);
	});

	it("resolves once, clears the timer and forgets the entry", () => {
		const store = new QuestionStore();
		const onExpire = vi.fn();
		store.add(makePending({ questionId: "question_1" }), onExpire);
		expect(vi.getTimerCount()).toBe(1);

		const resolved = store.resolve("question_1");
		expect(resolved?.questionId).toBe("question_1");
		expect(store.get("question_1")).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
		expect(store.resolve("question_1")).toBeUndefined();

		vi.advanceTimersByTime(10_000);
		expect(onExpire).not.toHaveBeenCalled();
		expect(store.wasExpired("question_1")).toBe(false);
	});

	it("expires after expiresAt and invokes onExpire exactly once", () => {
		const store = new QuestionStore();
		const expired: PendingQuestion[] = [];
		store.add(
			makePending({ questionId: "question_1", requestedAt: NOW, expiresAt: NOW + 5_000 }),
			(p) => expired.push(p),
		);

		vi.advanceTimersByTime(4_999);
		expect(expired).toHaveLength(0);
		expect(store.get("question_1")).toBeDefined();

		vi.advanceTimersByTime(1);
		expect(expired).toHaveLength(1);
		expect(expired[0]?.questionId).toBe("question_1");
		expect(expired[0]?.machineId).toBe("m1");
		expect(store.get("question_1")).toBeUndefined();
		expect(store.wasExpired("question_1")).toBe(true);
		expect(vi.getTimerCount()).toBe(0);

		vi.advanceTimersByTime(10_000);
		expect(expired).toHaveLength(1);
	});

	it("resolves all pending questions for a machine and clears their timers", () => {
		const store = new QuestionStore();
		const onExpire = vi.fn();
		store.add(makePending({ questionId: "a", machineId: "m1", sessionId: "s1" }), onExpire);
		store.add(makePending({ questionId: "b", machineId: "m1", sessionId: "s2" }), onExpire);
		store.add(makePending({ questionId: "c", machineId: "m2", sessionId: "s1" }), onExpire);
		expect(vi.getTimerCount()).toBe(3);

		const removed = store.resolveAllForMachine("m1");
		expect(removed.map((p) => p.questionId)).toEqual(["a", "b"]);
		expect(store.get("a")).toBeUndefined();
		expect(store.get("b")).toBeUndefined();
		expect(store.pendingFor("m1")).toEqual([]);
		expect(store.pendingFor("m2").map((p) => p.questionId)).toEqual(["c"]);
		expect(vi.getTimerCount()).toBe(1);

		vi.advanceTimersByTime(10_000);
		expect(onExpire).toHaveBeenCalledTimes(1);
		expect(onExpire).toHaveBeenCalledWith(expect.objectContaining({ questionId: "c" }));
	});

	it("replaces an existing entry when the same questionId is added again", () => {
		const store = new QuestionStore();
		const onExpire = vi.fn();
		store.add(makePending({ questionId: "question_1", expiresAt: NOW + 5_000 }), onExpire);
		store.add(makePending({ questionId: "question_1", expiresAt: NOW + 20_000 }), onExpire);
		expect(vi.getTimerCount()).toBe(1);

		vi.advanceTimersByTime(5_000);
		expect(onExpire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(15_000);
		expect(onExpire).toHaveBeenCalledTimes(1);
	});
});
