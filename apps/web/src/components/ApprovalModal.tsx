import type { ApprovalRequestView } from "@cline-remote/protocol";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { prettyJson, shortId } from "../lib/format";
import { can } from "../lib/roles";
import { useAppStore } from "../lib/store";

const FOCUSABLE_SELECTOR =
	'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ApprovalModalProps {
	machineId: string;
	approvalId: string;
	sessionId: string;
	request: ApprovalRequestView;
	expiresAt: number;
	/** Shown as "1 of N" with prev/next when several approvals are pending. */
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
 * Focus-trapped approval prompt with countdown. Portal-rendered; Esc is intentionally ignored
 * (the request must be approved, rejected, expired or resolved elsewhere).
 */
export function ApprovalModal({
	machineId,
	approvalId,
	sessionId,
	request,
	expiresAt,
	position,
	onPrev,
	onNext,
}: ApprovalModalProps) {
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
	const respondApproval = useAppStore((state) => state.actions.respondApproval);
	const role = useAppStore((state) => state.auth.user?.role);
	const canRespond = can(role, "approval.respond");

	const dialogRef = useRef<HTMLDivElement>(null);
	const reasonRef = useRef<HTMLInputElement>(null);
	const [now, setNow] = useState(() => Date.now());
	const [rejecting, setRejecting] = useState(false);
	const [reason, setReason] = useState("");
	const [submitting, setSubmitting] = useState(false);

	const remainingMs = Math.max(0, expiresAt - now);
	const expired = remainingMs <= 0;
	const urgent = remainingMs < 60_000;

	useEffect(() => {
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 500);
		return () => clearInterval(timer);
	}, []);

	// Focus trap: focus the first control, cycle Tab inside the dialog, swallow Esc.
	useEffect(() => {
		const previouslyFocused = document.activeElement as HTMLElement | null;
		const node = dialogRef.current;
		const focusables = (): HTMLElement[] =>
			Array.from(node?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []).filter(
				(element) => element.offsetParent !== null,
			);
		(focusables()[0] ?? node)?.focus();

		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			if (event.key !== "Tab") return;
			const items = focusables();
			const first = items[0];
			const last = items[items.length - 1];
			if (!first || !last) return;
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("keydown", onKeyDown, true);
			previouslyFocused?.focus?.();
		};
	}, []);

	useEffect(() => {
		if (rejecting) reasonRef.current?.focus();
	}, [rejecting]);

	const respond = async (approved: boolean, rejectReason?: string) => {
		if (submitting || !canRespond) return;
		setSubmitting(true);
		try {
			await respondApproval(approvalId, approved, rejectReason);
		} finally {
			setSubmitting(false);
		}
	};

	return createPortal(
		<div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4">
			<div className="absolute inset-0 bg-black/70" aria-hidden="true" />
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="approval-title"
				tabIndex={-1}
				className="relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl outline-none"
			>
				<div className="flex items-start justify-between gap-3 border-b border-slate-800 px-4 py-3">
					<div className="min-w-0">
						<h2 id="approval-title" className="text-sm font-semibold text-slate-100">
							Tool approval required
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
									aria-label="Previous approval"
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
									aria-label="Next approval"
									disabled={onNext === undefined}
									className="rounded border border-slate-700 px-1.5 py-0.5 hover:bg-slate-800 disabled:opacity-40 pointer-coarse:min-h-11 pointer-coarse:min-w-11"
								>
									›
								</button>
							</div>
						)}
						<span
							title="Time until this request expires"
							className={`rounded-md px-2 py-1 font-mono text-sm font-semibold ${
								expired || urgent ? "bg-red-950/70 text-red-300" : "bg-slate-800 text-slate-300"
							}`}
						>
							{formatCountdown(remainingMs)}
						</span>
					</div>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
					<div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
						Tool
					</div>
					<p className="mb-3 break-words font-mono text-sm text-slate-100">{request.toolName}</p>
					{request.toolName === "spawn_agent" && (
						<p className="mb-3 rounded-md border border-amber-900/60 bg-amber-950/40 px-2.5 py-1.5 text-xs text-amber-200">
							Approving <code className="font-mono">spawn_agent</code> approves every action the
							subagent performs for this task — subagents do not ask for separate approvals.
						</p>
					)}
					<div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
						Input
					</div>
					<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-xs text-slate-300">
						{prettyJson(request.input, 20_000)}
					</pre>
					{rejecting && (
						<div className="mt-3">
							<label htmlFor="approval-reason" className="block text-xs font-medium text-slate-400">
								Reason for rejecting (optional)
							</label>
							<input
								id="approval-reason"
								ref={reasonRef}
								value={reason}
								onChange={(event) => setReason(event.target.value)}
								maxLength={2000}
								placeholder="e.g. wrong file"
								disabled={submitting}
								className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11"
							/>
						</div>
					)}
				</div>

				<div className="flex flex-col-reverse gap-2 border-t border-slate-800 px-4 py-3 sm:flex-row sm:items-center sm:justify-end">
					{!canRespond && !expired && (
						<p className="text-xs text-slate-400 sm:mr-auto">
							Viewer role — read only. Waiting for an operator or admin to decide.
						</p>
					)}
					{expired ? (
						<p className="text-xs text-red-300 sm:mr-auto">
							Expired — waiting for the server to resolve this request…
						</p>
					) : rejecting ? (
						<>
							<button
								type="button"
								onClick={() => {
									setRejecting(false);
									setReason("");
								}}
								disabled={submitting}
								className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								Cancel
							</button>
							<button
								type="button"
								onClick={() => void respond(false, reason.trim() || undefined)}
								disabled={submitting || !canRespond}
								className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{reason.trim().length > 0 ? "Reject with reason" : "Reject"}
							</button>
						</>
					) : (
						<>
							<button
								type="button"
								onClick={() => setRejecting(true)}
								disabled={submitting || !canRespond}
								className="rounded-lg border border-red-800 px-4 py-2 text-sm font-semibold text-red-300 hover:bg-red-950/60 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								Reject
							</button>
							<button
								type="button"
								onClick={() => void respond(true)}
								disabled={submitting || !canRespond}
								className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{submitting ? "Approving…" : "Approve"}
							</button>
						</>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
