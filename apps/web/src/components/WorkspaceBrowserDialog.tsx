import type { WorkspaceDirsResult } from "@cline-remote/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { copyWithFeedback } from "../lib/clipboard";
import { openContextMenuFromEvent } from "../lib/context-menu";
import { useAppStore } from "../lib/store";
import { buildBreadcrumbs } from "../lib/workspace-browse";
import { DialogFrame } from "./AddMachineDialog";

function FolderIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="14"
			height="14"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			aria-hidden="true"
			className="shrink-0 text-mint-400"
		>
			<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
		</svg>
	);
}

export interface WorkspaceBrowserDialogProps {
	open: boolean;
	machineId: string;
	/** Directory to open first (e.g. the typed custom path); defaults to the agent's home. */
	initialPath?: string;
	onClose: () => void;
	/** Called with the absolute path of the chosen folder. */
	onSelect: (path: string) => void;
}

/**
 * Remote folder picker: browses directories on the agent machine through the `workspace.dirs`
 * RPC (directories only) and returns the selected absolute path.
 */
export function WorkspaceBrowserDialog({
	open,
	machineId,
	initialPath,
	onClose,
	onSelect,
}: WorkspaceBrowserDialogProps) {
	const listWorkspaceDirs = useAppStore((state) => state.actions.listWorkspaceDirs);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const [listing, setListing] = useState<WorkspaceDirsResult | undefined>(undefined);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const requestSeq = useRef(0);

	const navigate = useCallback(
		async (target?: string): Promise<boolean> => {
			const seq = ++requestSeq.current;
			setLoading(true);
			setError(undefined);
			try {
				const result = await listWorkspaceDirs(machineId, target);
				if (seq !== requestSeq.current) return false;
				setListing(result);
				return true;
			} catch (err) {
				if (seq !== requestSeq.current) return false;
				setError(err instanceof Error ? err.message : "Unable to open the folder.");
				return false;
			} finally {
				if (seq === requestSeq.current) setLoading(false);
			}
		},
		[listWorkspaceDirs, machineId],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reopening (or a new start path) reloads the listing.
	useEffect(() => {
		if (!open) return;
		setListing(undefined);
		setError(undefined);
		setLoading(false);
		void (async () => {
			// Start at the typed path when it is browsable, otherwise fall back to the home directory.
			const start = initialPath?.trim() ?? "";
			if (start.length > 0 && (await navigate(start))) return;
			await navigate(undefined);
		})();
	}, [open, initialPath]);

	if (!open) return null;

	const crumbs = listing !== undefined ? buildBreadcrumbs(listing.path) : [];

	return (
		<DialogFrame title="Choose a folder on the machine" onClose={onClose}>
			<div className="space-y-3">
				<div className="flex items-center gap-1.5">
					<button
						type="button"
						onClick={() => listing?.parent !== undefined && void navigate(listing.parent)}
						disabled={listing?.parent === undefined || loading}
						className="shrink-0 rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
					>
						↑ Up
					</button>
					<nav
						aria-label="Current folder"
						className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs"
					>
						{crumbs.map((crumb, index) => (
							<span key={crumb.path} className="inline-flex items-center gap-1">
								{index > 0 && <span className="text-slate-600">/</span>}
								<button
									type="button"
									onClick={() => void navigate(crumb.path)}
									className="max-w-40 truncate rounded px-1 py-0.5 font-mono text-slate-300 hover:bg-slate-800 hover:text-mint-300 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
								>
									{crumb.label}
								</button>
							</span>
						))}
					</nav>
				</div>

				{listing !== undefined && (
					<p className="break-all font-mono text-[11px] text-slate-500">{listing.path}</p>
				)}

				{listing?.shortcuts !== undefined && listing.shortcuts.length > 0 && (
					<div className="flex flex-wrap gap-1.5">
						{listing.shortcuts.map((shortcut) => (
							<button
								key={`${shortcut.label}:${shortcut.path}`}
								type="button"
								title={shortcut.path}
								onClick={() => void navigate(shortcut.path)}
								className="max-w-44 truncate rounded-full border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300 hover:border-mint-700 hover:text-mint-300 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:px-3"
							>
								{shortcut.label}
							</button>
						))}
					</div>
				)}

				{error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
					>
						{error}
					</p>
				)}

				<div className="max-h-64 min-h-32 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950">
					{loading && listing === undefined ? (
						<p className="px-3 py-6 text-center text-xs text-slate-500">Loading…</p>
					) : listing === undefined ? null : listing.entries.length === 0 ? (
						<p className="px-3 py-6 text-center text-xs text-slate-500">No subdirectories.</p>
					) : (
						<ul className="divide-y divide-slate-800/60">
							{listing.entries.map((entry) => (
								<li key={entry.path}>
									<button
										type="button"
										onClick={() => void navigate(entry.path)}
										onContextMenu={(event) =>
											openContextMenuFromEvent(
												event,
												[
													{
														type: "item",
														id: "copy-folder",
														label: "Copy folder path",
														onSelect: () => copyWithFeedback(entry.path, "folder path", pushToast),
													},
												],
												{ ariaLabel: `Folder ${entry.name} actions` },
											)
										}
										className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-200 hover:bg-slate-800 pointer-coarse:min-h-11"
									>
										<FolderIcon />
										<span className="min-w-0 flex-1 truncate">{entry.name}</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</div>

				{listing?.truncated === true && (
					<p className="text-[11px] text-amber-400">
						Showing the first {listing.entries.length} folders — type the path instead to reach
						deeper folders.
					</p>
				)}

				<div className="flex items-center justify-between gap-2">
					{loading && listing !== undefined ? (
						<span className="text-[11px] text-slate-500">Loading…</span>
					) : (
						<span />
					)}
					<div className="flex gap-2">
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
						>
							Cancel
						</button>
						<button
							type="button"
							disabled={listing === undefined || loading}
							onClick={() => {
								if (listing !== undefined) onSelect(listing.path);
							}}
							className="rounded-lg bg-mint-400 px-3 py-1.5 text-sm font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
						>
							Select this folder
						</button>
					</div>
				</div>
			</div>
		</DialogFrame>
	);
}
