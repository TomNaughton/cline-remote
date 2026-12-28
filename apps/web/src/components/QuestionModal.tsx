import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { shortId } from "../lib/format";
import { can } from "../lib/roles";
import { useAppStore } from "../lib/store";
import { useFocusTrap } from "../lib/use-focus-trap";

export interface QuestionModalProps {
	machineId: string;
	questionId: string;
	sessionId: string;
	question: string;
	options: string[];
	expiresAt: number;
	/** Shown as "1 of N" with prev/next when several questions are pending. */
	position?: { index: number; total: number };
	onPrev?: () => void;
	onNext?: () => void;
}

function formatCountdown(ms: number): string {
	const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Focus-trapped `ask_question` prompt with selectable options, a Skip action (sends `""` so the
 * model is told the user did not answer) and a countdown. Keyboard 1–5 selects an option.
 */
export function QuestionModal({
	machineId,
	questionId,
	sessionId,
	question,
	options,
	expiresAt,
	position,
	onPrev,
	onNext,
}: QuestionModalProps) {
	const machineName = useAppStore(
		(state) => state.machines.find((item) => item.id === machineId)?.name ?? machineId,
	);
	const sessionTitle = useAppStore((state) => {
		const session = state.sessionsByMachine[machineId]?.find(
			(item) => item.sessionId === sessionId,
		);
		return session?.title?.trim() || shortId(sessionId);
	});
	const selectSession = useAppStore((state) => state.actions.selectSession);
	const respondQuestion = useAppStore((state) => state.actions.respondQuestion);
	const role = useAppStore((state) => state.auth.user?.role);
	const canRespond = can(role, "question.respond");

	const dialogRef = useRef<HTMLDivElement>(null);
	const [now, setNow] = useState(() => Date.now());
	const [submitting, setSubmitting] = useState(false);

	const remainingMs = Math.max(0, expiresAt - now);
	const expired = remainingMs <= 0;
	const urgent = remainingMs < 60_000;

	// Trap focus inside the dialog; Escape is intentionally a no-op (use Skip to dismiss).
	useFocusTrap(true, dialogRef, () => undefined);

	useEffect(() => {
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 500);
		return () => clearInterval(timer);
	}, []);

	const respond = async (answer: string) => {
		if (submitting || expired || !canRespond) return;
		setSubmitting(true);
		try {
			await respondQuestion(questionId, answer);
		} finally {
			setSubmitting(false);
		}
	};

	// Keyboard shortcuts 1–5 pick the matching option.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			if (event.key < "1" || event.key > "5") return;
			const index = Number(event.key) - 1;
			const option = options[index];
			if (option === undefined) return;
			event.preventDefault();
			void respond(option);
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	});

	return createPortal(
		<div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4">
			<div className="absolute inset-0 bg-black/70" aria-hidden="true" />
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="question-title"
				tabIndex={-1}
				className="relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl outline-none"
			>
				<div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
					<div className="min-w-0">
						<h2 id="question-title" className="text-sm font-semibold text-slate-100">
							Cline has a question
						</h2>
						<button
							type="button"
							onClick={() => void selectSession(machineId, sessionId)}
							title="Open this session"
							className="mt-1 block max-w-full truncate text-left text-xs text-slate-400 hover:text-mint-300 hover:underline"
						>
							{machineName} · {sessionTitle}
						</button>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{position !== undefined && (
							<div className="flex items-center gap-1 text-xs text-slate-400">
								<button
									type="button"
									onClick={onPrev}
									aria-label="Previous question"
									disabled={onPrev === undefined}
									className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
								>
									‹
								</button>
								<span>
									{position.index + 1} of {position.total}
								</span>
								<button
									type="button"
									onClick={onNext}
									aria-label="Next question"
									disabled={onNext === undefined}
									className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
								>
									›
								</button>
							</div>
						)}
						<span
							title="Time until this question expires"
							className={`rounded-md px-2 py-1 font-mono text-sm font-semibold ${
								expired || urgent ? "bg-red-950/70 text-red-300" : "bg-slate-800 text-slate-300"
							}`}
						>
							{formatCountdown(remainingMs)}
						</span>
					</div>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
					<p className="mb-3 whitespace-pre-wrap break-words text-sm text-slate-100">{question}</p>
					<div className="flex flex-col gap-2">
						{options.map((option, index) => (
							<button
								key={option}
								type="button"
								onClick={() => void respond(option)}
								disabled={submitting || expired || !canRespond}
								className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-left text-sm text-slate-100 hover:border-mint-500 hover:bg-slate-800 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								<span className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-slate-600 font-mono text-xs text-slate-400">
									{index + 1}
								</span>
								<span className="min-w-0 break-words">{option}</span>
							</button>
						))}
					</div>
				</div>

				<div className="flex flex-col-reverse gap-2 border-t border-slate-800 px-4 py-3 sm:flex-row sm:items-center sm:justify-end">
					{!canRespond && !expired && (
						<p className="text-xs text-slate-400 sm:mr-auto">
							Viewer role — read only. Waiting for an operator or admin to answer.
						</p>
					)}
					{expired ? (
						<p className="text-xs text-red-300 sm:mr-auto">
							Expired — waiting for the server to resolve this question…
						</p>
					) : (
						<>
							<button
								type="button"
								onClick={() => void respond("")}
								disabled={submitting || !canRespond}
								className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 pointer-coarse:min-h-11 sm:mr-auto"
							>
								Skip
							</button>
							<span className="hidden text-xs text-slate-500 sm:inline">
								Press 1–{Math.min(5, options.length)} to choose
							</span>
						</>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
