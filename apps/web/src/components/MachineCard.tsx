import type { MachineView } from "@cline-remote/protocol";
import { useState } from "react";
import { formatRelativeTime } from "../lib/format";

export interface MachineCardProps {
	machine: MachineView;
	selected: boolean;
	onSelect: () => void;
	onRotateToken: () => void;
	onRevoke: () => void;
	onViewAudit: () => void;
}

function basename(path: string): string {
	const trimmed = path.replace(/[\\/]+$/, "");
	const parts = trimmed.split(/[\\/]/);
	return parts[parts.length - 1] || path;
}

/** Compact machine summary with an inline actions menu (rotate / audit / revoke). */
export function MachineCard({
	machine,
	selected,
	onSelect,
	onRotateToken,
	onRevoke,
	onViewAudit,
}: MachineCardProps) {
	const [menuOpen, setMenuOpen] = useState(false);

	const hostLine = [machine.hostname, machine.platform].filter(Boolean).join(" · ");
	const versionLine = [
		machine.clineVersion ? `cline ${machine.clineVersion}` : undefined,
		machine.agentVersion ? `agent ${machine.agentVersion}` : undefined,
	]
		.filter(Boolean)
		.join(" · ");
	const lastSeen = !machine.online ? formatRelativeTime(machine.lastSeenAt) : "";

	const runAction = (action: () => void) => {
		setMenuOpen(false);
		action();
	};

	return (
		<div
			className={`rounded-lg border transition ${
				selected
					? "border-sky-600/70 bg-slate-800/80"
					: "border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-800/50"
			}`}
		>
			<div className="flex items-start gap-2 px-3 py-2.5">
				<button
					type="button"
					onClick={onSelect}
					aria-current={selected ? "true" : undefined}
					className="min-w-0 flex-1 text-left"
				>
					<div className="flex items-center gap-2">
						<span
							title={machine.online ? "Online" : "Offline"}
							className={`inline-block h-2 w-2 shrink-0 rounded-full ${
								machine.online ? "bg-emerald-400" : "bg-slate-600"
							}`}
						/>
						<span className="truncate text-sm font-semibold text-slate-100">{machine.name}</span>
						{machine.online && !machine.hubHealthy && (
							<svg
								viewBox="0 0 24 24"
								width="14"
								height="14"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								role="img"
								aria-label="Cline hub unhealthy"
								className="shrink-0 text-amber-400"
							>
								<title>Cline hub unhealthy</title>
								<path d="M12 3l9.5 16.5H2.5L12 3z" strokeLinejoin="round" />
								<path d="M12 10v4" strokeLinecap="round" />
								<circle cx="12" cy="17" r="0.6" fill="currentColor" />
							</svg>
						)}
					</div>
					{(hostLine.length > 0 || versionLine.length > 0) && (
						<p className="mt-0.5 truncate text-[11px] text-slate-500">
							{[hostLine, versionLine].filter(Boolean).join(" · ")}
						</p>
					)}
					{machine.workspaces.length > 0 && (
						<div className="mt-1 space-y-0.5">
							{machine.workspaces.map((workspace) => (
								<p
									key={workspace}
									title={workspace}
									className="truncate font-mono text-[11px] text-slate-400"
								>
									{basename(workspace)}
								</p>
							))}
						</div>
					)}
					{lastSeen.length > 0 && (
						<p className="mt-1 text-[11px] text-slate-500">Last seen {lastSeen}</p>
					)}
				</button>
				<button
					type="button"
					onClick={() => setMenuOpen((value) => !value)}
					aria-label={`Actions for ${machine.name}`}
					aria-expanded={menuOpen}
					className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-700 hover:text-slate-100"
				>
					<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
						<circle cx="5" cy="12" r="1.6" />
						<circle cx="12" cy="12" r="1.6" />
						<circle cx="19" cy="12" r="1.6" />
					</svg>
				</button>
			</div>
			{menuOpen && (
				<div className="flex flex-wrap gap-1 border-t border-slate-800 px-2 py-1.5 text-xs">
					<button
						type="button"
						onClick={() => runAction(onRotateToken)}
						className="rounded px-2 py-1 text-slate-300 hover:bg-slate-700 hover:text-slate-100"
					>
						Rotate token
					</button>
					<button
						type="button"
						onClick={() => runAction(onViewAudit)}
						className="rounded px-2 py-1 text-slate-300 hover:bg-slate-700 hover:text-slate-100"
					>
						View audit
					</button>
					<button
						type="button"
						onClick={() => runAction(onRevoke)}
						className="rounded px-2 py-1 text-red-400 hover:bg-red-950/60 hover:text-red-300"
					>
						Revoke
					</button>
				</div>
			)}
		</div>
	);
}
