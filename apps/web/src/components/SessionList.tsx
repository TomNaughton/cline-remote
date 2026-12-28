import type { SessionSearchHit, SessionSummary } from "@cline-remote/protocol";
import {
	type FormEvent,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { copyWithFeedback } from "../lib/clipboard";
import {
	type ContextMenuItem,
	isContextMenuKeyEvent,
	openContextMenuAtRect,
	openContextMenuFromEvent,
	useContextMenuStore,
} from "../lib/context-menu";
import { downloadTextFile, sessionExportFileName } from "../lib/download";
import { formatCost, formatRelativeTime, shortId } from "../lib/format";
import { groupSessionsByWorkspace, type SessionGroup } from "../lib/session-groups";
import { sessionMenuAvailability } from "../lib/session-menu";
import { highlightSegments, mergeSearchHits } from "../lib/session-search";
import { useAppStore } from "../lib/store";
import { transcriptToHtml } from "../lib/transcript";
import { isUnderClineWorktrees, worktreeBadgeTitle } from "../lib/worktree";
import { DialogFrame } from "./AddMachineDialog";
import { CheckpointDiffDialog } from "./CheckpointDiffDialog";
import { CheckpointRestoreDialog } from "./CheckpointRestoreDialog";
import { SessionCheckpointsDialog } from "./SessionCheckpointsDialog";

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
			<span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-mint-950/70 px-1.5 py-0.5 text-[10px] font-medium text-mint-300 pointer-coarse:text-xs">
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

/** Renders a hub content-search snippet with `<mark>` highlights for query matches. */
function HighlightedSnippet({ text, query }: { text: string; query: string }) {
	let offset = 0;
	return (
		<>
			{highlightSegments(text, query).map((segment) => {
				const key = offset;
				offset += segment.text.length;
				return segment.highlight ? (
					<mark key={key} className="rounded bg-amber-500/30 px-0.5 text-amber-100">
						{segment.text}
					</mark>
				) : (
					<span key={key}>{segment.text}</span>
				);
			})}
		</>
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

function MoreIcon() {
	return (
		<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
			<circle cx="5" cy="12" r="1.6" />
			<circle cx="12" cy="12" r="1.6" />
			<circle cx="19" cy="12" r="1.6" />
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
			className="shrink-0 text-mint-400"
		>
			<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
		</svg>
	);
}

const COLLAPSED_GROUPS_STORAGE_PREFIX = "cline-remote.session-groups:";

/** Debounce before asking the hub for transcript-content hits. */
const SEARCH_DEBOUNCE_MS = 250;
/** Minimum query length for content search (the local filter applies from the first character). */
const SEARCH_MIN_QUERY_LENGTH = 2;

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
	/** Hub content-search excerpt for this session (highlighted with `<mark>` segments). */
	snippet?: string;
	/** Query used to highlight matches inside the snippet. */
	highlightQuery?: string;
	onSelect: () => void;
	onArm: () => void;
	onCancelArm: () => void;
	onConfirmDelete: () => void;
	onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
	onOpenMenuAt: (anchor: DOMRect) => void;
}

function SessionRow({
	session,
	selected,
	disabledReason,
	armed,
	deleting,
	snippet,
	highlightQuery,
	onSelect,
	onArm,
	onCancelArm,
	onConfirmDelete,
	onContextMenu,
	onOpenMenuAt,
}: SessionRowProps) {
	const title = session.title?.trim() || shortId(session.sessionId);
	const modelLine = [session.providerId, session.modelId].filter(Boolean).join(" / ");
	const cost = formatCost(session.usage?.totalCost);
	const menuOpen = useContextMenuStore(
		(state) => state.menu?.ownerId === `session:${session.sessionId}`,
	);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: right-click enhancement; selection, the "⋯" button and native menu remain.
		<div
			className={`group rounded-lg border px-2.5 py-2 transition ${
				selected
					? "border-mint-700/70 bg-slate-800/80"
					: "border-transparent hover:border-slate-800 hover:bg-slate-800/40"
			}`}
			onContextMenu={onContextMenu}
			onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
				if (!isContextMenuKeyEvent(event)) return;
				event.preventDefault();
				event.stopPropagation();
				onOpenMenuAt(event.currentTarget.getBoundingClientRect());
			}}
		>
			<div className="flex items-start gap-1">
				<button type="button" onClick={onSelect} className="min-w-0 flex-1 text-left">
					<div className="flex items-center gap-1.5">
						<span className="min-w-0 flex-1 truncate text-sm text-slate-100">{title}</span>
						{session.worktreeOf !== undefined && session.worktreeOf.trim().length > 0 && (
							<span
								title={worktreeBadgeTitle(session.workspaceRoot, session.worktreeOf)}
								className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-950/70 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 pointer-coarse:text-xs"
							>
								<span aria-hidden="true">🌿</span>
								worktree
							</span>
						)}
						<StatusChip status={session.status} />
					</div>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 pointer-coarse:text-xs">
						{modelLine.length > 0 && <span className="truncate font-mono">{modelLine}</span>}
						{session.updatedAt !== undefined && (
							<span className="shrink-0">{formatRelativeTime(session.updatedAt)}</span>
						)}
						{cost !== "" && <span className="shrink-0 font-mono">{cost}</span>}
					</div>
					{snippet !== undefined && snippet.length > 0 && (
						<span className="mt-1 line-clamp-2 block break-words text-[11px] leading-snug text-slate-400 pointer-coarse:text-xs">
							<HighlightedSnippet text={snippet} query={highlightQuery ?? ""} />
						</span>
					)}
				</button>
				<button
					type="button"
					aria-label={`More actions for ${title}`}
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					onClick={(event) => onOpenMenuAt(event.currentTarget.getBoundingClientRect())}
					className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-700 hover:text-slate-100 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center"
				>
					<MoreIcon />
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

function RenameSessionDialog({
	session,
	onClose,
}: {
	session: SessionSummary;
	onClose: () => void;
}) {
	const renameSession = useAppStore((state) => state.actions.renameSession);
	const [title, setTitle] = useState(session.title ?? "");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		inputRef.current?.focus();
		inputRef.current?.select();
	}, []);

	const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const trimmed = title.trim();
		if (trimmed.length === 0 || pending) return;
		setPending(true);
		setError(undefined);
		try {
			await renameSession(session.sessionId, trimmed);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unable to rename the session.");
		} finally {
			setPending(false);
		}
	};

	return (
		<DialogFrame title="Rename session" onClose={onClose}>
			<form onSubmit={onSubmit} className="space-y-4">
				<div>
					<label htmlFor="session-title" className="block text-sm font-medium text-slate-300">
						Session title
					</label>
					<input
						id="session-title"
						ref={inputRef}
						value={title}
						onChange={(event) => setTitle(event.target.value)}
						maxLength={120}
						placeholder={shortId(session.sessionId)}
						disabled={pending}
						className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11"
					/>
					<p className="mt-1 text-xs text-slate-500">
						Shown in the session list; existing messages are unchanged.
					</p>
				</div>
				{error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300"
					>
						{error}
					</p>
				)}
				<div className="flex justify-end gap-2">
					<button
						type="button"
						onClick={onClose}
						disabled={pending}
						className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
					>
						Cancel
					</button>
					<button
						type="submit"
						disabled={pending || title.trim().length === 0}
						className="rounded-lg bg-mint-400 px-3 py-1.5 text-sm font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
					>
						{pending ? "Saving…" : "Rename"}
					</button>
				</div>
			</form>
		</DialogFrame>
	);
}

function EditSessionDialog({ session, onClose }: { session: SessionSummary; onClose: () => void }) {
	const updateSession = useAppStore((state) => state.actions.updateSession);
	const fetchSessionDetails = useAppStore((state) => state.actions.fetchSessionDetails);
	const [title, setTitle] = useState(session.title ?? "");
	const [prompt, setPrompt] = useState("");
	const [metadata, setMetadata] = useState<Record<string, unknown> | undefined>(session.metadata);
	const [loading, setLoading] = useState(true);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		inputRef.current?.focus();
		inputRef.current?.select();
	}, []);

	useEffect(() => {
		let cancelled = false;
		void Promise.resolve(fetchSessionDetails(session.sessionId))
			.then((details) => {
				if (cancelled || details === undefined) return;
				setTitle(details.title ?? session.title ?? "");
				setPrompt(details.prompt ?? "");
				setMetadata(details.metadata);
			})
			.catch((err) => {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : "Unable to load session details.");
				}
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [fetchSessionDetails, session.sessionId, session.title]);

	let metadataText = "{}";
	try {
		metadataText = metadata === undefined ? "{}" : JSON.stringify(metadata, null, 2);
	} catch {
		metadataText = String(metadata);
	}

	const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (pending || loading) return;
		const trimmedTitle = title.trim();
		setPending(true);
		setError(undefined);
		try {
			await updateSession(session.sessionId, {
				title: trimmedTitle.length > 0 ? trimmedTitle : null,
				prompt: prompt.trim().length > 0 ? prompt : null,
			});
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unable to update the session.");
		} finally {
			setPending(false);
		}
	};

	return (
		<DialogFrame title="Edit session details" onClose={onClose}>
			<form onSubmit={onSubmit} className="space-y-4">
				<div>
					<label htmlFor="session-edit-title" className="block text-sm font-medium text-slate-300">
						Title
					</label>
					<input
						id="session-edit-title"
						ref={inputRef}
						value={title}
						onChange={(event) => setTitle(event.target.value)}
						maxLength={120}
						placeholder={shortId(session.sessionId)}
						disabled={pending || loading}
						className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11"
					/>
				</div>
				<div>
					<label htmlFor="session-edit-prompt" className="block text-sm font-medium text-slate-300">
						Prompt
					</label>
					<textarea
						id="session-edit-prompt"
						value={prompt}
						onChange={(event) => setPrompt(event.target.value)}
						maxLength={200_000}
						rows={5}
						placeholder="Original request prompt"
						disabled={pending || loading}
						className="mt-2 w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60"
					/>
					<p className="mt-1 text-xs text-slate-500">
						Shown in the session list; existing messages are unchanged.
					</p>
				</div>
				<div>
					<span className="block text-sm font-medium text-slate-300">Metadata (read-only)</span>
					<pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-400">
						{loading ? "Loading…" : metadataText}
					</pre>
				</div>
				{error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300"
					>
						{error}
					</p>
				)}
				<div className="flex justify-end gap-2">
					<button
						type="button"
						onClick={onClose}
						disabled={pending}
						className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
					>
						Cancel
					</button>
					<button
						type="submit"
						disabled={pending || loading}
						className="rounded-lg bg-mint-400 px-3 py-1.5 text-sm font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
					>
						{pending ? "Saving…" : "Save"}
					</button>
				</div>
			</form>
		</DialogFrame>
	);
}

const EMPTY_SESSIONS: SessionSummary[] = [];

/**
 * Confirms removing a session's worktree (`workspace.removeWorktree`). The agent refuses
 * worktrees with uncommitted changes unless `force` is ticked; errors stay in the dialog so the
 * user can retry with force.
 */
function RemoveWorktreeDialog({
	session,
	machineId,
	onClose,
}: {
	session: SessionSummary;
	machineId: string;
	onClose: () => void;
}) {
	const removeWorktree = useAppStore((state) => state.actions.removeWorktree);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const [force, setForce] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const worktreePath = session.workspaceRoot?.trim() ?? "";
	const originWorkspace = session.worktreeOf?.trim() ?? "";

	const onConfirm = async () => {
		if (pending || originWorkspace.length === 0 || worktreePath.length === 0) return;
		setPending(true);
		setError(undefined);
		try {
			await removeWorktree(machineId, originWorkspace, worktreePath, force);
			pushToast("info", "Worktree removed.");
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unable to remove the worktree.");
		} finally {
			setPending(false);
		}
	};

	return (
		<DialogFrame title="Remove worktree" onClose={onClose}>
			<div className="space-y-4">
				<p className="text-sm text-slate-300">
					Remove the git worktree for this session? Files and commits that were not saved to a
					branch will be lost.
				</p>
				<p className="break-all rounded-md border border-slate-800 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-400">
					{worktreePath}
				</p>
				<label className="flex items-center gap-2 text-sm text-slate-300">
					<input
						type="checkbox"
						checked={force}
						onChange={(event) => setForce(event.target.checked)}
						disabled={pending}
						className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-red-600"
					/>
					Force remove (discard uncommitted changes)
				</label>
				{error !== undefined && (
					<p className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300">
						{error}
					</p>
				)}
				<div className="flex justify-end gap-2">
					<button
						type="button"
						onClick={onClose}
						disabled={pending}
						className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
					>
						Cancel
					</button>
					<button
						type="button"
						onClick={() => void onConfirm()}
						disabled={pending}
						className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
					>
						{pending ? "Removing…" : "Remove worktree"}
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}

/**
 * Sessions for the selected machine, grouped by workspace in expandable sections, with
 * selection, new-session and inline delete confirm. `onNavigate` dismisses the sidebar (the mobile
 * drawer) once a session is selected or a new one is started.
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
	const searchSessions = useAppStore((state) => state.actions.searchSessions);
	const searchStatus = useAppStore((state) =>
		machineId !== undefined ? (state.searchStatusByMachine?.[machineId] ?? "idle") : "idle",
	);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const abort = useAppStore((state) => state.actions.abort);
	const stopSession = useAppStore((state) => state.actions.stopSession);
	const takeOverSession = useAppStore((state) => state.actions.takeOverSession);
	const newSessionInWorkspace = useAppStore((state) => state.actions.newSessionInWorkspace);
	const forkSession = useAppStore((state) => state.actions.forkSession);
	const fetchSessionMessages = useAppStore((state) => state.actions.fetchSessionMessages);

	const [armedId, setArmedId] = useState<string | undefined>(undefined);
	const [deletingId, setDeletingId] = useState<string | undefined>(undefined);
	const [renameTarget, setRenameTarget] = useState<SessionSummary | undefined>(undefined);
	const [editTarget, setEditTarget] = useState<SessionSummary | undefined>(undefined);
	const [removeWorktreeTarget, setRemoveWorktreeTarget] = useState<SessionSummary | undefined>(
		undefined,
	);
	const [checkpointsTarget, setCheckpointsTarget] = useState<SessionSummary | undefined>(undefined);
	const [compareTarget, setCompareTarget] = useState<
		{ sessionId: string; runCount: number } | undefined
	>(undefined);
	const [restoreTarget, setRestoreTarget] = useState<
		{ sessionId: string; runCount: number } | undefined
	>(undefined);
	const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() =>
		readCollapsedGroups(machineId),
	);
	const persistedMachineRef = useRef<string | undefined>(machineId);
	const [query, setQuery] = useState("");
	const [searchHits, setSearchHits] = useState<SessionSearchHit[]>([]);
	const searchMachineRef = useRef<string | undefined>(machineId);

	const trimmedQuery = query.trim();
	/** Content search needs at least 2 characters; the local filter runs from the first. */
	const contentQuery = trimmedQuery.length >= SEARCH_MIN_QUERY_LENGTH ? trimmedQuery : "";
	const rows = useMemo(
		() => mergeSearchHits(sessions, contentQuery.length > 0 ? searchHits : [], trimmedQuery),
		[sessions, searchHits, trimmedQuery, contentQuery],
	);
	const rowBySessionId = useMemo(
		() => new Map(rows.map((row) => [row.session.sessionId, row])),
		[rows],
	);
	const allGroups = useMemo(() => groupSessionsByWorkspace(sessions), [sessions]);
	const groups = useMemo(() => groupSessionsByWorkspace(rows.map((row) => row.session)), [rows]);
	const activeGroupKey = useMemo(() => {
		if (activeSessionId === undefined) return undefined;
		return allGroups.find((group) =>
			group.sessions.some((session) => session.sessionId === activeSessionId),
		)?.key;
	}, [allGroups, activeSessionId]);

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

	// Search is a view concern scoped to the selected machine; reset it when the machine changes.
	useEffect(() => {
		if (searchMachineRef.current === machineId) return;
		searchMachineRef.current = machineId;
		setQuery("");
		setSearchHits([]);
	}, [machineId]);

	// Local filtering is instant; transcript-content hits arrive after a short debounce.
	useEffect(() => {
		setSearchHits((current) => (current.length === 0 ? current : []));
		if (machineId === undefined || contentQuery.length === 0) return;
		let cancelled = false;
		const timer = setTimeout(() => {
			void Promise.resolve(searchSessions(machineId, contentQuery))
				.then((result) => {
					if (!cancelled) setSearchHits(result);
				})
				.catch(() => {
					if (!cancelled) setSearchHits([]);
				});
		}, SEARCH_DEBOUNCE_MS);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [machineId, contentQuery, searchSessions]);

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

	const clearSearch = () => {
		setQuery("");
		setSearchHits([]);
	};

	const handleFork = async (sessionId: string) => {
		try {
			await forkSession(sessionId);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to fork the session.");
		}
	};

	const handleExport = async (session: SessionSummary) => {
		try {
			const messages = await fetchSessionMessages(session.sessionId);
			const fileName = sessionExportFileName(session.title, session.sessionId);
			const html = transcriptToHtml(messages, session.title);
			downloadTextFile(fileName, "text/html;charset=utf-8", html);
			pushToast("info", `Exported ${fileName}.`);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to export the session.");
		}
	};

	const menuContext = { online, activeSessionId, streaming };

	const sessionMenuItems = (session: SessionSummary): ContextMenuItem[] => {
		const availability = sessionMenuAvailability(session, menuContext);
		const workspaceRoot = session.workspaceRoot?.trim() ?? "";
		const offlineReason =
			availability.offlineReason !== undefined ? { reason: availability.offlineReason } : {};
		const items: ContextMenuItem[] = [
			{
				type: "item",
				id: "rename",
				label: "Rename…",
				disabled: !availability.canRename,
				...offlineReason,
				onSelect: () => setRenameTarget(session),
			},
			{
				type: "item",
				id: "edit-details",
				label: "Edit details…",
				disabled: !availability.canEdit,
				...offlineReason,
				onSelect: () => setEditTarget(session),
			},
			{
				type: "item",
				id: "fork",
				label: "Fork session",
				disabled: !availability.canFork,
				...offlineReason,
				onSelect: () => void handleFork(session.sessionId),
			},
			{
				type: "item",
				id: "export-html",
				label: "Export as HTML",
				disabled: !availability.canExport,
				...offlineReason,
				onSelect: () => void handleExport(session),
			},
		];
		if ((session.checkpoints?.history.length ?? 0) > 0) {
			items.push({
				type: "item",
				id: "checkpoints",
				label: "Checkpoints…",
				disabled: !online,
				...(availability.offlineReason !== undefined ? { reason: availability.offlineReason } : {}),
				onSelect: () => setCheckpointsTarget(session),
			});
		}
		items.push(
			{ type: "separator" },
			{
				type: "item",
				id: "abort",
				label: "Abort turn",
				disabled: !availability.canAbort,
				...(availability.turnReason !== undefined ? { reason: availability.turnReason } : {}),
				onSelect: () => void abort(session.sessionId),
			},
			{
				type: "item",
				id: "stop",
				label: "Stop session",
				disabled: !availability.canStop,
				...(availability.turnReason !== undefined ? { reason: availability.turnReason } : {}),
				onSelect: () => void stopSession(session.sessionId),
			},
		);
		if (session.source !== undefined && session.source !== "web") {
			items.push({
				type: "item",
				id: "take-over",
				label: "Take over in Hub",
				disabled: !availability.canTakeOver,
				...(availability.takeOverReason !== undefined
					? { reason: availability.takeOverReason }
					: {}),
				onSelect: () => void takeOverSession(session.sessionId),
			});
		}
		items.push({ type: "separator" });
		items.push({
			type: "item",
			id: "copy-id",
			label: "Copy session ID",
			onSelect: () => copyWithFeedback(session.sessionId, "session ID", pushToast),
		});
		if (workspaceRoot.length > 0) {
			items.push({
				type: "item",
				id: "copy-workspace",
				label: "Copy workspace path",
				onSelect: () => copyWithFeedback(workspaceRoot, "workspace path", pushToast),
			});
		}
		const worktreeOf = session.worktreeOf?.trim() ?? "";
		if (worktreeOf.length > 0 && workspaceRoot.length > 0) {
			items.push({
				type: "item",
				id: "copy-worktree",
				label: "Copy worktree path",
				onSelect: () => copyWithFeedback(workspaceRoot, "worktree path", pushToast),
			});
		}
		if (worktreeOf.length > 0 && isUnderClineWorktrees(workspaceRoot)) {
			items.push({
				type: "item",
				id: "remove-worktree",
				label: "Remove worktree…",
				danger: true,
				disabled: !availability.canRemoveWorktree,
				...(availability.removeWorktreeReason !== undefined
					? { reason: availability.removeWorktreeReason }
					: {}),
				onSelect: () => setRemoveWorktreeTarget(session),
			});
		}
		items.push({ type: "separator" });
		items.push({
			type: "item",
			id: "delete",
			label: "Delete session",
			danger: true,
			disabled: !availability.canDelete,
			...(availability.deleteDisabledReason !== undefined
				? { reason: availability.deleteDisabledReason }
				: {}),
			onSelect: () => setArmedId(session.sessionId),
		});
		return items;
	};

	const sessionMenuOptions = (session: SessionSummary) => ({
		ariaLabel: `Session ${session.title?.trim() || shortId(session.sessionId)} actions`,
		ownerId: `session:${session.sessionId}`,
	});

	const groupMenuItems = (group: SessionGroup, expanded: boolean): ContextMenuItem[] => {
		const workspaceRoot = group.workspaceRoot?.trim() ?? "";
		const items: ContextMenuItem[] = [];
		if (workspaceRoot.length > 0) {
			items.push({
				type: "item",
				id: "new-session",
				label: "New session in this workspace",
				onSelect: () => {
					newSessionInWorkspace(workspaceRoot);
					onNavigate?.();
				},
			});
		}
		items.push({
			type: "item",
			id: "toggle",
			label: expanded ? "Collapse group" : "Expand group",
			onSelect: () => toggleGroup(group.key),
		});
		if (workspaceRoot.length > 0) {
			items.push({ type: "separator" });
			items.push({
				type: "item",
				id: "copy-workspace",
				label: "Copy workspace path",
				onSelect: () => copyWithFeedback(workspaceRoot, "workspace path", pushToast),
			});
		}
		return items;
	};

	const disabledReasonFor = (session: SessionSummary): string | undefined =>
		sessionMenuAvailability(session, menuContext).deleteDisabledReason;

	return (
		<section className="flex flex-col">
			<div className="flex items-center justify-between px-4 py-3">
				<h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Sessions</h2>
				<button
					type="button"
					onClick={() => {
						newSession();
						onNavigate?.();
					}}
					className="inline-flex items-center rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
				>
					+ New session
				</button>
			</div>
			<div className="px-2 pb-2">
				<div className="relative">
					<input
						type="text"
						inputMode="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
							if (event.key !== "Escape") return;
							event.preventDefault();
							clearSearch();
						}}
						placeholder="Filter sessions…"
						aria-label="Filter sessions"
						maxLength={500}
						className="w-full rounded-md border border-slate-800 bg-slate-950/60 py-1.5 pl-2.5 pr-8 text-xs text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/20 pointer-coarse:min-h-11"
					/>
					{contentQuery.length > 0 && searchStatus === "loading" && (
						<span
							role="status"
							aria-label="Searching session content"
							className="pointer-events-none absolute right-8 top-1/2 -translate-y-1/2 text-mint-300"
						>
							<SpinnerDot />
						</span>
					)}
					{query.length > 0 && (
						<button
							type="button"
							aria-label="Clear session search"
							title="Clear search"
							onClick={clearSearch}
							className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center"
						>
							×
						</button>
					)}
				</div>
			</div>
			<div className="space-y-1.5 px-2 pb-3">
				{sessions.length === 0 && trimmedQuery.length === 0 && (
					<p className="px-2 py-3 text-xs text-slate-500">
						{machine?.online
							? "No sessions yet. Start one from the composer."
							: "No sessions loaded."}
					</p>
				)}
				{trimmedQuery.length > 0 && rows.length === 0 && (
					<p className="px-2 py-3 text-xs text-slate-500">No sessions match “{trimmedQuery}”.</p>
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
								onContextMenu={(event) =>
									openContextMenuFromEvent(event, groupMenuItems(group, expanded), {
										ariaLabel: `${group.label} workspace actions`,
									})
								}
								onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
									if (!isContextMenuKeyEvent(event)) return;
									event.preventDefault();
									event.stopPropagation();
									openContextMenuAtRect(
										event.currentTarget.getBoundingClientRect(),
										groupMenuItems(group, expanded),
										{ ariaLabel: `${group.label} workspace actions` },
									);
								}}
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
										snippet={rowBySessionId.get(session.sessionId)?.hit?.snippet}
										highlightQuery={trimmedQuery}
										onSelect={() => {
											void selectSession(machineId, session.sessionId);
											onNavigate?.();
										}}
										onArm={() => setArmedId(session.sessionId)}
										onCancelArm={() => setArmedId(undefined)}
										onConfirmDelete={() => void handleDelete(session.sessionId)}
										onContextMenu={(event) =>
											openContextMenuFromEvent(
												event,
												sessionMenuItems(session),
												sessionMenuOptions(session),
											)
										}
										onOpenMenuAt={(anchor) =>
											openContextMenuAtRect(
												anchor,
												sessionMenuItems(session),
												sessionMenuOptions(session),
											)
										}
									/>
								))}
							</div>
						</div>
					);
				})}
			</div>
			{renameTarget !== undefined && (
				<RenameSessionDialog session={renameTarget} onClose={() => setRenameTarget(undefined)} />
			)}
			{editTarget !== undefined && (
				<EditSessionDialog session={editTarget} onClose={() => setEditTarget(undefined)} />
			)}
			{removeWorktreeTarget !== undefined && machineId !== undefined && (
				<RemoveWorktreeDialog
					session={removeWorktreeTarget}
					machineId={machineId}
					onClose={() => setRemoveWorktreeTarget(undefined)}
				/>
			)}
			{checkpointsTarget !== undefined && checkpointsTarget.checkpoints !== undefined && (
				<SessionCheckpointsDialog
					session={checkpointsTarget}
					onCompare={(runCount) => {
						const sessionId = checkpointsTarget.sessionId;
						setCheckpointsTarget(undefined);
						setCompareTarget({ sessionId, runCount });
					}}
					onRestore={(runCount) => {
						const sessionId = checkpointsTarget.sessionId;
						setCheckpointsTarget(undefined);
						setRestoreTarget({ sessionId, runCount });
					}}
					onClose={() => setCheckpointsTarget(undefined)}
				/>
			)}
			{compareTarget !== undefined && (
				<CheckpointDiffDialog
					sessionId={compareTarget.sessionId}
					runCount={compareTarget.runCount}
					onClose={() => setCompareTarget(undefined)}
				/>
			)}
			{restoreTarget !== undefined && (
				<CheckpointRestoreDialog
					sessionId={restoreTarget.sessionId}
					runCount={restoreTarget.runCount}
					onClose={() => setRestoreTarget(undefined)}
				/>
			)}
		</section>
	);
}
