import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api, HttpError, type PairingTokenResponse, type RotateTokenResponse } from "../api/http";
import { useAppStore } from "../lib/store";
import { useFocusTrap } from "../lib/use-focus-trap";

function CopyableCommand({ label, command }: { label: string; command: string }) {
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), 1_500);
		return () => clearTimeout(timer);
	}, [copied]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(command);
			setCopied(true);
		} catch {
			setCopied(false);
		}
	};

	return (
		<div>
			<div className="mb-1 flex items-center justify-between gap-2">
				<span className="text-xs font-medium text-slate-400">{label}</span>
				<button
					type="button"
					onClick={() => void copy()}
					className="rounded border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11 pointer-coarse:px-3"
				>
					{copied ? "Copied" : "Copy"}
				</button>
			</div>
			<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] leading-relaxed text-slate-300">
				{command}
			</pre>
		</div>
	);
}

/** Token-once panel shared by the create and rotate pairing dialogs. */
export function TokenDetailsView({ details }: { details: RotateTokenResponse }) {
	return (
		<div className="space-y-3">
			<p className="rounded-lg border border-amber-700/60 bg-amber-950/60 px-3 py-2 text-xs text-amber-200">
				Copy this token now — it is shown only once. Store it safely; if you lose it, rotate the
				token from the machine menu.
			</p>
			<CopyableCommand label="Pairing token" command={details.token} />
			<p className="text-xs text-slate-300">
				Replace <code>/path/to/project</code> with the full project path on the Cline machine. For
				another machine or a Docker agent, use an HTTPS server URL reachable from there.
			</p>
			<p className="text-xs text-slate-300">
				Run the Node.js command from the cline-remote repository. For the first build, run{" "}
				<code>npm ci</code>, then <code>npm run build:protocol</code> and{" "}
				<code>npm run build --workspace cline-remote-agent</code>.
			</p>
			<CopyableCommand label="Run with Node.js 22+" command={details.connectCommand} />
			{details.connectDockerCommand !== undefined && (
				<div className="space-y-2">
					<p className="text-xs text-slate-300">
						For Docker, build the image first with{" "}
						<code>docker build -t cline-remote-agent --target agent .</code>
					</p>
					<CopyableCommand label="Run with Docker" command={details.connectDockerCommand} />
				</div>
			)}
		</div>
	);
}

interface DialogFrameProps {
	title: string;
	onClose: () => void;
	children: ReactNode;
	/** Tailwind max-width class for the dialog panel; defaults to `max-w-lg`. */
	maxWidthClass?: string;
}

/** Centered modal frame (backdrop click / Esc close, focus-trapped while open). */
export function DialogFrame({
	title,
	onClose,
	children,
	maxWidthClass = "max-w-lg",
}: DialogFrameProps) {
	const dialogRef = useRef<HTMLDivElement>(null);
	useFocusTrap(true, dialogRef, onClose);

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center p-4">
			<button
				type="button"
				aria-label="Close dialog"
				tabIndex={-1}
				onClick={onClose}
				className="absolute inset-0 bg-black/65"
			/>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-label={title}
				tabIndex={-1}
				className={`relative z-10 flex max-h-[90vh] w-full ${maxWidthClass} flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-2xl outline-none`}
			>
				<div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
					<h3 className="text-sm font-semibold text-slate-100">{title}</h3>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close"
						className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center"
					>
						<svg
							viewBox="0 0 24 24"
							width="16"
							height="16"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							aria-hidden="true"
						>
							<path d="M6 6l12 12M18 6L6 18" />
						</svg>
					</button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
			</div>
		</div>
	);
}

export interface AddMachineDialogProps {
	open: boolean;
	onClose: () => void;
}

/** "Add machine": asks for a name, creates a pairing token and shows the connect commands. */
export function AddMachineDialog({ open, onClose }: AddMachineDialogProps) {
	const refreshMachines = useAppStore((state) => state.actions.refreshMachines);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const [name, setName] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | undefined>(undefined);
	const [result, setResult] = useState<PairingTokenResponse | undefined>(undefined);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!open) return;
		setName("");
		setError(undefined);
		setResult(undefined);
		setPending(false);
		const timer = setTimeout(() => inputRef.current?.focus(), 0);
		return () => clearTimeout(timer);
	}, [open]);

	if (!open) return null;

	const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		const trimmed = name.trim();
		if (pending || trimmed.length === 0) return;
		setPending(true);
		setError(undefined);
		try {
			const created = await api.createPairingToken(trimmed);
			setResult(created);
			await refreshMachines().catch(() => {
				// The machines list also refreshes from the socket's `machines` frame.
			});
		} catch (err) {
			const message = err instanceof HttpError ? err.message : "Unable to create a pairing token.";
			setError(message);
			pushToast("error", message);
		} finally {
			setPending(false);
		}
	};

	return (
		<DialogFrame
			title={result ? "Machine paired — connect the agent" : "Add machine"}
			onClose={onClose}
		>
			{result ? (
				<div className="space-y-4">
					<TokenDetailsView details={result} />
					<p className="text-xs text-slate-500">
						<strong className="font-medium text-slate-400">{result.name}</strong> appears offline in
						the sidebar until the agent connects with this token.
					</p>
					<div className="flex justify-end">
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg bg-mint-400 px-3 py-1.5 text-sm font-semibold text-on-mint hover:bg-mint-200 pointer-coarse:min-h-11"
						>
							Done
						</button>
					</div>
				</div>
			) : (
				<form onSubmit={onSubmit} className="space-y-4">
					<div>
						<label htmlFor="machine-name" className="block text-sm font-medium text-slate-300">
							Machine name
						</label>
						<input
							id="machine-name"
							ref={inputRef}
							value={name}
							onChange={(event) => setName(event.target.value)}
							maxLength={80}
							placeholder="e.g. build-box"
							disabled={pending}
							className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 focus:ring-2 focus:ring-mint-500/30 disabled:opacity-60 pointer-coarse:min-h-11"
						/>
						<p className="mt-1 text-xs text-slate-500">
							A label for the machine running `cline-remote-agent`.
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
							disabled={pending || name.trim().length === 0}
							className="rounded-lg bg-mint-400 px-3 py-1.5 text-sm font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
						>
							{pending ? "Creating…" : "Generate pairing token"}
						</button>
					</div>
				</form>
			)}
		</DialogFrame>
	);
}
