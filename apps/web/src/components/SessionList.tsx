import type { SessionSummary } from "@cline-remote/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatCost, formatRelativeTime, shortId } from "../lib/format";
import { groupSessionsByWorkspace } from "../lib/session-groups";
import { useAppStore } from "../lib/store";

function SpinnerDot() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="10"
			height="10"
			fill="none"
			stroke="currentColor"
			strokeWidth="3"
			aria-hidden="true"
			className="animate-spin"
		>
			<path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round" />
		</svg>
	);
}

function StatusChip({ status }: { status?: string }) {
	if (status === undefined || status.length === 0) return null;
	if (status === "running") {
		return (
			<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-950/70 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 pointer-coarse:text-xs">
				<SpinnerDot />
				running
			</span>
		);
	}
	const className =
		status === "completed"
			? "bg-emerald-950/70 text-emerald-300"
			: status === "error"
				? "bg-red-950/70 text-red-300"
				: "bg-slate-800 text-slate-400";
	return (
		<span
			className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium pointer-coarse:text-xs ${className}`}
		>
			{status}
		</span>
	);
}

function TrashIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="13"
			height="13"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			aria-hidden="true"
		>
			<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
	return (
		<svg
			viewBox="0 0 24 24"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			aria-hidden="true"
			className={`shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
		>
			<path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

function FolderIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="13"
			height="13"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			aria-hidden="true"
			className="shrink-0 text-sky-400"
		>
			<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
		</svg>
	);
}

const COLLAPSED_GROUPS_STORAGE_PREFIX = "cline-remote.session-groups:";

/** Collapsed workspace groups for a machine, remembered across reloads and the mobile drawer. */
function readCollapsedGroups(machineId: string | undefined): ReadonlySet<string> {
	if (machineId === undefined || typeof window === "undefined") return new Set();
	try {
		const raw = window.localStorage.getItem(`${COLLAPSED_GROUPS_STORAGE_PREFIX}${machineId}`);
		if (raw === null) return new Set();
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return new Set();
		return new Set(parsed.filter((value): value is string => typeof value === "string"));
	} catch {
		return new Set();
	}
}

function writeCollapsedGroups(machineId: string, collapsed: ReadonlySet<string>): void {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(
			`${COLLAPSED_GROUPS_STORAGE_PREFIX}${machineId}`,
			JSON.stringify([...collapsed]),
		);
	} catch {
		// Storage unavailable (private mode / quota): collapsing still works for this page.
	}
}

interface SessionRowProps {
	session: SessionSummary;
	selected: boolean;
	disabledReason?: string;
	armed: boolean;
	deleting: boolean;
	onSelect: () => void;
	onArm: () => void;
	onCancelArm: () => void;
	onConfirmDelete: () => void;
}

function SessionRow({
	session,
	selected,
	disabledReason,
	armed,
	deleting,
	onSelect,
	onArm,
	onCancelArm,
	onConfirmDelete,
}: SessionRowProps) {
	const title = session.title?.trim() || shortId(session.sessionId);
	const modelLine = [session.providerId, session.modelId].filter(Boolean).join(" / ");
	const cost = formatCost(session.usage?.totalCost);
	return (
		<div
			className={`group rounded-lg border px-2.5 py-2 transition ${
				selected
					? "border-sky-700/70 bg-slate-800/80"
					: "border-transparent hover:border-slate-800 hover:bg-slate-800/40"
			}`}
		>
			<div className="flex items-start gap-1.5">
				<button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
					<div className="flex items-center gap-1.5">
						<span className="min-w-0 flex-1 truncate text-sm text-slate-100">{title}</span>
						<StatusChip status={session.status} />
					</div>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 pointer-coarse:text-xs">
						{modelLine.length > 0 && <span className="truncate font-mono">{modelLine}</span>}
						{session.updatedAt !== undefined && (
							<span className="shrink-0">{formatRelativeTime(session.updatedAt)}</span>
						)}
						{cost !== "" && <span className="shrink-0 font-mono">{cost}</span>}
					</div>
				</button>
				{armed ? (
					<div className="flex shrink-0 items-center gap-1 text-[11px]">
						<button
							type="button"
							onClick={onConfirmDelete}
							disabled={deleting}
							className="rounded bg-red-600 px-1.5 py-0.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:px-3"
						>
							{deleting ? "…" : "Delete"}
						</button>
						<button
							type="button"
							onClick={onCancelArm}
							disabled={deleting}
							className="rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700 disabled:opacity-50 pointer-coarse:min-h-11 pointer-coarse:px-3"
						>
							Cancel
						</button>
					</div>
				) : (
					<button
						type="button"
						aria-label={`Delete session ${title}`}
						title={disabledReason ?? "Delete session"}
						disabled={disabledReason !== undefined}
						onClick={onArm}
						className="shrink-0 rounded p-1 text-slate-600 hover:bg-slate-700 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center"
					>
						<TrashIcon />
					</button>
				)}
			</div>
		</div>
	);
}

const EMPTY_SESSIONS: SessionSummary[] = [];

/**
 * Sessions for the selected machine, grouped by workspace in expandable sections, with
 * selection, new-session and inline delete confirm.
 */
export function SessionList({ onNavigate }: { onNavigate?: () => void }) {
	const selectedMachineId = useAppStore((state) => state.selectedMachineId);
	const machineId = selectedMachineId;
	const machine = useAppStore((state) =>
		state.machines.find((item) => item.id === state.selectedMachineId),
	);
	const sessions = useAppStore((state) =>
		state.selectedMachineId !== undefined
			? (state.sessionsByMachine[state.selectedMachineId] ?? EMPTY_SESSIONS)
			: EMPTY_SESSIONS,
	);
	const activeSessionId = useAppStore((state) => state.activeSessionId);
	const streaming = useAppStore((state) => state.chat.streaming);
	const selectSession = useAppStore((state) => state.actions.selectSession);
	const newSession = useAppStore((state) => state.actions.newSession);
	const deleteSession = useAppStore((state) => state.actions.deleteSession);
	const refreshSessions = useAppStore((state) => state.actions.refreshSessions);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const [armedId, setArmedId] = useState<string | undefined>(undefined);
	const [deletingId, setDeletingId] = useState<string | undefined>(undefined);
	const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() =>
		readCollapsedGroups(machineId),
	);
	const persistedMachineRef = useRef<string | undefined>(machineId);

	const groups = useMemo(() => groupSessionsByWorkspace(sessions), [sessions]);
	const activeGroupKey = useMemo(() => {
		if (activeSessionId === undefined) return undefined;
		return groups.find((group) =>
			group.sessions.some((session) => session.sessionId === activeSessionId),
		)?.key;
	}, [groups, activeSessionId]);

	// Load the persisted collapse state when the selected machine changes; save it otherwise.
	useEffect(() => {
		if (persistedMachineRef.current !== machineId) {
			persistedMachineRef.current = machineId;
			setCollapsedGroups(readCollapsedGroups(machineId));
			return;
		}
		if (machineId !== undefined) writeCollapsedGroups(machineId, collapsedGroups);
	}, [machineId, collapsedGroups]);

	// Never leave the active session hidden in a collapsed group (e.g. a new session created in
	// a group the user had collapsed); collapsing the group afterwards is still allowed.
	useEffect(() => {
		if (activeGroupKey === undefined) return;
		setCollapsedGroups((current) => {
			if (!current.has(activeGroupKey)) return current;
			const next = new Set(current);
			next.delete(activeGroupKey);
			return next;
		});
	}, [activeGroupKey]);

	const online = machine?.online ?? false;
	const wasOnline = useRef(online);
	useEffect(() => {
		if (online && !wasOnline.current && machineId !== undefined) {
			void refreshSessions(machineId);
		}
		wasOnline.current = online;
	}, [online, machineId, refreshSessions]);

	if (machineId === undefined) return null;

	const toggleGroup = (key: string) => {
		setCollapsedGroups((current) => {
			const next = new Set(current);
			if (next.has(key)) {
				next.delete(key);
			} else {
				next.add(key);
			}
			return next;
		});
	};

	const handleDelete = async (sessionId: string) => {
		setDeletingId(sessionId);
		try {
			await deleteSession(sessionId);
			setArmedId(undefined);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to delete the session.");
		} finally {
			setDeletingId(undefined);
		}
	};

	const disabledReasonFor = (session: SessionSummary): string | undefined => {
		if (!online) return "Machine is offline";
		if (streaming && session.sessionId === activeSessionId) {
			return "Stop the running turn before deleting";
		}
		return undefined;
	};

	return (
		<section className="flex flex-col">
			<div className="flex items-center justify-between px-4 py-3">
				<h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Sessions</h2>
				<button
					type="button"
					onClick={() => newSession()}
					className="inline-flex items-center rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
				>
					+ New session
				</button>
			</div>
			<div className="space-y-1.5 px-2 pb-3">
				{sessions.length === 0 && (
					<p className="px-2 py-3 text-xs text-slate-500">
						{machine?.online
							? "No sessions yet. Start one from the composer."
							: "No sessions loaded."}
					</p>
				)}
				{groups.map((group, groupIndex) => {
					const expanded = !collapsedGroups.has(group.key);
					const listId = `session-group-${machineId}-${groupIndex}`;
					return (
						<div key={group.key}>
							<button
								type="button"
								aria-expanded={expanded}
								aria-controls={listId}
								title={group.workspaceRoot ?? group.label}
								onClick={() => toggleGroup(group.key)}
								className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-slate-400 transition-colors hover:bg-slate-800/60 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								<ChevronIcon expanded={expanded} />
								<FolderIcon />
								<span className="min-w-0 flex-1 truncate">{group.label}</span>
								<span className="shrink-0 rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 pointer-coarse:text-xs">
									{group.sessions.length}
								</span>
							</button>
							<div id={listId} hidden={!expanded} className="mt-1 space-y-1 pl-1.5">
								{group.sessions.map((session) => (
									<SessionRow
										key={session.sessionId}
										session={session}
										selected={session.sessionId === activeSessionId}
										disabledReason={disabledReasonFor(session)}
										armed={armedId === session.sessionId}
										deleting={deletingId === session.sessionId}
										onSelect={() => {
											void selectSession(machineId, session.sessionId);
											onNavigate?.();
										}}
										onArm={() => setArmedId(session.sessionId)}
										onCancelArm={() => setArmedId(undefined)}
										onConfirmDelete={() => void handleDelete(session.sessionId)}
									/>
								))}
							</div>
						</div>
					);
				})}
			</div>
		</section>
	);
}
