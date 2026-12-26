import type { AgentToServerFrame } from "@cline-remote/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalBroker } from "./approval-broker.js";
import { makeApprovalRequest } from "./test/fixtures.js";

const TIMEOUT_MS = 5_000;

function createHarness(): {
	broker: ApprovalBroker;
	frames: AgentToServerFrame[];
	connected: { value: boolean };
} {
	const frames: AgentToServerFrame[] = [];
	const connected = { value: true };
	const broker = new ApprovalBroker(
		(frame) => {
			frames.push(frame);
		},
		{
			timeoutMs: TIMEOUT_MS,
			isConnected: () => connected.value,
			now: () => 1_700_000_000_000,
		},
	);
	return { broker, frames, connected };
}

function requestedFrame(frames: AgentToServerFrame[]) {
	const frame = frames[0];
	if (frame?.t !== "approval.requested") throw new Error("expected approval.requested");
	return frame;
}

describe("ApprovalBroker", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("sends approval.requested and resolves when approved", async () => {
		const { broker, frames } = createHarness();
		const promise = broker.request(makeApprovalRequest());

		expect(frames).toHaveLength(1);
		const frame = requestedFrame(frames);
		expect(frame.approvalId.startsWith("approval_")).toBe(true);
		expect(frame.sessionId).toBe("session-1");
		expect(frame.request).toEqual({
			toolName: "read_file",
			input: { path: "src/index.ts" },
			iteration: 2,
			agentId: "agent-1",
			conversationId: "conversation-1",
			policy: { enabled: true, autoApprove: false },
		});

		const pending = broker.pending();
		expect(pending).toHaveLength(1);
		expect(pending[0]?.approvalId).toBe(frame.approvalId);
		expect(pending[0]?.sessionId).toBe("session-1");

		expect(broker.resolve(frame.approvalId, true)).toBe(true);
		await expect(promise).resolves.toEqual({ approved: true, reason: undefined });
		expect(broker.pending()).toEqual([]);
		expect(broker.resolve(frame.approvalId, true)).toBe(false);
	});

	it("resolves rejection with the supplied reason", async () => {
		const { broker, frames } = createHarness();
		const promise = broker.request(makeApprovalRequest());
		const frame = requestedFrame(frames);

		expect(broker.resolve(frame.approvalId, false, "User rejected")).toBe(true);
		await expect(promise).resolves.toEqual({ approved: false, reason: "User rejected" });
	});

	it("denies on timeout and notifies the server with approval.resolved", async () => {
		const { broker, frames } = createHarness();
		const promise = broker.request(makeApprovalRequest());
		const frame = requestedFrame(frames);

		vi.advanceTimersByTime(TIMEOUT_MS - 1);
		expect(broker.pending()).toHaveLength(1);
		vi.advanceTimersByTime(1);

		await expect(promise).resolves.toEqual({
			approved: false,
			reason: "Approval request timed out.",
		});
		expect(broker.pending()).toEqual([]);
		expect(broker.resolve(frame.approvalId, true)).toBe(false);
		expect(frames).toHaveLength(2);
		expect(frames[1]).toEqual({
			t: "approval.resolved",
			approvalId: frame.approvalId,
			approved: false,
			reason: "timeout",
		});
	});

	it("cancels every pending approval on cancelAll without extra frames", async () => {
		const { broker, frames } = createHarness();
		const first = broker.request(makeApprovalRequest({ sessionId: "s1" }));
		const second = broker.request(makeApprovalRequest({ sessionId: "s2" }));
		expect(broker.pending()).toHaveLength(2);

		broker.cancelAll("Agent disconnected from relay.");
		await expect(first).resolves.toEqual({
			approved: false,
			reason: "Agent disconnected from relay.",
		});
		await expect(second).resolves.toEqual({
			approved: false,
			reason: "Agent disconnected from relay.",
		});
		expect(broker.pending()).toEqual([]);

		vi.advanceTimersByTime(TIMEOUT_MS * 2);
		expect(frames).toHaveLength(2);
	});

	it("denies immediately when no remote approver is connected", async () => {
		const { broker, frames, connected } = createHarness();
		connected.value = false;

		await expect(broker.request(makeApprovalRequest())).resolves.toEqual({
			approved: false,
			reason: "No remote approver connected.",
		});
		expect(frames).toEqual([]);
		expect(broker.pending()).toEqual([]);
	});

	it("returns false for unknown approval ids", () => {
		const { broker } = createHarness();
		expect(broker.resolve("approval_missing", true)).toBe(false);
		expect(broker.resolve("approval_missing", false, "nope")).toBe(false);
	});

	it("returns a defensive snapshot from pending()", async () => {
		const { broker } = createHarness();
		const promise = broker.request(makeApprovalRequest());

		const snapshot = broker.pending();
		snapshot.pop();
		snapshot.push({
			approvalId: "forged",
			sessionId: "forged",
			toolName: "forged",
			input: null,
			iteration: 0,
			agentId: "forged",
			conversationId: "forged",
		});
		expect(broker.pending()).toHaveLength(1);
		expect(broker.pending()[0]?.approvalId).not.toBe("forged");

		broker.cancelAll("cleanup");
		await expect(promise).resolves.toEqual({ approved: false, reason: "cleanup" });
	});
});
