import type { MachineView } from "@cline-remote/protocol";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import {
	type ContextMenuItem,
	isContextMenuKeyEvent,
	openContextMenuAtRect,
	openContextMenuFromEvent,
	useContextMenuStore,
} from "../lib/context-menu";
import { formatRelativeTime } from "../lib/format";

export interface MachineCardProps {
	machine: MachineView;
	selected: boolean;
	onSelect: () => void;
	menuItems: ContextMenuItem[];
}

/** Compact PC connection summary; right-click or the "⋯" button opens the machine actions menu. */
export function MachineCard({ machine, selected, onSelect, menuItems }: MachineCardProps) {
	const menuOpen = useContextMenuStore((state) => state.menu?.ownerId === `machine:${machine.id}`);
	const menuOptions = {
		ariaLabel: `Actions for ${machine.name}`,
		ownerId: `machine:${machine.id}`,
	};

	const hostLine = [machine.hostname, machine.platform].filter(Boolean).join(" · ");
	const versionLine = [
		machine.clineVersion ? `cline ${machine.clineVersion}` : undefined,
		machine.agentVersion ? `agent ${machine.agentVersion}` : undefined,
	]
		.filter(Boolean)
		.join(" · ");
	const lastSeen = !machine.online ? formatRelativeTime(machine.lastSeenAt) : "";

	const openAtAnchor = (anchor: { left: number; bottom: number }) => {
		openContextMenuAtRect(anchor, menuItems, menuOptions);
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: right-click enhancement; the "⋯" button and native menu remain.
		<div
			className={`rounded-lg border transition ${
				selected
					? "border-sky-600/70 bg-slate-800/80"
					: "border-slate-800 bg-slate-900/50 hover:border-slate-700 hover:bg-slate-800/50"
			}`}
			onContextMenu={(event: ReactMouseEvent<HTMLDivElement>) =>
				openContextMenuFromEvent(event, menuItems, menuOptions)
			}
			onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
				if (!isContextMenuKeyEvent(event)) return;
				event.preventDefault();
				event.stopPropagation();
				openAtAnchor(event.currentTarget.getBoundingClientRect());
			}}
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
						<p className="mt-0.5 truncate text-[11px] text-slate-500 pointer-coarse:text-xs">
							{[hostLine, versionLine].filter(Boolean).join(" · ")}
						</p>
					)}
					{lastSeen.length > 0 && (
						<p className="mt-1 text-[11px] text-slate-500">Last seen {lastSeen}</p>
					)}
				</button>
				<button
					type="button"
					onClick={(event) => openAtAnchor(event.currentTarget.getBoundingClientRect())}
					aria-label={`Actions for ${machine.name}`}
					aria-haspopup="menu"
					aria-expanded={menuOpen}
					className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-700 hover:text-slate-100 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center"
				>
					<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
						<circle cx="5" cy="12" r="1.6" />
						<circle cx="12" cy="12" r="1.6" />
						<circle cx="19" cy="12" r="1.6" />
					</svg>
				</button>
			</div>
		</div>
	);
}
