import type { SessionSummary } from "@cline-remote/protocol";
import { shortId } from "../lib/format";
import { DialogFrame } from "./AddMachineDialog";

export interface SessionCheckpointsDialogProps {
	session: SessionSummary;
	onCompare: (runCount: number) => void;
	onRestore: (runCount: number) => void;
	onClose: () => void;
}

/** Lists a session's checkpoint history with Compare / Restore actions. */
export function SessionCheckpointsDialog({
	session,
	onCompare,
	onRestore,
	onClose,
}: SessionCheckpointsDialogProps) {
	const history = [...(session.checkpoints?.history ?? [])].sort(
		(left, right) => right.runCount - left.runCount,
	);
	const title = session.title?.trim() || shortId(session.sessionId);

	return (
		<DialogFrame title={`Checkpoints — ${title}`} onClose={onClose}>
			<div className="space-y-3">
				{history.length === 0 ? (
					<p className="py-4 text-center text-xs text-slate-500">
						No checkpoints recorded for this session.
					</p>
				) : (
					<ul className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-950/40">
						{history.map((checkpoint) => (
							<li
								key={checkpoint.runCount}
								className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs"
							>
								<span className="font-medium text-slate-200">#{checkpoint.runCount}</span>
								<span className="text-slate-500">
									{new Date(checkpoint.createdAt).toLocaleString()}
								</span>
								{checkpoint.kind !== undefined && (
									<span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
										{checkpoint.kind}
									</span>
								)}
								<span className="ml-auto flex gap-1.5">
									<button
										type="button"
										onClick={() => onCompare(checkpoint.runCount)}
										className="rounded-md border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
									>
										Compare
									</button>
									<button
										type="button"
										onClick={() => onRestore(checkpoint.runCount)}
										className="rounded-md border border-red-900 px-2 py-1 text-[11px] font-medium text-red-300 hover:bg-red-950/60 hover:text-red-200 pointer-coarse:min-h-11"
									>
										Restore…
									</button>
								</span>
							</li>
						))}
					</ul>
				)}
				<div className="flex justify-end">
					<button
						type="button"
						onClick={onClose}
						className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
					>
						Close
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
