import type { ApprovalRequestView } from "@cline-remote/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalStore, type PendingApproval } from "./approval-store.js";

const NOW = 1_700_000_000_000;

function makeRequest(approvalId: string, sessionId: string): ApprovalRequestView {
	return {
		approvalId,
		sessionId,
		toolName: "read_file",
		input: { path: "a.ts" },
		iteration: 1,
		agentId: "agent",
		conversationId: sessionId,
	};
}

type PendingInput = Omit<PendingApproval, "timer">;

function makePending(overrides: Partial<PendingInput> = {}): PendingInput {
	const approvalId = overrides.approvalId ?? "appr_1";
	const sessionId = overrides.sessionId ?? "s1";
	const requestedAt = overrides.requestedAt ?? NOW;
	return {
		approvalId,
		machineId: overrides.machineId ?? "m1",
		sessionId,
		request: overrides.request ?? makeRequest(approvalId, sessionId),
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

describe("ApprovalStore", () => {
	it("stores pending approvals and filters by machine and session", () => {
		const store = new ApprovalStore();
		const onExpire = vi.fn();
		store.add(makePending({ approvalId: "appr_1", machineId: "m1", sessionId: "s1" }), onExpire);
		store.add(makePending({ approvalId: "appr_2", machineId: "m1", sessionId: "s2" }), onExpire);
		store.add(makePending({ approvalId: "appr_3", machineId: "m2", sessionId: "s1" }), onExpire);

		expect(store.get("appr_1")?.request.toolName).toBe("read_file");
		expect(store.pendingFor("m1").map((p) => p.approvalId)).toEqual(["appr_1", "appr_2"]);
		expect(store.pendingFor("m1", "s2").map((p) => p.approvalId)).toEqual(["appr_2"]);
		expect(store.pendingFor("m1", "s3")).toEqual([]);
		expect(store.pendingFor("m2", "s2")).toEqual([]);
		expect(store.pendingFor("m3")).toEqual([]);
	});

	it("resolves once, clears the timer and forgets the entry", () => {
		const store = new ApprovalStore();
		const onExpire = vi.fn();
		store.add(makePending({ approvalId: "appr_1" }), onExpire);
		expect(vi.getTimerCount()).toBe(1);

		const resolved = store.resolve("appr_1");
		expect(resolved?.approvalId).toBe("appr_1");
		expect(store.get("appr_1")).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
		expect(store.resolve("appr_1")).toBeUndefined();

		vi.advanceTimersByTime(10_000);
		expect(onExpire).not.toHaveBeenCalled();
		expect(store.wasExpired("appr_1")).toBe(false);
	});

	it("expires after expiresAt and invokes onExpire exactly once", () => {
		const store = new ApprovalStore();
		const expired: PendingApproval[] = [];
		store.add(
			makePending({ approvalId: "appr_1", requestedAt: NOW, expiresAt: NOW + 5_000 }),
			(p) => expired.push(p),
		);

		vi.advanceTimersByTime(4_999);
		expect(expired).toHaveLength(0);
		expect(store.get("appr_1")).toBeDefined();

		vi.advanceTimersByTime(1);
		expect(expired).toHaveLength(1);
		expect(expired[0]?.approvalId).toBe("appr_1");
		expect(expired[0]?.machineId).toBe("m1");
		expect(store.get("appr_1")).toBeUndefined();
		expect(store.wasExpired("appr_1")).toBe(true);
		expect(vi.getTimerCount()).toBe(0);

		vi.advanceTimersByTime(10_000);
		expect(expired).toHaveLength(1);
	});

	it("derives the timer delay from expiresAt", () => {
		const store = new ApprovalStore();
		const onExpire = vi.fn();
		store.add(makePending({ expiresAt: NOW + 1_000 }), onExpire);

		vi.advanceTimersByTime(999);
		expect(onExpire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(onExpire).toHaveBeenCalledTimes(1);
	});

	it("resolves all pending approvals for a machine and clears their timers", () => {
		const store = new ApprovalStore();
		const onExpire = vi.fn();
		store.add(makePending({ approvalId: "a", machineId: "m1", sessionId: "s1" }), onExpire);
		store.add(makePending({ approvalId: "b", machineId: "m1", sessionId: "s2" }), onExpire);
		store.add(makePending({ approvalId: "c", machineId: "m2", sessionId: "s1" }), onExpire);
		expect(vi.getTimerCount()).toBe(3);

		const removed = store.resolveAllForMachine("m1");
		expect(removed.map((p) => p.approvalId)).toEqual(["a", "b"]);
		expect(store.get("a")).toBeUndefined();
		expect(store.get("b")).toBeUndefined();
		expect(store.pendingFor("m1")).toEqual([]);
		expect(store.pendingFor("m2").map((p) => p.approvalId)).toEqual(["c"]);
		expect(vi.getTimerCount()).toBe(1);

		vi.advanceTimersByTime(10_000);
		expect(onExpire).toHaveBeenCalledTimes(1);
		expect(onExpire).toHaveBeenCalledWith(expect.objectContaining({ approvalId: "c" }));
	});

	it("replaces an existing entry when the same approvalId is added again", () => {
		const store = new ApprovalStore();
		const onExpire = vi.fn();
		store.add(makePending({ approvalId: "appr_1", expiresAt: NOW + 5_000 }), onExpire);
		store.add(makePending({ approvalId: "appr_1", expiresAt: NOW + 20_000 }), onExpire);
		expect(vi.getTimerCount()).toBe(1);

		vi.advanceTimersByTime(5_000);
		expect(onExpire).not.toHaveBeenCalled();
		vi.advanceTimersByTime(15_000);
		expect(onExpire).toHaveBeenCalledTimes(1);
	});
});
