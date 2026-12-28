import type { AgentRpcResult } from "@cline-remote/protocol";
import { useEffect, useMemo, useState } from "react";
import { diffLines, summarizeDiff } from "../lib/diff";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

type CompareResult = AgentRpcResult<"sessions.compareCheckpoint">;
type FileDiff = CompareResult["diffs"][number];

export interface CheckpointDiffDialogProps {
	sessionId: string;
	runCount: number;
	onClose: () => void;
}

interface FileStatusBadge {
	label: string;
	className: string;
}

function fileStatus(diff: FileDiff): FileStatusBadge {
	if (diff.leftContent === diff.rightContent) {
		return { label: "unchanged", className: "bg-slate-800 text-slate-400" };
	}
	if (diff.leftContent.length === 0) {
		return { label: "new", className: "bg-emerald-950/70 text-emerald-300" };
	}
	if (diff.rightContent.length === 0) {
		return { label: "deleted", className: "bg-red-950/70 text-red-300" };
	}
	return { label: "modified", className: "bg-amber-950/70 text-amber-300" };
}

const LINE_STYLES = {
	same: "text-slate-400",
	add: "bg-emerald-950/50 text-emerald-200",
	remove: "bg-red-950/50 text-red-200",
} as const;

const LINE_SIGNS = { same: " ", add: "+", remove: "-" } as const;

function FileDiffSection({ diff, defaultOpen }: { diff: FileDiff; defaultOpen: boolean }) {
	const { lines, summary, status } = useMemo(() => {
		const computed = diffLines(diff.leftContent, diff.rightContent);
		return {
			lines: computed,
			summary: summarizeDiff(computed),
			status: fileStatus(diff),
		};
	}, [diff]);

	return (
		<details
			open={defaultOpen}
			className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950/40"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs hover:bg-slate-800/60">
				<span className="min-w-0 flex-1 truncate font-mono text-slate-200" title={diff.filePath}>
					{diff.filePath}
				</span>
				<span
					className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${status.className}`}
				>
					{status.label}
				</span>
				<span className="shrink-0 font-mono text-[11px] text-emerald-400">+{summary.added}</span>
				<span className="shrink-0 font-mono text-[11px] text-red-400">−{summary.removed}</span>
			</summary>
			<div className="max-h-96 overflow-auto border-t border-slate-800 bg-slate-950/80">
				{lines.length === 0 ? (
					<p className="px-3 py-2 text-xs italic text-slate-500">No textual differences.</p>
				) : (
					<div className="min-w-max py-1 font-mono text-[11px] leading-relaxed">
						{lines.map((line, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no stable identity.
							<div key={index} className={`flex px-1 ${LINE_STYLES[line.type]}`}>
								<span
									aria-hidden="true"
									className="w-4 shrink-0 select-none text-center opacity-70"
								>
									{LINE_SIGNS[line.type]}
								</span>
								<span className="whitespace-pre pr-2">
									{line.text.length > 0 ? line.text : " "}
								</span>
							</div>
						))}
					</div>
				)}
			</div>
		</details>
	);
}

/**
 * Compares the workspace against a checkpoint and renders the agent-truncated per-file diff
 * (lazy: the compare RPC only runs while the dialog is open).
 */
export function CheckpointDiffDialog({ sessionId, runCount, onClose }: CheckpointDiffDialogProps) {
	const compareCheckpoint = useAppStore((state) => state.actions.compareCheckpoint);
	const [result, setResult] = useState<CompareResult | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | undefined>(undefined);
	const [attempt, setAttempt] = useState(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` triggers a retry fetch.
	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(undefined);
		setResult(undefined);
		void compareCheckpoint(sessionId, runCount)
			.then((value) => {
				if (!cancelled) setResult(value);
			})
			.catch((err: unknown) => {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : "Unable to compare the checkpoint.");
				}
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [compareCheckpoint, sessionId, runCount, attempt]);

	return (
		<DialogFrame
			title={`Compare checkpoint #${runCount}`}
			onClose={onClose}
			maxWidthClass="max-w-3xl"
		>
			<div className="space-y-3">
				{loading && <p className="py-4 text-center text-xs text-slate-500">Loading diff…</p>}

				{error !== undefined && (
					<div className="space-y-2">
						<p
							role="alert"
							className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
						>
							{error}
						</p>
						<button
							type="button"
							onClick={() => setAttempt((current) => current + 1)}
							className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
						>
							Try again
						</button>
					</div>
				)}

				{result !== undefined && (
					<>
						<div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
							<span className="text-slate-300">Checkpoint #{result.checkpoint.runCount}</span>
							<span aria-hidden="true">·</span>
							<span>{new Date(result.checkpoint.createdAt).toLocaleString()}</span>
							{result.checkpoint.kind !== undefined && (
								<span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
									{result.checkpoint.kind}
								</span>
							)}
							<span
								className="ml-auto truncate font-mono text-[11px] text-slate-500"
								title={result.cwd}
							>
								{result.cwd}
							</span>
						</div>

						{result.truncated && (
							<p className="rounded-lg border border-amber-700/60 bg-amber-950/60 px-3 py-2 text-xs text-amber-200">
								The diff is large: the agent capped it at 50 files and 200 KiB per side. Some files
								or content are omitted.
							</p>
						)}

						{result.diffs.length === 0 ? (
							<p className="py-6 text-center text-xs text-slate-500">
								No changes between this checkpoint and the current workspace.
							</p>
						) : (
							<>
								<p className="text-xs text-slate-500">
									{result.diffs.length} file{result.diffs.length === 1 ? "" : "s"} changed since
									this checkpoint.
								</p>
								<div className="space-y-2">
									{result.diffs.map((diff, index) => (
										<FileDiffSection key={diff.filePath} diff={diff} defaultOpen={index === 0} />
									))}
								</div>
							</>
						)}
					</>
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
