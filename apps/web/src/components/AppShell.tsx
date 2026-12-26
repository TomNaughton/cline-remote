import { useState } from "react";
import type { SocketStatus } from "../api/socket";
import { useAppStore } from "../lib/store";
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
	const logout = useAppStore((state) => state.actions.logout);
	const [drawerOpen, setDrawerOpen] = useState(false);

	return (
		<div className="flex h-screen flex-col bg-slate-950 text-slate-100">
			<header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800 px-3 sm:px-4">
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => setDrawerOpen(true)}
						aria-label="Open sidebar"
						className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 md:hidden"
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
					<span className="text-sm font-semibold tracking-tight">Cline Remote</span>
				</div>
				<div className="flex items-center gap-3 text-xs text-slate-400">
					<span className="flex items-center gap-1.5" title={STATUS_LABEL[socketStatus]}>
						<span className={`inline-block h-2 w-2 rounded-full ${STATUS_DOT[socketStatus]}`} />
						<span className="hidden sm:inline">{STATUS_LABEL[socketStatus]}</span>
					</span>
					<button
						type="button"
						onClick={() => void logout()}
						className="rounded-md border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100"
					>
						Log out
					</button>
				</div>
			</header>

			<div className="relative flex min-h-0 flex-1">
				<aside className="hidden w-80 shrink-0 border-r border-slate-800 bg-slate-900/60 md:block">
					<SidebarContent />
				</aside>
				{drawerOpen && (
					<div className="fixed inset-0 z-40 flex md:hidden">
						<button
							type="button"
							aria-label="Close sidebar"
							onClick={() => setDrawerOpen(false)}
							className="absolute inset-0 bg-black/60"
						/>
						<div className="relative z-10 h-full w-80 max-w-[85vw] border-r border-slate-800 bg-slate-900 shadow-2xl">
							<SidebarContent onNavigate={() => setDrawerOpen(false)} />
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
