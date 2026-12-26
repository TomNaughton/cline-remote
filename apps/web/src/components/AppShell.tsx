import { useCallback, useEffect, useRef, useState } from "react";
import type { SocketStatus } from "../api/socket";
import { shortId } from "../lib/format";
import { useAppStore } from "../lib/store";
import { useFocusTrap } from "../lib/use-focus-trap";
import { ApprovalQueue } from "./ApprovalQueue";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";
import { ConnectionBanner } from "./ConnectionBanner";
import { MachineList } from "./MachineList";
import { SessionList } from "./SessionList";
import { Toasts } from "./Toasts";

const STATUS_DOT: Record<SocketStatus, string> = {
	idle: "bg-slate-500",
	connecting: "bg-amber-400 animate-pulse",
	open: "bg-emerald-400",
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

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
	return (
		<div className="flex h-full flex-col">
			<div className="min-h-0 flex-1 overflow-y-auto">
				<MachineList onNavigate={onNavigate} />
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
	const logout = useAppStore((state) => state.actions.logout);
	const [drawerOpen, setDrawerOpen] = useState(false);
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
					<span className="shrink-0 text-sm font-semibold tracking-tight">Cline Remote</span>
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
				<div className="flex shrink-0 items-center gap-3 text-xs text-slate-400">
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
					<button
						type="button"
						onClick={() => void logout()}
						className="inline-flex items-center rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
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
								<span className="text-sm font-semibold tracking-tight">Cline Remote</span>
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
			<Toasts />
		</div>
	);
}
