import type { QuestionRequestView } from "@cline-remote/protocol";

export interface PendingQuestion {
	questionId: string;
	machineId: string;
	sessionId: string;
	request: QuestionRequestView;
	requestedAt: number;
	expiresAt: number;
	timer: NodeJS.Timeout;
}

/** Cap on remembered expired question ids (used to answer late responses with `question_expired`). */
const MAX_EXPIRED_REMEMBERED = 1000;

/**
 * Tracks pending `ask_question` requests relayed from agents to browsers.
 *
 * Mirrors {@link ApprovalStore}: each entry owns an expiry timer; when it fires the entry is
 * removed (and remembered as expired) before `onExpire` runs. `resolve` / `resolveAllForMachine`
 * clear the timer and remove the entry, so an answer is delivered at most once (first wins).
 */
export class QuestionStore {
	private readonly pending = new Map<string, PendingQuestion>();
	private readonly expired = new Map<string, number>();

	constructor(private readonly now: () => number = Date.now) {}

	add(p: Omit<PendingQuestion, "timer">, onExpire: (p: PendingQuestion) => void): PendingQuestion {
		const existing = this.pending.get(p.questionId);
		if (existing) clearTimeout(existing.timer);

		const delay = Math.max(0, p.expiresAt - this.now());
		const entry = { ...p } as PendingQuestion;
		const timer = setTimeout(() => {
			if (this.pending.get(p.questionId) !== entry) return;
			this.pending.delete(p.questionId);
			this.rememberExpired(p.questionId);
			onExpire(entry);
		}, delay);
		timer.unref?.();
		entry.timer = timer;
		this.pending.set(p.questionId, entry);
		return entry;
	}

	get(questionId: string): PendingQuestion | undefined {
		return this.pending.get(questionId);
	}

	/** Clears the expiry timer and removes the entry. Returns the removed entry, if any. */
	resolve(questionId: string): PendingQuestion | undefined {
		const entry = this.pending.get(questionId);
		if (!entry) return undefined;
		this.pending.delete(questionId);
		clearTimeout(entry.timer);
		return entry;
	}

	/** Pending questions for a machine, optionally narrowed to a single session. */
	pendingFor(machineId: string, sessionId?: string): PendingQuestion[] {
		const results: PendingQuestion[] = [];
		for (const entry of this.pending.values()) {
			if (entry.machineId !== machineId) continue;
			if (sessionId !== undefined && entry.sessionId !== sessionId) continue;
			results.push(entry);
		}
		return results;
	}

	/** Removes and returns every pending question for a machine (used on disconnect). */
	resolveAllForMachine(machineId: string): PendingQuestion[] {
		const removed: PendingQuestion[] = [];
		for (const entry of [...this.pending.values()]) {
			if (entry.machineId !== machineId) continue;
			this.pending.delete(entry.questionId);
			clearTimeout(entry.timer);
			removed.push(entry);
		}
		return removed;
	}

	/** Whether the question id expired by timeout (as opposed to never existing / being resolved). */
	wasExpired(questionId: string): boolean {
		return this.expired.has(questionId);
	}

	private rememberExpired(questionId: string): void {
		this.expired.set(questionId, this.now());
		while (this.expired.size > MAX_EXPIRED_REMEMBERED) {
			const oldest = this.expired.keys().next().value;
			if (oldest === undefined) break;
			this.expired.delete(oldest);
		}
	}
}
