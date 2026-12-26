import { randomUUID } from "node:crypto";
import type { ToolApprovalRequest, ToolApprovalResult } from "@cline/core";
import type { AgentToServerFrame, ApprovalRequestView } from "@cline-remote/protocol";

export interface ApprovalBrokerOptions {
	/** How long to wait for the remote approver before denying the tool call. */
	timeoutMs: number;
	/** Whether the agent socket is currently connected and can carry approval frames. */
	isConnected: () => boolean;
	now?: () => number;
}

interface PendingApproval {
	view: ApprovalRequestView;
	resolve: (result: ToolApprovalResult) => void;
	timer: NodeJS.Timeout;
}

/**
 * Bridges Cline's `requestToolApproval` capability to the relay: forwards each request to the
 * server as an `approval.requested` frame and resolves when the browser answers
 * (`approval.response` → {@link resolve}), the timeout fires, or the socket drops
 * ({@link cancelAll}). Fails closed: without a connected approver or on timeout the tool call is
 * denied.
 */
export class ApprovalBroker {
	private readonly pendingById = new Map<string, PendingApproval>();

	constructor(
		private readonly send: (frame: AgentToServerFrame) => void,
		private readonly opts: ApprovalBrokerOptions,
	) {}

	request(req: ToolApprovalRequest): Promise<ToolApprovalResult> {
		if (!this.opts.isConnected()) {
			return Promise.resolve({ approved: false, reason: "No remote approver connected." });
		}

		const approvalId = `approval_${randomUUID()}`;
		const view: ApprovalRequestView = {
			approvalId,
			sessionId: req.sessionId,
			toolName: req.toolName,
			input: req.input,
			iteration: req.iteration,
			agentId: req.agentId,
			conversationId: req.conversationId,
			policy: { ...req.policy },
		};

		return new Promise<ToolApprovalResult>((resolve) => {
			const timer = setTimeout(() => {
				const pending = this.pendingById.get(approvalId);
				if (!pending) return;
				this.pendingById.delete(approvalId);
				pending.resolve({ approved: false, reason: "Approval request timed out." });
				this.send({
					t: "approval.resolved",
					approvalId,
					approved: false,
					reason: "timeout",
				});
			}, this.opts.timeoutMs);
			timer.unref?.();

			this.pendingById.set(approvalId, { view, resolve, timer });
			this.send({
				t: "approval.requested",
				approvalId,
				sessionId: view.sessionId,
				request: {
					toolName: view.toolName,
					input: view.input,
					iteration: view.iteration,
					agentId: view.agentId,
					conversationId: view.conversationId,
					policy: view.policy,
				},
			});
		});
	}

	/** Resolves a pending approval from an `approval.response` frame; `false` when unknown. */
	resolve(approvalId: string, approved: boolean, reason?: string): boolean {
		const pending = this.pendingById.get(approvalId);
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pendingById.delete(approvalId);
		pending.resolve({ approved, reason });
		return true;
	}

	/** Denies every pending approval (socket loss / shutdown). Sends no frames. */
	cancelAll(reason: string): void {
		for (const pending of this.pendingById.values()) {
			clearTimeout(pending.timer);
			pending.resolve({ approved: false, reason });
		}
		this.pendingById.clear();
	}

	/** Snapshot of in-flight approval requests for the `approvals.pending` RPC. */
	pending(): ApprovalRequestView[] {
		return Array.from(this.pendingById.values(), (pending) => ({ ...pending.view }));
	}
}
