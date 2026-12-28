import type {
	MachineView,
	McpServerInput,
	McpServerTransportInput,
	McpServerView,
} from "@cline-remote/protocol";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

interface SecretRow {
	id: string;
	key: string;
	value: string;
	/** True for a key that already exists on the server; a blank value keeps the stored secret. */
	stored: boolean;
}

let secretRowCounter = 0;

function newSecretRow(key = "", value = "", stored = false): SecretRow {
	secretRowCounter += 1;
	return { id: `secret_${secretRowCounter}`, key, value, stored };
}

interface ServerFormState {
	name: string;
	transport: "stdio" | "streamableHttp" | "sse";
	command: string;
	args: string;
	cwd: string;
	env: SecretRow[];
	url: string;
	headers: SecretRow[];
	autoApprove: string;
	editing: boolean;
}

const EMPTY_FORM: ServerFormState = {
	name: "",
	transport: "stdio",
	command: "",
	args: "",
	cwd: "",
	env: [],
	url: "",
	headers: [],
	autoApprove: "",
	editing: false,
};

const TRANSPORT_LABEL: Record<McpServerView["transport"]["type"], string> = {
	stdio: "stdio",
	sse: "SSE",
	streamableHttp: "HTTP",
};

const STATUS_DOT: Record<NonNullable<McpServerView["status"]>, string> = {
	ok: "bg-mint-400",
	error: "bg-red-500",
	unknown: "bg-slate-600",
};

function statusLabel(server: McpServerView): string {
	if (server.disabled) return "Disabled";
	if (server.status === "error") return "Error";
	return server.status === "ok" ? "Ready" : "Unknown";
}

function parseLines(value: string): string[] {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

function parseList(value: string): string[] {
	return value
		.split(/[\n,]/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function toSecretMap(rows: SecretRow[]): Record<string, string> | undefined {
	const entries: Array<[string, string]> = [];
	for (const row of rows) {
		const key = row.key.trim();
		if (key.length === 0) continue;
		entries.push([key, row.value]);
	}
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function serverToForm(server: McpServerView): ServerFormState {
	const base: ServerFormState = {
		...EMPTY_FORM,
		name: server.name,
		transport: server.transport.type,
		autoApprove: (server.autoApprove ?? []).join(", "),
		editing: true,
	};
	if (server.transport.type === "stdio") {
		return {
			...base,
			command: server.transport.command,
			args: (server.transport.args ?? []).join("\n"),
			cwd: server.transport.cwd ?? "",
			env: (server.transport.envKeys ?? []).map((key) => newSecretRow(key, "", true)),
		};
	}
	return {
		...base,
		url: server.transport.url,
		headers: (server.transport.headerKeys ?? []).map((key) => newSecretRow(key, "", true)),
	};
}

function buildServerInput(form: ServerFormState): McpServerInput {
	let transport: McpServerTransportInput;
	if (form.transport === "stdio") {
		const args = parseLines(form.args);
		const env = toSecretMap(form.env);
		transport = {
			type: "stdio",
			command: form.command.trim(),
			...(args.length > 0 ? { args } : {}),
			...(form.cwd.trim().length > 0 ? { cwd: form.cwd.trim() } : {}),
			...(env !== undefined ? { env } : {}),
		};
	} else {
		const headers = toSecretMap(form.headers);
		transport = {
			type: form.transport,
			url: form.url.trim(),
			...(headers !== undefined ? { headers } : {}),
		};
	}
	return {
		name: form.name.trim(),
		transport,
		autoApprove: parseList(form.autoApprove),
	};
}

interface InspectionView {
	name: string;
	connected: boolean;
	error?: string;
	tools: Array<{ name: string; description?: string }>;
}

function parseInspection(raw: unknown): InspectionView | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const tools: Array<{ name: string; description?: string }> = [];
	if (Array.isArray(record.tools)) {
		for (const tool of record.tools) {
			if (typeof tool !== "object" || tool === null) continue;
			const item = tool as Record<string, unknown>;
			if (typeof item.name !== "string") continue;
			tools.push({
				name: item.name,
				...(typeof item.description === "string" ? { description: item.description } : {}),
			});
		}
	}
	return {
		name: typeof record.name === "string" ? record.name : "",
		connected: record.connected === true,
		...(typeof record.error === "string" ? { error: record.error } : {}),
		tools,
	};
}

interface OAuthSnapshotView {
	urls: string[];
	error?: { code: string; message: string };
}

function parseOAuthSnapshot(raw: unknown): OAuthSnapshotView | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const urls = Array.isArray(record.urls)
		? record.urls.filter((url): url is string => typeof url === "string")
		: [];
	const errorRecord = record.error;
	let error: { code: string; message: string } | undefined;
	if (typeof errorRecord === "object" && errorRecord !== null) {
		const fields = errorRecord as Record<string, unknown>;
		error = {
			code: typeof fields.code === "string" ? fields.code : "mcp_oauth_failed",
			message: typeof fields.message === "string" ? fields.message : "Authorization failed.",
		};
	}
	return { urls, ...(error !== undefined ? { error } : {}) };
}

function needsOAuth(server: McpServerView): boolean {
	if (server.transport.type === "stdio") return false;
	if (server.oauth?.authorizationRequired === true) return true;
	return server.error !== undefined && /oauth|authori[sz]e/i.test(server.error);
}

function transportSummary(server: McpServerView): string {
	if (server.transport.type === "stdio") {
		return [server.transport.command, ...(server.transport.args ?? [])].join(" ");
	}
	return server.transport.url;
}

interface SecretListProps {
	label: string;
	keyPlaceholder: string;
	rows: SecretRow[];
	onChange: (index: number, patch: Partial<SecretRow>) => void;
	onAdd: () => void;
	onRemove: (index: number) => void;
}

function SecretList({ label, keyPlaceholder, rows, onChange, onAdd, onRemove }: SecretListProps) {
	return (
		<div>
			<div className="flex items-center justify-between">
				<span className="text-xs font-medium text-slate-400">{label}</span>
				<button
					type="button"
					onClick={onAdd}
					className="rounded border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
				>
					+ Add
				</button>
			</div>
			{rows.length === 0 ? (
				<p className="mt-1 text-[11px] text-slate-500">None.</p>
			) : (
				<div className="mt-1 space-y-1.5">
					{rows.map((row, index) => (
						<div key={row.id} className="flex items-center gap-1.5">
							<input
								value={row.key}
								onChange={(event) => onChange(index, { key: event.target.value, stored: false })}
								placeholder={keyPlaceholder}
								aria-label={`${label} key`}
								className="w-36 shrink-0 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
							<input
								type="password"
								value={row.value}
								onChange={(event) => onChange(index, { value: event.target.value })}
								placeholder={row.stored ? "unchanged" : "value"}
								aria-label={`${label} value`}
								className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
							<button
								type="button"
								onClick={() => onRemove(index)}
								aria-label={`Remove ${label} entry`}
								className="rounded-md border border-slate-700 px-2 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								×
							</button>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function InspectionPanel({
	server,
	data,
	onBack,
}: {
	server: string;
	data: unknown;
	onBack: () => void;
}) {
	const view = parseInspection(data);
	return (
		<div className="space-y-3">
			<div className="flex items-center justify-between gap-2">
				<h4 className="text-sm font-semibold text-slate-100">Inspect — {server}</h4>
				<button
					type="button"
					onClick={onBack}
					className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
				>
					Back
				</button>
			</div>
			{view === undefined ? (
				<pre className="max-h-64 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
					{JSON.stringify(data, null, 2)}
				</pre>
			) : (
				<div className="space-y-2">
					{view.connected ? (
						<p className="text-xs text-emerald-300">
							Connected — {view.tools.length} {view.tools.length === 1 ? "tool" : "tools"}.
						</p>
					) : (
						<p className="rounded-lg border border-amber-800/70 bg-amber-950/50 px-2 py-1.5 text-xs text-amber-300">
							{view.error ?? "The server is not connected."}
						</p>
					)}
					{view.tools.length === 0 ? (
						<p className="text-xs text-slate-500">No tools reported.</p>
					) : (
						<ul className="divide-y divide-slate-800/70 rounded-lg border border-slate-800 bg-slate-950/60">
							{view.tools.map((tool) => (
								<li key={tool.name} className="px-3 py-2">
									<p className="font-mono text-xs text-slate-200">{tool.name}</p>
									{tool.description !== undefined && tool.description.trim().length > 0 && (
										<p className="mt-0.5 text-[11px] text-slate-400">{tool.description}</p>
									)}
								</li>
							))}
						</ul>
					)}
					<p className="text-[11px] text-slate-500">
						Resources are not exposed by this hub&apos;s inspect API.
					</p>
				</div>
			)}
		</div>
	);
}

interface OAuthState {
	server: string;
	loginId?: string;
	status: "starting" | "waiting" | "done" | "error";
	message?: string;
}

function oauthSummary(oauth: OAuthState): string {
	if (oauth.status === "starting") return `Starting authorization for ${oauth.server}…`;
	if (oauth.status === "waiting") {
		return `Waiting for ${oauth.server} authorization — finish the login in the browser tab that opened.`;
	}
	if (oauth.status === "done") return `${oauth.server} authorized.`;
	return `Authorization failed for ${oauth.server}: ${oauth.message ?? "unknown error"}`;
}

export interface McpDialogProps {
	machine: MachineView;
	onClose: () => void;
}

/**
 * MCP server management dialog: list local stdio and remote HTTP/SSE servers, add/edit/delete,
 * enable/disable, inspect tools, quick-install from the registry (`cline mcp add` args) and run
 * the browser OAuth flow for remote servers.
 */
export function McpDialog({ machine, onClose }: McpDialogProps) {
	const mcpState = useAppStore((state) => state.mcpByMachine[machine.id]);
	const loadMcp = useAppStore((state) => state.actions.loadMcp);
	const upsertMcp = useAppStore((state) => state.actions.upsertMcp);
	const setMcpDisabled = useAppStore((state) => state.actions.setMcpDisabled);
	const deleteMcp = useAppStore((state) => state.actions.deleteMcp);
	const inspectMcp = useAppStore((state) => state.actions.inspectMcp);
	const installMcp = useAppStore((state) => state.actions.installMcp);
	const startMcpOAuth = useAppStore((state) => state.actions.startMcpOAuth);
	const pollMcpOAuth = useAppStore((state) => state.actions.pollMcpOAuth);
	const cancelMcpOAuth = useAppStore((state) => state.actions.cancelMcpOAuth);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const [formOpen, setFormOpen] = useState(false);
	const [form, setForm] = useState<ServerFormState>(EMPTY_FORM);
	const [formError, setFormError] = useState<string | undefined>(undefined);
	const [saving, setSaving] = useState(false);
	const [quickAddOpen, setQuickAddOpen] = useState(false);
	const [quickArgs, setQuickArgs] = useState("");
	const [quickError, setQuickError] = useState<string | undefined>(undefined);
	const [installing, setInstalling] = useState(false);
	const [busyServer, setBusyServer] = useState<string | undefined>(undefined);
	const [deleteTarget, setDeleteTarget] = useState<string | undefined>(undefined);
	const [inspection, setInspection] = useState<{ server: string; data: unknown } | undefined>(
		undefined,
	);
	const [oauth, setOAuth] = useState<OAuthState | undefined>(undefined);
	const openedUrlsRef = useRef(new Set<string>());
	const activeLoginRef = useRef<string | undefined>(undefined);

	const servers = mcpState?.servers ?? [];

	// Refresh the server list whenever the dialog opens.
	useEffect(() => {
		void loadMcp(machine.id, true);
	}, [machine.id, loadMcp]);

	// Cancel any in-flight OAuth login when the dialog closes.
	useEffect(() => {
		return () => {
			const loginId = activeLoginRef.current;
			activeLoginRef.current = undefined;
			if (loginId !== undefined) {
				void cancelMcpOAuth(machine.id, loginId).catch(() => undefined);
			}
		};
	}, [machine.id, cancelMcpOAuth]);

	// Poll the OAuth login every 2 s until it settles.
	useEffect(() => {
		if (oauth === undefined || oauth.loginId === undefined || oauth.status !== "waiting") return;
		const { loginId, server } = oauth;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const openUrl = (url: string): void => {
			if (openedUrlsRef.current.has(url)) return;
			openedUrlsRef.current.add(url);
			window.open(url, "_blank", "noopener,noreferrer");
		};
		const tick = async (): Promise<void> => {
			try {
				const result = await pollMcpOAuth(machine.id, loginId);
				if (cancelled) return;
				const snapshot = parseOAuthSnapshot(result.snapshot);
				for (const url of snapshot?.urls ?? []) openUrl(url);
				if (result.done) {
					activeLoginRef.current = undefined;
					if (snapshot?.error !== undefined) {
						setOAuth({ server, loginId, status: "error", message: snapshot.error.message });
					} else {
						setOAuth({ server, loginId, status: "done" });
						void loadMcp(machine.id, true);
					}
					return;
				}
				timer = setTimeout(() => void tick(), 2_000);
			} catch (error) {
				if (cancelled) return;
				activeLoginRef.current = undefined;
				setOAuth({
					server,
					loginId,
					status: "error",
					message: error instanceof Error ? error.message : "Authorization failed.",
				});
			}
		};
		void tick();
		return () => {
			cancelled = true;
			if (timer !== undefined) clearTimeout(timer);
		};
	}, [oauth, machine.id, pollMcpOAuth, loadMcp]);

	const openAddForm = () => {
		setForm({ ...EMPTY_FORM, env: [], headers: [] });
		setFormError(undefined);
		setFormOpen(true);
		setQuickAddOpen(false);
	};

	const openEditForm = (server: McpServerView) => {
		setForm(serverToForm(server));
		setFormError(undefined);
		setFormOpen(true);
		setQuickAddOpen(false);
	};

	const updateForm = <K extends keyof ServerFormState>(key: K, value: ServerFormState[K]) => {
		setForm((current) => ({ ...current, [key]: value }));
	};

	const updateSecret = (listKey: "env" | "headers", index: number, patch: Partial<SecretRow>) => {
		setForm((current) => ({
			...current,
			[listKey]: current[listKey].map((row, i) => (i === index ? { ...row, ...patch } : row)),
		}));
	};

	const addSecret = (listKey: "env" | "headers") => {
		setForm((current) => ({
			...current,
			[listKey]: [...current[listKey], newSecretRow()],
		}));
	};

	const removeSecret = (listKey: "env" | "headers", index: number) => {
		setForm((current) => ({
			...current,
			[listKey]: current[listKey].filter((_, i) => i !== index),
		}));
	};

	const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (saving) return;
		const name = form.name.trim();
		if (name.length === 0) {
			setFormError("A server name is required.");
			return;
		}
		if (form.transport === "stdio" && form.command.trim().length === 0) {
			setFormError("A command is required for stdio servers.");
			return;
		}
		if (form.transport !== "stdio" && !/^https?:\/\//i.test(form.url.trim())) {
			setFormError("A remote URL starting with http:// or https:// is required.");
			return;
		}
		setSaving(true);
		setFormError(undefined);
		try {
			await upsertMcp(machine.id, buildServerInput(form));
			pushToast("info", form.editing ? `Updated ${name}.` : `Added ${name}.`);
			setFormOpen(false);
			setForm(EMPTY_FORM);
			await loadMcp(machine.id, true);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unable to save the server.";
			setFormError(message);
			pushToast("error", message);
		} finally {
			setSaving(false);
		}
	};

	const handleQuickAdd = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (installing) return;
		const args = quickArgs
			.trim()
			.split(/\s+/)
			.filter((arg) => arg.length > 0);
		if (args.length === 0) {
			setQuickError("Enter the install arguments, e.g. filesystem -- npx -y @pkg/server .");
			return;
		}
		setInstalling(true);
		setQuickError(undefined);
		try {
			const result = await installMcp(machine.id, args);
			pushToast(
				"info",
				result.warnings.length > 0
					? `Installed ${result.name}: ${result.warnings.join(" ")}`
					: `Installed ${result.name}.`,
			);
			setQuickAddOpen(false);
			setQuickArgs("");
			await loadMcp(machine.id, true);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unable to install the server.";
			setQuickError(message);
			pushToast("error", message);
		} finally {
			setInstalling(false);
		}
	};

	const handleToggle = async (server: McpServerView) => {
		setBusyServer(server.name);
		try {
			await setMcpDisabled(machine.id, server.name, !server.disabled);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to update the server.");
		} finally {
			setBusyServer((current) => (current === server.name ? undefined : current));
		}
	};

	const handleDelete = async (name: string) => {
		setBusyServer(name);
		try {
			await deleteMcp(machine.id, name);
			pushToast("info", `Deleted ${name}.`);
			setDeleteTarget(undefined);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to delete the server.");
		} finally {
			setBusyServer((current) => (current === name ? undefined : current));
		}
	};

	const handleInspect = async (server: McpServerView) => {
		setBusyServer(server.name);
		try {
			const data = await inspectMcp(machine.id, server.name);
			setInspection({ server: server.name, data });
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to inspect the server.");
		} finally {
			setBusyServer((current) => (current === server.name ? undefined : current));
		}
	};

	const handleAuthorize = async (server: McpServerView) => {
		openedUrlsRef.current = new Set();
		setOAuth({ server: server.name, status: "starting" });
		try {
			const { loginId, url } = await startMcpOAuth(machine.id, server.name);
			activeLoginRef.current = loginId;
			if (url !== undefined) {
				openedUrlsRef.current.add(url);
				window.open(url, "_blank", "noopener,noreferrer");
			}
			setOAuth({ server: server.name, loginId, status: "waiting" });
		} catch (error) {
			setOAuth({
				server: server.name,
				status: "error",
				message: error instanceof Error ? error.message : "Unable to start authorization.",
			});
		}
	};

	const handleCancelOAuth = async () => {
		const loginId = activeLoginRef.current;
		activeLoginRef.current = undefined;
		if (loginId !== undefined) {
			try {
				await cancelMcpOAuth(machine.id, loginId);
			} catch {
				// Best effort: the banner is dismissed regardless.
			}
		}
		setOAuth(undefined);
	};

	return (
		<DialogFrame
			title={`MCP servers — ${machine.name}`}
			onClose={onClose}
			maxWidthClass="max-w-2xl"
		>
			<div className="space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div className="min-w-0">
						<p className="text-xs text-slate-400">
							Servers configured on this machine. Changes apply to new sessions.
						</p>
						{mcpState?.settingsPath !== undefined && (
							<p className="mt-0.5 break-all font-mono text-[10px] text-slate-600">
								{mcpState.settingsPath}
							</p>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						<button
							type="button"
							onClick={() => {
								setQuickAddOpen((open) => !open);
								setQuickArgs("");
								setQuickError(undefined);
								setFormOpen(false);
							}}
							className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
						>
							Quick add
						</button>
						<button
							type="button"
							onClick={openAddForm}
							className="rounded-md bg-mint-400 px-2.5 py-1 text-xs font-semibold text-on-mint hover:bg-mint-200 pointer-coarse:min-h-11"
						>
							Add server
						</button>
					</div>
				</div>

				{oauth !== undefined && (
					<div
						role="status"
						className={`flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
							oauth.status === "error"
								? "border-red-900 bg-red-950/60 text-red-300"
								: oauth.status === "done"
									? "border-emerald-800 bg-emerald-950/50 text-emerald-300"
									: "border-mint-800 bg-mint-950/40 text-mint-200"
						}`}
					>
						<span className="min-w-0 flex-1 break-words">{oauthSummary(oauth)}</span>
						{oauth.status === "waiting" ? (
							<button
								type="button"
								onClick={() => void handleCancelOAuth()}
								className="shrink-0 rounded-md border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								Cancel
							</button>
						) : (
							<button
								type="button"
								onClick={() => setOAuth(undefined)}
								className="shrink-0 rounded-md border border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								Dismiss
							</button>
						)}
					</div>
				)}

				{quickAddOpen && (
					<form
						onSubmit={handleQuickAdd}
						className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3"
					>
						<h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
							Quick add (registry)
						</h4>
						<p className="text-[11px] text-slate-500">
							Mirrors <code className="font-mono">cline mcp add</code>: server name, then the
							command (or <code className="font-mono">--</code> separator) and its arguments.
						</p>
						<input
							value={quickArgs}
							onChange={(event) => setQuickArgs(event.target.value)}
							placeholder="filesystem -- npx -y @modelcontextprotocol/server-filesystem ."
							aria-label="MCP install arguments"
							className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
						/>
						{quickError !== undefined && (
							<p role="alert" className="text-xs text-red-300">
								{quickError}
							</p>
						)}
						<div className="flex justify-end gap-2">
							<button
								type="button"
								onClick={() => setQuickAddOpen(false)}
								className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								Cancel
							</button>
							<button
								type="submit"
								disabled={installing}
								className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{installing ? "Installing…" : "Install"}
							</button>
						</div>
					</form>
				)}

				{formOpen && (
					<form
						onSubmit={handleSubmit}
						className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3"
					>
						<h4 className="text-sm font-semibold text-slate-100">
							{form.editing ? `Edit ${form.name}` : "Add server"}
						</h4>
						<p className="rounded-lg border border-amber-800/60 bg-amber-950/50 px-2 py-1.5 text-[11px] text-amber-200">
							{form.editing
								? "Leave a secret value blank to keep the stored value. Removing a key removes the secret."
								: "A local stdio server runs a program on this machine; only add servers you trust."}
						</p>
						<div className="grid gap-2 sm:grid-cols-2">
							<div>
								<label
									htmlFor="mcp-server-name"
									className="block text-xs font-medium text-slate-400"
								>
									Name
								</label>
								<input
									id="mcp-server-name"
									value={form.name}
									disabled={form.editing}
									onChange={(event) => updateForm("name", event.target.value)}
									placeholder="filesystem"
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
								/>
							</div>
							<div>
								<label
									htmlFor="mcp-server-transport"
									className="block text-xs font-medium text-slate-400"
								>
									Transport
								</label>
								<select
									id="mcp-server-transport"
									value={form.transport}
									onChange={(event) =>
										updateForm("transport", event.target.value as ServerFormState["transport"])
									}
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-mint-500 pointer-coarse:min-h-11"
								>
									<option value="stdio">stdio — local command</option>
									<option value="streamableHttp">streamableHttp — remote HTTP</option>
									<option value="sse">sse — legacy remote SSE</option>
								</select>
							</div>
						</div>

						{form.transport === "stdio" ? (
							<>
								<div>
									<label
										htmlFor="mcp-server-command"
										className="block text-xs font-medium text-slate-400"
									>
										Command
									</label>
									<input
										id="mcp-server-command"
										value={form.command}
										onChange={(event) => updateForm("command", event.target.value)}
										placeholder="npx"
										className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
									/>
								</div>
								<div>
									<label
										htmlFor="mcp-server-args"
										className="block text-xs font-medium text-slate-400"
									>
										Arguments (one per line)
									</label>
									<textarea
										id="mcp-server-args"
										value={form.args}
										onChange={(event) => updateForm("args", event.target.value)}
										rows={3}
										placeholder={"-y\n@modelcontextprotocol/server-filesystem\n."}
										className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500"
									/>
								</div>
								<div>
									<label
										htmlFor="mcp-server-cwd"
										className="block text-xs font-medium text-slate-400"
									>
										Working directory (optional)
									</label>
									<input
										id="mcp-server-cwd"
										value={form.cwd}
										onChange={(event) => updateForm("cwd", event.target.value)}
										placeholder="/absolute/path"
										className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
									/>
								</div>
								<SecretList
									label="Environment variables"
									keyPlaceholder="API_KEY"
									rows={form.env}
									onChange={(index, patch) => updateSecret("env", index, patch)}
									onAdd={() => addSecret("env")}
									onRemove={(index) => removeSecret("env", index)}
								/>
							</>
						) : (
							<>
								<div>
									<label
										htmlFor="mcp-server-url"
										className="block text-xs font-medium text-slate-400"
									>
										URL
									</label>
									<input
										id="mcp-server-url"
										value={form.url}
										onChange={(event) => updateForm("url", event.target.value)}
										placeholder="https://example.com/mcp"
										className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
									/>
								</div>
								<SecretList
									label="Headers"
									keyPlaceholder="Authorization"
									rows={form.headers}
									onChange={(index, patch) => updateSecret("headers", index, patch)}
									onAdd={() => addSecret("headers")}
									onRemove={(index) => removeSecret("headers", index)}
								/>
							</>
						)}

						<div>
							<label
								htmlFor="mcp-server-auto-approve"
								className="block text-xs font-medium text-slate-400"
							>
								Auto-approve tools (comma separated)
							</label>
							<input
								id="mcp-server-auto-approve"
								value={form.autoApprove}
								onChange={(event) => updateForm("autoApprove", event.target.value)}
								placeholder="read_file, write_file"
								className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
						</div>

						{formError !== undefined && (
							<p role="alert" className="text-xs text-red-300">
								{formError}
							</p>
						)}
						<div className="flex justify-end gap-2">
							<button
								type="button"
								disabled={saving}
								onClick={() => {
									setFormOpen(false);
									setForm(EMPTY_FORM);
								}}
								className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								Cancel
							</button>
							<button
								type="submit"
								disabled={saving}
								className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{saving ? "Saving…" : form.editing ? "Save changes" : "Add server"}
							</button>
						</div>
					</form>
				)}

				{inspection !== undefined ? (
					<InspectionPanel
						server={inspection.server}
						data={inspection.data}
						onBack={() => setInspection(undefined)}
					/>
				) : (
					<>
						{mcpState?.status === "error" && mcpState.error !== undefined && (
							<p
								role="alert"
								className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
							>
								{mcpState.error}
							</p>
						)}
						{mcpState === undefined || (mcpState.status === "loading" && servers.length === 0) ? (
							<p className="px-1 py-6 text-center text-xs text-slate-500">Loading…</p>
						) : servers.length === 0 ? (
							<p className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
								No MCP servers configured on this machine yet.
							</p>
						) : (
							<ul className="space-y-2">
								{servers.map((server) => {
									const busy = busyServer === server.name;
									const status = server.status ?? "unknown";
									const confirmingDelete = deleteTarget === server.name;
									const autoApproveCount = server.autoApprove?.length ?? 0;
									return (
										<li
											key={server.name}
											className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5"
										>
											<div className="flex items-start gap-2">
												<span
													aria-hidden="true"
													title={statusLabel(server)}
													className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
														server.disabled ? "bg-slate-600" : STATUS_DOT[status]
													}`}
												/>
												<div className="min-w-0 flex-1">
													<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
														<span className="truncate text-sm font-medium text-slate-100">
															{server.name}
														</span>
														<span className="rounded-full border border-slate-700 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-300">
															{TRANSPORT_LABEL[server.transport.type]}
														</span>
														{autoApproveCount > 0 && (
															<span className="text-[11px] text-slate-500">
																{autoApproveCount} auto-approved
															</span>
														)}
														<span className="text-[11px] text-slate-500">
															{statusLabel(server)}
														</span>
													</div>
													<p
														title={transportSummary(server)}
														className="mt-0.5 truncate font-mono text-[11px] text-slate-500"
													>
														{transportSummary(server)}
													</p>
													{server.error !== undefined && (
														<p className="mt-1 text-[11px] text-amber-300">{server.error}</p>
													)}
												</div>
												<label className="flex shrink-0 items-center gap-1.5 text-[11px] text-slate-400">
													<input
														type="checkbox"
														checked={!server.disabled}
														disabled={busy}
														onChange={() => void handleToggle(server)}
														aria-label={`Enable ${server.name}`}
														className="h-4 w-4 accent-mint-500 disabled:opacity-40 pointer-coarse:h-5 pointer-coarse:w-5"
													/>
													{server.disabled ? "Off" : "On"}
												</label>
											</div>
											<div className="mt-2 flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													disabled={busy}
													onClick={() => void handleInspect(server)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Inspect
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => openEditForm(server)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Edit
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => setDeleteTarget(server.name)}
													className="rounded-md border border-red-900/60 px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-950/50 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Delete
												</button>
												{needsOAuth(server) && (
													<button
														type="button"
														disabled={
															busy || oauth?.status === "waiting" || oauth?.status === "starting"
														}
														onClick={() => void handleAuthorize(server)}
														className="rounded-md border border-mint-700 px-2 py-1 text-xs font-medium text-mint-300 hover:bg-mint-950/50 disabled:opacity-50 pointer-coarse:min-h-11"
													>
														Authorize OAuth
													</button>
												)}
												{confirmingDelete && (
													<span className="ml-auto flex items-center gap-1.5 text-[11px] text-slate-300">
														Delete {server.name}?
														<button
															type="button"
															disabled={busy}
															onClick={() => setDeleteTarget(undefined)}
															className="rounded-md border border-slate-700 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
														>
															Cancel
														</button>
														<button
															type="button"
															disabled={busy}
															onClick={() => void handleDelete(server.name)}
															className="rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11"
														>
															{busy ? "Deleting…" : "Delete"}
														</button>
													</span>
												)}
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</>
				)}
			</div>
		</DialogFrame>
	);
}
