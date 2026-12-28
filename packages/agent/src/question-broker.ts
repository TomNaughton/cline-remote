import { randomUUID } from "node:crypto";
import type { AgentToServerFrame, QuestionRequestView } from "@cline-remote/protocol";

export interface QuestionBrokerOptions {
	/** How long to wait for a remote answer before resolving with a blank answer. */
	timeoutMs: number;
	/** Whether the agent socket is currently connected and can carry question frames. */
	isConnected: () => boolean;
	now?: () => number;
}

interface PendingQuestion {
	view: QuestionRequestView;
	resolve: (answer: string) => void;
	timer: NodeJS.Timeout;
}

/**
 * Bridges Cline's `ask_question` tool executor to the relay: forwards each question to the
 * server as a `question.request` frame and resolves when the browser answers
 * (`question.response` → {@link resolve}), the timeout fires, or the agent disconnects
 * ({@link cancelAll} / {@link cancelSession}). Never rejects: a timeout, cancel or missing
 * connection resolves with an empty string, which Cline's runtime reports to the model as
 * "the user did not answer".
 */
export class QuestionBroker {
	private readonly pendingById = new Map<string, PendingQuestion>();

	constructor(
		private readonly send: (frame: AgentToServerFrame) => void,
		private readonly opts: QuestionBrokerOptions,
	) {}

	private now(): number {
		return this.opts.now?.() ?? Date.now();
	}

	requestQuestion(
		sessionId: string,
		question: string,
		options: string[],
		timeoutMs: number = this.opts.timeoutMs,
	): Promise<string> {
		if (!this.opts.isConnected()) return Promise.resolve("");

		const questionId = `question_${randomUUID()}`;
		const requestedAt = this.now();
		const view: QuestionRequestView = {
			questionId,
			sessionId,
			question,
			options: [...options],
			requestedAt,
			expiresAt: requestedAt + timeoutMs,
		};

		return new Promise<string>((resolve) => {
			const timer = setTimeout(() => {
				const pending = this.pendingById.get(questionId);
				if (!pending) return;
				this.pendingById.delete(questionId);
				pending.resolve("");
			}, timeoutMs);
			timer.unref?.();

			this.pendingById.set(questionId, { view, resolve, timer });
			this.send({
				t: "question.request",
				questionId: view.questionId,
				sessionId: view.sessionId,
				question: view.question,
				options: view.options,
				requestedAt: view.requestedAt,
				expiresAt: view.expiresAt,
			});
		});
	}

	/** Resolves a pending question from a `question.response` frame; `false` when unknown. */
	resolve(questionId: string, answer: string, _answeredBy?: string): boolean {
		const pending = this.pendingById.get(questionId);
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pendingById.delete(questionId);
		pending.resolve(answer);
		return true;
	}

	/** Resolves every pending question for a session with `""` (session stop/abort). */
	cancelSession(sessionId: string): void {
		for (const [questionId, pending] of [...this.pendingById]) {
			if (pending.view.sessionId !== sessionId) continue;
			clearTimeout(pending.timer);
			this.pendingById.delete(questionId);
			pending.resolve("");
		}
	}

	/** Resolves every pending question with `""` (socket loss / shutdown). Sends no frames. */
	cancelAll(_reason: string): void {
		for (const pending of this.pendingById.values()) {
			clearTimeout(pending.timer);
			pending.resolve("");
		}
		this.pendingById.clear();
	}

	/** Snapshot of in-flight questions for the `questions.pending` RPC. */
	pending(): QuestionRequestView[] {
		return Array.from(this.pendingById.values(), (pending) => ({
			...pending.view,
			options: [...pending.view.options],
		}));
	}
}
