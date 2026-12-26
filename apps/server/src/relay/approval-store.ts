import type { ApprovalRequestView } from "@cline-remote/protocol";

export interface PendingApproval {
	approvalId: string;
	machineId: string;
	sessionId: string;
	request: ApprovalRequestView;
	requestedAt: number;
	expiresAt: number;
	timer: NodeJS.Timeout;
}

/** Cap on remembered expired approval ids (used to answer late responses with `approval_expired`). */
const MAX_EXPIRED_REMEMBERED = 1000;

/**
 * Tracks pending tool-approval requests relayed from agents to browsers.
 *
 * Each entry owns an expiry timer; when it fires the entry is removed (and remembered as expired)
 * before `onExpire` runs. `resolve` / `resolveAllForMachine` clear the timer and remove the entry,
 * so a decision is delivered at most once (first decision wins).
 */
export class ApprovalStore {
	private readonly pending = new Map<string, PendingApproval>();
	private readonly expired = new Map<string, number>();

	constructor(private readonly now: () => number = Date.now) {}

	add(p: Omit<PendingApproval, "timer">, onExpire: (p: PendingApproval) => void): PendingApproval {
		const existing = this.pending.get(p.approvalId);
		if (existing) clearTimeout(existing.timer);

		const delay = Math.max(0, p.expiresAt - this.now());
		const entry = { ...p } as PendingApproval;
		const timer = setTimeout(() => {
			if (this.pending.get(p.approvalId) !== entry) return;
			this.pending.delete(p.approvalId);
			this.rememberExpired(p.approvalId);
			onExpire(entry);
		}, delay);
		timer.unref?.();
		entry.timer = timer;
		this.pending.set(p.approvalId, entry);
		return entry;
	}

	get(approvalId: string): PendingApproval | undefined {
		return this.pending.get(approvalId);
	}

	/** Clears the expiry timer and removes the entry. Returns the removed entry, if any. */
	resolve(approvalId: string): PendingApproval | undefined {
		const entry = this.pending.get(approvalId);
		if (!entry) return undefined;
		this.pending.delete(approvalId);
		clearTimeout(entry.timer);
		return entry;
	}

	/** Pending approvals for a machine, optionally narrowed to a single session. */
	pendingFor(machineId: string, sessionId?: string): PendingApproval[] {
		const results: PendingApproval[] = [];
		for (const entry of this.pending.values()) {
			if (entry.machineId !== machineId) continue;
			if (sessionId !== undefined && entry.sessionId !== sessionId) continue;
			results.push(entry);
		}
		return results;
	}

	/** Removes and returns every pending approval for a machine (used when its agent disconnects). */
	resolveAllForMachine(machineId: string): PendingApproval[] {
		const removed: PendingApproval[] = [];
		for (const entry of [...this.pending.values()]) {
			if (entry.machineId !== machineId) continue;
			this.pending.delete(entry.approvalId);
			clearTimeout(entry.timer);
			removed.push(entry);
		}
		return removed;
	}

	/** Whether the approval id expired by timeout (as opposed to never existing / being resolved). */
	wasExpired(approvalId: string): boolean {
		return this.expired.has(approvalId);
	}

	private rememberExpired(approvalId: string): void {
		this.expired.set(approvalId, this.now());
		while (this.expired.size > MAX_EXPIRED_REMEMBERED) {
			const oldest = this.expired.keys().next().value;
			if (oldest === undefined) break;
			this.expired.delete(oldest);
		}
	}
}
