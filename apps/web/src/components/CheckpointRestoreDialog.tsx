import { useState } from "react";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

export interface CheckpointRestoreDialogProps {
	sessionId: string;
	runCount: number;
	onClose: () => void;
}

type RestoreChoice = "files" | "task" | "both";

const CHOICES: Array<{
	id: RestoreChoice;
	label: string;
	description: string;
}> = [
	{
		id: "files",
		label: "Restore files",
		description: "Revert workspace files to this checkpoint. The conversation is kept as it is.",
	},
	{
		id: "task",
		label: "Restore task only",
		description:
			"Fork the conversation from this checkpoint into a new session. Workspace files stay untouched.",
	},
	{
		id: "both",
		label: "Restore files & task",
		description: "Revert workspace files and fork the conversation into a new session.",
	},
];

function restoreOptions(choice: RestoreChoice): { messages: boolean; workspace: boolean } {
	switch (choice) {
		case "task":
			return { messages: true, workspace: false };
		case "both":
			return { messages: true, workspace: true };
		default:
			return { messages: false, workspace: true };
	}
}

const CONFIRM_LABELS: Record<RestoreChoice, string> = {
	files: "Restore files",
	task: "Restore task",
	both: "Restore files & task",
};

/** Destructive checkpoint restore dialog (files / task only / both). */
export function CheckpointRestoreDialog({
	sessionId,
	runCount,
	onClose,
}: CheckpointRestoreDialogProps) {
	const restoreCheckpoint = useAppStore((state) => state.actions.restoreCheckpoint);
	const [choice, setChoice] = useState<RestoreChoice>("files");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);

	const onConfirm = async () => {
		if (pending) return;
		setPending(true);
		setError(undefined);
		try {
			await restoreCheckpoint(sessionId, runCount, restoreOptions(choice));
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Unable to restore the checkpoint.");
		} finally {
			setPending(false);
		}
	};

	return (
		<DialogFrame title={`Restore checkpoint #${runCount}`} onClose={onClose}>
			<div className="space-y-4">
				<p className="rounded-lg border border-amber-700/60 bg-amber-950/60 px-3 py-2 text-xs text-amber-200">
					Restoring overwrites workspace files and/or the conversation. This cannot be undone.
				</p>

				<fieldset className="space-y-2">
					<legend className="sr-only">What to restore</legend>
					{CHOICES.map((item) => (
						<label
							key={item.id}
							className={`flex cursor-pointer gap-2 rounded-lg border px-3 py-2 ${
								choice === item.id
									? "border-mint-600 bg-mint-950/40"
									: "border-slate-800 bg-slate-950/40 hover:border-slate-700"
							}`}
						>
							<input
								type="radio"
								name="checkpoint-restore-choice"
								value={item.id}
								checked={choice === item.id}
								disabled={pending}
								onChange={() => setChoice(item.id)}
								className="mt-0.5 shrink-0 accent-mint-500"
							/>
							<span className="min-w-0">
								<span className="block text-sm font-medium text-slate-200">{item.label}</span>
								<span className="mt-0.5 block text-xs text-slate-400">{item.description}</span>
							</span>
						</label>
					))}
				</fieldset>

				<p className="text-xs text-slate-500">
					Restoring the task opens a new forked session with the messages up to this checkpoint; the
					original session stays in the list. Restores require a git repository and a trusted
					workspace on the machine.
				</p>

				{error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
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
						type="button"
						onClick={() => void onConfirm()}
						disabled={pending}
						className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
					>
						{pending ? "Restoring…" : CONFIRM_LABELS[choice]}
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
