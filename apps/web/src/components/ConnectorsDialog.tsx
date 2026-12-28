import type { ConnectorChannel, MachineView } from "@cline-remote/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

const CHANNEL_LABELS: Record<string, string> = {
	telegram: "Telegram",
	slack: "Slack",
	discord: "Discord",
	gchat: "Google Chat",
	whatsapp: "WhatsApp",
	linear: "Linear",
};

const FIELD_LABELS: Record<string, string> = {
	botToken: "Bot token",
	baseUrl: "Public base URL",
	signingSecret: "Signing secret",
	appToken: "App-level token (Socket Mode)",
	applicationId: "Application ID",
	publicKey: "Public key",
	credentialsJson: "Service account credentials JSON",
	phoneNumberId: "Phone number ID",
	accessToken: "Access token",
	appSecret: "App secret",
	verifyToken: "Webhook verify token",
	apiKey: "API key",
	webhookSecret: "Webhook signing secret",
};

const WEBHOOK_CHANNELS = new Set(["discord", "gchat", "whatsapp", "linear"]);

function channelLabel(channel: string): string {
	return CHANNEL_LABELS[channel] ?? channel;
}

function fieldLabel(key: string): string {
	if (FIELD_LABELS[key] !== undefined) return FIELD_LABELS[key];
	return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (char) => char.toUpperCase());
}

function statusLabel(channel: ConnectorChannel): string {
	if (!channel.configured) return "Not configured";
	if (channel.status === "error") return "Error";
	if (channel.running || channel.status === "running") return "Running";
	return "Stopped";
}

function statusBadgeClass(channel: ConnectorChannel): string {
	if (channel.status === "error") return "border-red-800 bg-red-950/60 text-red-300";
	if (channel.running || channel.status === "running")
		return "border-emerald-800 bg-emerald-950/50 text-emerald-300";
	if (channel.configured) return "border-slate-700 bg-slate-800/70 text-slate-300";
	return "border-slate-800 bg-slate-950/60 text-slate-500";
}

function initialFieldValues(channel: ConnectorChannel): Record<string, string> {
	const values: Record<string, string> = {};
	for (const field of channel.fields) {
		// Secrets are write-only: blank input means "unchanged" on save.
		values[field.key] = field.secret ? "" : (field.value ?? "");
	}
	return values;
}

function webhookUrl(channel: string, baseUrl: string): string {
	const trimmed = baseUrl.trim().replace(/\/+$/, "");
	return `${trimmed.length > 0 ? trimmed : "https://your-host"}/api/webhooks/${channel}`;
}

export interface ConnectorsDialogProps {
	machine: MachineView;
	onClose: () => void;
}

/**
 * Chat connector management dialog: configure, start, stop and delete Cline bot connectors
 * (Telegram, Slack, Discord, Google Chat, WhatsApp, Linear) on one machine.
 */
export function ConnectorsDialog({ machine, onClose }: ConnectorsDialogProps) {
	const connectorsState = useAppStore((state) => state.connectorsByMachine[machine.id]);
	const loadConnectors = useAppStore((state) => state.actions.loadConnectors);
	const configureConnector = useAppStore((state) => state.actions.configureConnector);
	const deleteConnectorConfig = useAppStore((state) => state.actions.deleteConnectorConfig);
	const startConnector = useAppStore((state) => state.actions.startConnector);
	const stopConnector = useAppStore((state) => state.actions.stopConnector);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const [editing, setEditing] = useState<string | undefined>(undefined);
	const [values, setValues] = useState<Record<string, string>>({});
	const [formError, setFormError] = useState<string | undefined>(undefined);
	const [saving, setSaving] = useState(false);
	const [busyChannel, setBusyChannel] = useState<string | undefined>(undefined);
	const [deleteTarget, setDeleteTarget] = useState<string | undefined>(undefined);

	const channels = connectorsState?.channels ?? [];

	// Refresh the channel list whenever the dialog opens.
	useEffect(() => {
		void loadConnectors(machine.id, true);
	}, [machine.id, loadConnectors]);

	const openForm = (channel: ConnectorChannel) => {
		if (editing === channel.channel) {
			setEditing(undefined);
			setFormError(undefined);
			return;
		}
		setEditing(channel.channel);
		setValues(initialFieldValues(channel));
		setFormError(undefined);
		setDeleteTarget(undefined);
	};

	const updateValue = (key: string, value: string) => {
		setValues((current) => ({ ...current, [key]: value }));
	};

	const handleSave = async (event: FormEvent<HTMLFormElement>, channel: ConnectorChannel) => {
		event.preventDefault();
		if (saving) return;
		const config: Record<string, string> = {};
		for (const field of channel.fields) {
			const value = (values[field.key] ?? "").trim();
			// Empty secrets are omitted so the agent keeps the stored secret.
			if (field.secret && value.length === 0) continue;
			config[field.key] = value;
		}
		setSaving(true);
		setFormError(undefined);
		try {
			await configureConnector(machine.id, channel.channel, config);
			pushToast("info", `Saved ${channelLabel(channel.channel)} connector config.`);
			setEditing(undefined);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unable to save the connector.";
			setFormError(message);
			pushToast("error", message);
		} finally {
			setSaving(false);
		}
	};

	const handleStart = async (channel: ConnectorChannel) => {
		setBusyChannel(channel.channel);
		try {
			const { result } = await startConnector(machine.id, channel.channel);
			if (!result.ok) {
				pushToast(
					"error",
					result.error ?? `Unable to start ${channelLabel(channel.channel)} connector.`,
				);
			} else {
				pushToast("info", `Started ${channelLabel(channel.channel)} connector.`);
			}
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to start the connector.");
		} finally {
			setBusyChannel((current) => (current === channel.channel ? undefined : current));
		}
	};

	const handleStop = async (channel: ConnectorChannel) => {
		setBusyChannel(channel.channel);
		try {
			await stopConnector(machine.id, channel.channel);
			pushToast("info", `Stopped ${channelLabel(channel.channel)} connector.`);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to stop the connector.");
		} finally {
			setBusyChannel((current) => (current === channel.channel ? undefined : current));
		}
	};

	const handleDelete = async (channel: ConnectorChannel) => {
		setBusyChannel(channel.channel);
		try {
			await deleteConnectorConfig(machine.id, channel.channel);
			pushToast("info", `Deleted ${channelLabel(channel.channel)} connector config.`);
			setDeleteTarget(undefined);
			if (editing === channel.channel) setEditing(undefined);
		} catch (error) {
			pushToast(
				"error",
				error instanceof Error ? error.message : "Unable to delete the connector config.",
			);
		} finally {
			setBusyChannel((current) => (current === channel.channel ? undefined : current));
		}
	};
	return (
		<DialogFrame
			title={`Chat connectors — ${machine.name}`}
			onClose={onClose}
			maxWidthClass="max-w-2xl"
		>
			<div className="space-y-4">
				<p className="rounded-lg border border-amber-800/60 bg-amber-950/50 px-3 py-2 text-[11px] text-amber-200">
					Anyone who can message the bot can run tasks on {machine.name} unless you restrict access
					in the channel&apos;s own settings; per-user allowlists are managed in Cline config for
					now.
				</p>
				<p className="text-xs text-slate-400">
					Connectors run through the machine&apos;s Cline hub. Webhook channels need a public HTTPS
					URL pointing at the Cline machine/hub — register{" "}
					<code className="font-mono text-slate-300">
						&lt;baseUrl&gt;/api/webhooks/&lt;channel&gt;
					</code>{" "}
					with the provider. Slack can use Socket Mode instead (leave the base URL blank).
				</p>

				{connectorsState?.status === "error" && connectorsState.error !== undefined && (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
					>
						{connectorsState.error}
					</p>
				)}
				{connectorsState === undefined ||
				(connectorsState.status === "loading" && channels.length === 0) ? (
					<p className="px-1 py-6 text-center text-xs text-slate-500">Loading…</p>
				) : channels.length === 0 ? (
					<p className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
						No connector channels are available on this machine.
					</p>
				) : (
					<ul className="space-y-2">
						{channels.map((channel) => {
							const busy = busyChannel === channel.channel;
							const open = editing === channel.channel;
							const confirmingDelete = deleteTarget === channel.channel;
							return (
								<li
									key={channel.channel}
									className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5"
								>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<span className="text-sm font-medium text-slate-100">
											{channelLabel(channel.channel)}
										</span>
										<span
											className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${statusBadgeClass(channel)}`}
										>
											{statusLabel(channel)}
										</span>
									</div>
									{channel.error !== undefined && (
										<p className="mt-1 text-[11px] text-amber-300">{channel.error}</p>
									)}
									<div className="mt-2 flex flex-wrap items-center gap-1.5">
										<button
											type="button"
											disabled={busy}
											onClick={() => openForm(channel)}
											className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
										>
											{open ? "Close" : channel.configured ? "Edit config" : "Configure"}
										</button>
										<button
											type="button"
											disabled={busy || !channel.configured || channel.running}
											onClick={() => void handleStart(channel)}
											className="rounded-md border border-emerald-700 px-2 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-950/50 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
										>
											Start
										</button>
										<button
											type="button"
											disabled={busy || !channel.running}
											onClick={() => void handleStop(channel)}
											className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
										>
											Stop
										</button>
										{channel.configured && (
											<button
												type="button"
												disabled={busy}
												onClick={() => setDeleteTarget(channel.channel)}
												className="rounded-md border border-red-900/60 px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-950/50 disabled:opacity-50 pointer-coarse:min-h-11"
											>
												Delete config
											</button>
										)}
										{confirmingDelete && (
											<span className="ml-auto flex flex-wrap items-center gap-1.5 text-[11px] text-slate-300">
												Delete {channelLabel(channel.channel)} config?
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
													onClick={() => void handleDelete(channel)}
													className="rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													{busy ? "Deleting…" : "Delete"}
												</button>
											</span>
										)}
									</div>

									{open && (
										<form
											onSubmit={(event) => void handleSave(event, channel)}
											className="mt-3 space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/60 p-3"
										>
											<h4 className="text-sm font-semibold text-slate-100">
												Configure {channelLabel(channel.channel)}
											</h4>
											{(WEBHOOK_CHANNELS.has(channel.channel) || channel.channel === "slack") && (
												<p className="text-[11px] text-slate-500">
													Webhook channels need a public HTTPS base URL pointing at this
													machine&apos;s Cline hub.
												</p>
											)}
											{channel.fields.map((field) => (
												<div key={field.key}>
													<label
														htmlFor={`connector-${channel.channel}-${field.key}`}
														className="block text-xs font-medium text-slate-400"
													>
														{fieldLabel(field.key)}
														{field.required ? " *" : ""}
														{field.secret && field.set ? " (stored)" : ""}
													</label>
													<input
														id={`connector-${channel.channel}-${field.key}`}
														type={field.secret ? "password" : "text"}
														value={values[field.key] ?? ""}
														onChange={(event) => updateValue(field.key, event.target.value)}
														placeholder={
															field.secret
																? field.set
																	? "unchanged"
																	: field.required
																		? "required"
																		: "optional"
																: field.key === "baseUrl"
																	? "https://example.com"
																	: undefined
														}
														autoComplete="off"
														className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
													/>
													{field.key === "baseUrl" && (
														<p className="mt-1 break-all text-[11px] text-slate-500">
															Webhook URL:{" "}
															<span className="font-mono">
																{webhookUrl(
																	channel.channel,
																	values[field.key] ?? field.value ?? "",
																)}
															</span>
														</p>
													)}
												</div>
											))}
											<p className="text-[11px] text-slate-500">
												Secret fields are write-only; leave a secret blank to keep the stored value.
											</p>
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
														setEditing(undefined);
														setFormError(undefined);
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
													{saving ? "Saving…" : "Save"}
												</button>
											</div>
										</form>
									)}
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</DialogFrame>
	);
}
