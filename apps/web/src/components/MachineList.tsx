import type { MachineView } from "@cline-remote/protocol";
import { useEffect, useState } from "react";
import { type AuditEntryView, api, HttpError } from "../api/http";
import { formatRelativeTime, shortId, truncate } from "../lib/format";
import { useAppStore } from "../lib/store";
import { AddMachineDialog, DialogFrame, TokenDetailsView } from "./AddMachineDialog";
import { MachineCard } from "./MachineCard";

function AuditDialog({ machine, onClose }: { machine: MachineView; onClose: () => void }) {
	const [entries, setEntries] = useState<AuditEntryView[] | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);

	useEffect(() => {
		let cancelled = false;
		api.auditMachine(machine.id).then(
			(result) => {
				if (!cancelled) setEntries(result.entries);
			},
			(err: unknown) => {
				if (!cancelled) {
					setError(err instanceof HttpError ? err.message : "Unable to load the audit log.");
				}
			},
		);
		return () => {
			cancelled = true;
		};
	}, [machine.id]);

	return (
		<DialogFrame title={`Audit — ${machine.name}`} onClose={onClose}>
			{error !== undefined && (
				<p
					role="alert"
					className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-sm text-red-300"
				>
					{error}
				</p>
			)}
			{entries === undefined && error === undefined && (
				<p className="text-sm text-slate-400">Loading…</p>
			)}
			{entries !== undefined && entries.length === 0 && (
				<p className="text-sm text-slate-400">No audit entries yet.</p>
			)}
			{entries !== undefined && entries.length > 0 && (
				<ul className="space-y-1.5">
					{entries.map((entry) => (
						<li
							key={entry.id}
							className="rounded-md border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-xs"
						>
							<div className="flex items-center justify-between gap-2">
								<span className="truncate font-mono text-slate-200">{entry.action}</span>
								<span
									className="shrink-0 text-slate-500"
									title={new Date(entry.ts).toLocaleString()}
								>
									{formatRelativeTime(entry.ts)}
								</span>
							</div>
							<div className="mt-0.5 break-words text-slate-500">
								{entry.actor}
								{entry.sessionId !== undefined ? ` · session ${shortId(entry.sessionId)}` : ""}
								{entry.detail !== undefined ? ` · ${truncate(entry.detail, 120)}` : ""}
							</div>
						</li>
					))}
				</ul>
			)}
		</DialogFrame>
	);
}

interface RevokeDialogProps {
	machine: MachineView;
	pending: boolean;
	onCancel: () => void;
	onConfirm: () => void;
}

function RevokeDialog({ machine, pending, onCancel, onConfirm }: RevokeDialogProps) {
	return (
		<DialogFrame title="Revoke machine" onClose={onCancel}>
			<p className="text-sm text-slate-300">
				Revoke <strong className="font-semibold text-slate-100">{machine.name}</strong>? The agent
				is disconnected immediately and its pairing token stops working.
			</p>
			<div className="mt-4 flex justify-end gap-2">
				<button
					type="button"
					onClick={onCancel}
					disabled={pending}
					className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
				>
					Cancel
				</button>
				<button
					type="button"
					onClick={onConfirm}
					disabled={pending}
					className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11"
				>
					{pending ? "Revoking…" : "Revoke"}
				</button>
			</div>
		</DialogFrame>
	);
}

interface RotateResult {
	machine: MachineView;
	token: string;
	connectCommand: string;
}

/** Sidebar "Machines" section: cards + add/rotate/revoke/audit dialogs. */
export function MachineList({ onNavigate }: { onNavigate?: () => void }) {
	const machines = useAppStore((state) => state.machines);
	const selectedMachineId = useAppStore((state) => state.selectedMachineId);
	const selectMachine = useAppStore((state) => state.actions.selectMachine);
	const refreshMachines = useAppStore((state) => state.actions.refreshMachines);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const [addOpen, setAddOpen] = useState(false);
	const [rotateResult, setRotateResult] = useState<RotateResult | undefined>(undefined);
	const [revoking, setRevoking] = useState<MachineView | undefined>(undefined);
	const [revokePending, setRevokePending] = useState(false);
	const [auditTarget, setAuditTarget] = useState<MachineView | undefined>(undefined);

	const handleRotate = async (machine: MachineView) => {
		try {
			const result = await api.rotateToken(machine.id);
			setRotateResult({
				machine,
				token: result.token,
				connectCommand: result.connectCommand,
			});
			void refreshMachines().catch(() => {
				// The socket's `machines` frame also refreshes the list.
			});
		} catch (error) {
			pushToast("error", error instanceof HttpError ? error.message : "Unable to rotate token.");
		}
	};

	const handleRevoke = async (machine: MachineView) => {
		setRevokePending(true);
		try {
			await api.revokeMachine(machine.id);
			pushToast("info", `Revoked ${machine.name}.`);
			setRevoking(undefined);
			await refreshMachines().catch(() => {
				// Best effort; the socket's `machines` frame also refreshes the list.
			});
		} catch (error) {
			pushToast("error", error instanceof HttpError ? error.message : "Unable to revoke machine.");
		} finally {
			setRevokePending(false);
		}
	};

	return (
		<section className="border-b border-slate-800">
			<div className="flex items-center justify-between px-4 py-3">
				<h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Machines</h2>
				<button
					type="button"
					onClick={() => setAddOpen(true)}
					className="inline-flex items-center rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
				>
					+ Add
				</button>
			</div>
			<div className="space-y-2 px-3 pb-3">
				{machines.length === 0 && (
					<div className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-center text-xs text-slate-500">
						<p>No machines paired yet.</p>
						<button
							type="button"
							onClick={() => setAddOpen(true)}
							className="mt-2 w-full rounded-md border border-slate-700 px-2 py-1 font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
						>
							Add a machine
						</button>
					</div>
				)}
				{machines.map((machine) => (
					<MachineCard
						key={machine.id}
						machine={machine}
						selected={machine.id === selectedMachineId}
						onSelect={() => {
							void selectMachine(machine.id);
							onNavigate?.();
						}}
						onRotateToken={() => void handleRotate(machine)}
						onRevoke={() => setRevoking(machine)}
						onViewAudit={() => setAuditTarget(machine)}
					/>
				))}
			</div>

			<AddMachineDialog open={addOpen} onClose={() => setAddOpen(false)} />

			{rotateResult !== undefined && (
				<DialogFrame
					title={`Rotate token — ${rotateResult.machine.name}`}
					onClose={() => setRotateResult(undefined)}
				>
					<div className="space-y-4">
						<TokenDetailsView
							details={{
								token: rotateResult.token,
								connectCommand: rotateResult.connectCommand,
							}}
						/>
						<p className="text-xs text-slate-500">
							The previous token no longer works and the machine was disconnected.
						</p>
						<div className="flex justify-end">
							<button
								type="button"
								onClick={() => setRotateResult(undefined)}
								className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-500 pointer-coarse:min-h-11"
							>
								Done
							</button>
						</div>
					</div>
				</DialogFrame>
			)}

			{revoking !== undefined && (
				<RevokeDialog
					machine={revoking}
					pending={revokePending}
					onCancel={() => {
						if (!revokePending) setRevoking(undefined);
					}}
					onConfirm={() => void handleRevoke(revoking)}
				/>
			)}

			{auditTarget !== undefined && (
				<AuditDialog machine={auditTarget} onClose={() => setAuditTarget(undefined)} />
			)}
		</section>
	);
}
