import { useCallback, useEffect, useRef, useState } from "react";
import type { SocketStatus } from "../api/socket";
import { shortId } from "../lib/format";
import { can } from "../lib/roles";
import { useAppStore } from "../lib/store";
import { useFocusTrap } from "../lib/use-focus-trap";
import { ApprovalQueue } from "./ApprovalQueue";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";
import { ConnectionBanner } from "./ConnectionBanner";
import { ContextMenuHost } from "./ContextMenu";
import { MachineList } from "./MachineList";
import { QuestionQueue } from "./QuestionQueue";
import { SessionList } from "./SessionList";
import { SettingsDialog, type SettingsTab } from "./SettingsDialog";
import { Toasts } from "./Toasts";
import { UsersDialog } from "./UsersDialog";

const STATUS_DOT: Record<SocketStatus, string> = {
	idle: "bg-slate-500",
	connecting: "bg-amber-400 animate-pulse",
	open: "bg-mint-400",
	reconnecting: "bg-amber-400 animate-pulse",
	closed: "bg-red-500",
};

const STATUS_LABEL: Record<SocketStatus, string> = {
	idle: "Idle",
	connecting: "Connecting…",
	open: "Connected",
	reconnecting: "Reconnecting…",
	closed: "Disconnected",
};

/** Width at which the sidebar becomes permanent (matches the `lg` breakpoint). */
const DESKTOP_QUERY = "(min-width: 1024px)";

function CloseIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="20"
			height="20"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			aria-hidden="true"
		>
			<path d="M6 6l12 12M18 6L6 18" />
		</svg>
	);
}

/**
 * Sidebar body: the "Machines" and "Sessions" sections. `onNavigate` closes the mobile drawer;
 * picking a machine keeps the sidebar open so its sessions can be chosen next, while picking a
 * session (or starting a new one) dismisses it.
 */
function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
	return (
		<div className="flex h-full flex-col">
			<div className="min-h-0 flex-1 overflow-y-auto">
				<MachineList />
				<SessionList onNavigate={onNavigate} />
			</div>
		</div>
	);
}

export function AppShell() {
	const socketStatus = useAppStore((state) => state.socketStatus);
	const selectedMachineId = useAppStore((state) => state.selectedMachineId);
	const activeSessionTitle = useAppStore((state) => {
		if (state.selectedMachineId === undefined || state.activeSessionId === undefined) {
			return undefined;
		}
		const session = state.sessionsByMachine[state.selectedMachineId]?.find(
			(item) => item.sessionId === state.activeSessionId,
		);
		return session?.title?.trim() || shortId(state.activeSessionId);
	});
	const user = useAppStore((state) => state.auth.user);
	const logout = useAppStore((state) => state.actions.logout);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
	const [usersOpen, setUsersOpen] = useState(false);
	const closeDrawer = useCallback(() => setDrawerOpen(false), []);
	const drawerRef = useRef<HTMLDivElement>(null);

	// Mobile sidebar drawer: focus trap, Escape to close and focus restore.
	useFocusTrap(drawerOpen, drawerRef, closeDrawer);

	// The drawer only exists below `lg`; close it when the viewport grows past the breakpoint.
	useEffect(() => {
		if (!drawerOpen) return;
		const media = window.matchMedia(DESKTOP_QUERY);
		const onChange = () => {
			if (media.matches) setDrawerOpen(false);
		};
		media.addEventListener("change", onChange);
		return () => media.removeEventListener("change", onChange);
	}, [drawerOpen]);

	return (
		<div className="flex h-dvh flex-col bg-slate-950 text-slate-100">
			<header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-slate-800 px-3 sm:px-4">
				<div className="flex min-w-0 flex-1 items-center gap-1">
					<button
						type="button"
						onClick={() => setDrawerOpen(true)}
						aria-label="Open sidebar"
						aria-expanded={drawerOpen}
						aria-controls="sidebar-drawer"
						className="-ml-1.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100 lg:hidden"
					>
						<svg
							viewBox="0 0 24 24"
							width="20"
							height="20"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							aria-hidden="true"
						>
							<path d="M4 6h16M4 12h16M4 18h16" />
						</svg>
					</button>
					<span className="flex shrink-0 items-center gap-2 text-base font-semibold tracking-tight">
						<img src="/icon.svg" alt="" width="24" height="24" />
						<span className="max-md:sr-only">Cline Remote</span>
					</span>
					{activeSessionTitle !== undefined && (
						<span
							title={activeSessionTitle}
							className="min-w-0 flex-1 truncate text-xs text-slate-400 lg:hidden"
						>
							<span aria-hidden="true" className="px-1 text-slate-600">
								·
							</span>
							{activeSessionTitle}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1 text-xs md:gap-3 text-slate-400">
					<span
						role="status"
						aria-label={STATUS_LABEL[socketStatus]}
						title={STATUS_LABEL[socketStatus]}
						className="flex items-center gap-1.5"
					>
						<span
							aria-hidden="true"
							className={`inline-block h-2 w-2 rounded-full ${STATUS_DOT[socketStatus]}`}
						/>
						<span aria-hidden="true" className="hidden sm:inline">
							{STATUS_LABEL[socketStatus]}
						</span>
					</span>
					{user !== undefined && (
						<span
							title={`Signed in as ${user.username}`}
							className="hidden items-center gap-1.5 sm:flex"
						>
							<span className="max-w-32 truncate text-slate-300">{user.username}</span>
							<span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
								{user.role}
							</span>
						</span>
					)}
					{can(user?.role, "users.manage") && (
						<button
							type="button"
							onClick={() => setUsersOpen(true)}
							aria-label="Users"
							title="Manage users"
							className="inline-flex items-center rounded-md border border-slate-700 bg-button px-2 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 hover:border-mint-400 md:px-3 pointer-coarse:min-h-11"
						>
							Users
						</button>
					)}
					{can(user?.role, "push.manage") && (
						<button
							type="button"
							onClick={() => setSettingsTab("notifications")}
							aria-label="Notification settings"
							title="Notification settings"
							className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-button px-2 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 hover:border-mint-400 md:px-3 pointer-coarse:min-h-11"
						>
							<svg
								viewBox="0 0 24 24"
								width="14"
								height="14"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								aria-hidden="true"
							>
								<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
							</svg>
							<span className="hidden sm:inline">Notifications</span>
						</button>
					)}
					<button
						type="button"
						onClick={() => setSettingsTab("defaults")}
						aria-label="Settings"
						title="Settings"
						className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-button px-2 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 hover:border-mint-400 md:px-3 pointer-coarse:min-h-11"
					>
						<svg
							viewBox="0 0 24 24"
							width="14"
							height="14"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							aria-hidden="true"
						>
							<circle cx="12" cy="12" r="3" />
							<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
						</svg>
						<span className="hidden sm:inline">Settings</span>
					</button>
					<button
						type="button"
						onClick={() => void logout()}
						className="inline-flex items-center rounded-md border border-slate-700 bg-button px-2 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 hover:border-mint-400 md:px-3 pointer-coarse:min-h-11"
					>
						Log out
					</button>
				</div>
			</header>

			<div className="relative flex min-h-0 flex-1">
				<aside className="hidden w-80 shrink-0 border-r border-slate-800 bg-slate-900/60 lg:block">
					<SidebarContent />
				</aside>
				{drawerOpen && (
					<div className="fixed inset-0 z-40 flex lg:hidden">
						<button
							type="button"
							aria-label="Close sidebar"
							tabIndex={-1}
							onClick={closeDrawer}
							className="absolute inset-0 bg-black/60"
						/>
						<div
							ref={drawerRef}
							id="sidebar-drawer"
							role="dialog"
							aria-modal="true"
							aria-label="Sidebar"
							tabIndex={-1}
							className="relative z-10 flex h-full w-80 max-w-[85vw] flex-col border-r border-slate-800 bg-slate-900 shadow-2xl outline-none"
						>
							<div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800 pl-4 pr-2">
								<span className="flex shrink-0 items-center gap-2 text-base font-semibold tracking-tight">
									<img src="/icon.svg" alt="" width="24" height="24" />
									Cline Remote
								</span>
								<button
									type="button"
									onClick={closeDrawer}
									aria-label="Close sidebar"
									className="flex h-11 w-11 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-100"
								>
									<CloseIcon />
								</button>
							</div>
							<div className="flex min-h-0 flex-1 flex-col">
								<SidebarContent onNavigate={closeDrawer} />
							</div>
						</div>
					</div>
				)}

				<main className="flex min-w-0 flex-1 flex-col">
					<ConnectionBanner />
					{selectedMachineId !== undefined ? (
						<>
							<ChatView />
							<Composer />
						</>
					) : (
						<div className="flex flex-1 items-center justify-center p-6 text-center">
							<div>
								<p className="text-base font-medium text-slate-300">Select a machine</p>
								<p className="mt-1 text-sm text-slate-500">
									Pair a machine with{" "}
									<code className="rounded bg-slate-800 px-1 py-0.5 text-xs">
										cline-remote-agent
									</code>{" "}
									or pick one from the sidebar to start.
								</p>
							</div>
						</div>
					)}
				</main>
			</div>

			<ApprovalQueue />
			<QuestionQueue />
			<Toasts />
			<ContextMenuHost />
			{settingsTab !== undefined && (
				<SettingsDialog initialTab={settingsTab} onClose={() => setSettingsTab(undefined)} />
			)}
			{usersOpen && <UsersDialog onClose={() => setUsersOpen(false)} />}
		</div>
	);
}
