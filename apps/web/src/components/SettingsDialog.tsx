import { type ReactNode, useState } from "react";
import { can } from "../lib/roles";
import type { AppSettings } from "../lib/settings";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";
import { NotificationSettings } from "./NotificationSettings";

/** Sections of the settings pane. */
export type SettingsTab = "defaults" | "composer" | "notifications";

const CHECKBOX_CLASS =
	"mt-0.5 h-4 w-4 shrink-0 accent-mint-500 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-5 pointer-coarse:w-5";

const SELECT_CLASS =
	"rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-mint-500 disabled:opacity-50 pointer-coarse:min-h-11";

const MODE_OPTIONS: Array<{ value: AppSettings["defaultMode"]; label: string }> = [
	{ value: "act", label: "Act" },
	{ value: "plan", label: "Plan" },
];

const COMPACTION_OPTIONS: Array<{ value: AppSettings["defaultCompaction"]; label: string }> = [
	{ value: "off", label: "Off" },
	{ value: "basic", label: "Basic" },
	{ value: "agentic", label: "Agentic" },
];

function ToggleRow({
	label,
	hint,
	checked,
	onChange,
	disabled,
}: {
	label: string;
	hint: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
	disabled?: boolean;
}) {
	return (
		<label
			className={`flex items-start gap-3 ${disabled === true ? "cursor-not-allowed opacity-60" : ""}`}
		>
			<input
				type="checkbox"
				checked={checked}
				disabled={disabled}
				onChange={(event) => onChange(event.target.checked)}
				className={CHECKBOX_CLASS}
			/>
			<span className="text-sm text-slate-200">
				{label}
				<span className="mt-0.5 block text-xs font-normal text-slate-400">{hint}</span>
			</span>
		</label>
	);
}

function SelectRow({
	label,
	hint,
	value,
	onChange,
	children,
}: {
	label: string;
	hint: string;
	value: string;
	onChange: (value: string) => void;
	children: ReactNode;
}) {
	return (
		<label className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-200">
			<span className="min-w-0">
				{label}
				<span className="mt-0.5 block text-xs font-normal text-slate-400">{hint}</span>
			</span>
			<select
				aria-label={label}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				className={SELECT_CLASS}
			>
				{children}
			</select>
		</label>
	);
}

/**
 * App-wide settings pane: new-session defaults, composer behaviour and device notifications.
 * Values persist in `localStorage` (per browser/device) via the store's `updateSettings`.
 */
export function SettingsDialog({
	initialTab = "defaults",
	onClose,
}: {
	initialTab?: SettingsTab;
	onClose: () => void;
}) {
	const settings = useAppStore((state) => state.appSettings);
	const updateSettings = useAppStore((state) => state.actions.updateSettings);
	const resetSettings = useAppStore((state) => state.actions.resetSettings);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const role = useAppStore((state) => state.auth.user?.role);
	const canManagePush = can(role, "push.manage");

	const tabs: Array<{ id: SettingsTab; label: string }> = [
		{ id: "defaults", label: "Defaults" },
		{ id: "composer", label: "Composer" },
		...(canManagePush ? [{ id: "notifications" as const, label: "Notifications" }] : []),
	];
	const [tab, setTab] = useState<SettingsTab>(() =>
		initialTab === "notifications" && !canManagePush ? "defaults" : initialTab,
	);

	return (
		<DialogFrame title="Settings" onClose={onClose} maxWidthClass="max-w-xl">
			<div className="space-y-4">
				<div
					role="tablist"
					aria-label="Settings sections"
					className="flex flex-wrap gap-1 rounded-lg border border-slate-800 bg-slate-950/60 p-1"
				>
					{tabs.map((item) => (
						<button
							key={item.id}
							type="button"
							role="tab"
							id={`settings-tab-${item.id}`}
							aria-selected={tab === item.id}
							aria-controls={`settings-panel-${item.id}`}
							onClick={() => setTab(item.id)}
							className={`rounded-md px-3 py-1.5 text-xs font-medium pointer-coarse:min-h-11 ${
								tab === item.id
									? "bg-mint-600/20 text-mint-200"
									: "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
							}`}
						>
							{item.label}
						</button>
					))}
				</div>

				{tab === "defaults" && (
					<div
						id="settings-panel-defaults"
						role="tabpanel"
						aria-labelledby="settings-tab-defaults"
						className="space-y-4"
					>
						<p className="text-xs text-slate-500">
							Defaults for new sessions. Each session can still override them in the composer.
						</p>
						<ToggleRow
							label="Auto-approve tools"
							hint="Run tools without asking for approval in the browser. Enabled by default."
							checked={settings.autoApproveTools}
							onChange={(checked) =>
								updateSettings({
									autoApproveTools: checked,
									...(checked ? { enableTeams: false } : {}),
								})
							}
						/>
						<ToggleRow
							label="Allow subagents"
							hint="Let Cline spawn subagents for parallel or delegated work. Disabled by default."
							checked={settings.enableSubagents}
							onChange={(checked) => updateSettings({ enableSubagents: checked })}
						/>
						<ToggleRow
							label="Enable agent teams (experimental)"
							hint={
								settings.autoApproveTools
									? "Unavailable while auto-approve is enabled."
									: "Cline's /team coordinator and teammates share a task board, mailbox and mission log."
							}
							checked={settings.enableTeams && !settings.autoApproveTools}
							disabled={settings.autoApproveTools}
							onChange={(checked) => updateSettings({ enableTeams: checked })}
						/>
						<SelectRow
							label="Default mode"
							hint="Act or Plan for new sessions."
							value={settings.defaultMode}
							onChange={(value) =>
								updateSettings({ defaultMode: value === "plan" ? "plan" : "act" })
							}
						>
							{MODE_OPTIONS.map((option) => (
								<option key={option.value} value={option.value}>
									{option.label}
								</option>
							))}
						</SelectRow>
						<SelectRow
							label="Compaction"
							hint="Auto-compaction strategy for new sessions."
							value={settings.defaultCompaction}
							onChange={(value) =>
								updateSettings({
									defaultCompaction:
										value === "off" || value === "basic" || value === "agentic" ? value : "agentic",
								})
							}
						>
							{COMPACTION_OPTIONS.map((option) => (
								<option key={option.value} value={option.value}>
									{option.label}
								</option>
							))}
						</SelectRow>
					</div>
				)}

				{tab === "composer" && (
					<div
						id="settings-panel-composer"
						role="tabpanel"
						aria-labelledby="settings-tab-composer"
						className="space-y-4"
					>
						<p className="text-xs text-slate-500">
							How the prompt composer behaves. Session-level defaults live in the Defaults tab.
						</p>
						<ToggleRow
							label="Send with Enter"
							hint="On desktop, Enter sends the message and Shift+Enter adds a newline. When off, use Ctrl/⌘+Enter to send."
							checked={settings.sendOnEnter}
							onChange={(checked) => updateSettings({ sendOnEnter: checked })}
						/>
					</div>
				)}

				{tab === "notifications" && canManagePush && (
					<div
						id="settings-panel-notifications"
						role="tabpanel"
						aria-labelledby="settings-tab-notifications"
						className="space-y-4"
					>
						<p className="text-xs text-slate-500">
							Notifications are device-specific: enable them on each browser you use.
						</p>
						<NotificationSettings />
					</div>
				)}

				<div className="flex items-center justify-between gap-3 border-t border-slate-800 pt-3">
					<p className="text-[11px] text-slate-500">Settings are saved on this device.</p>
					<button
						type="button"
						onClick={() => {
							resetSettings();
							pushToast("info", "Settings reset to defaults.");
						}}
						className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
					>
						Reset to defaults
					</button>
				</div>
			</div>
		</DialogFrame>
	);
}
