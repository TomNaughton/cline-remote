import type {
	CoreSettingsItem,
	CoreSettingsType,
	MachineView,
	SessionSummary,
} from "@cline-remote/protocol";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { workspaceLabels, workspacePickerOptions } from "../lib/session-groups";
import { settingsKey, useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";
import { McpDialog } from "./McpDialog";
import { ProvidersDialog } from "./ProvidersDialog";
import { WorkspaceBrowserDialog } from "./WorkspaceBrowserDialog";

const CUSTOM_WORKSPACE = "__custom__";
const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_ITEMS: CoreSettingsItem[] = [];

interface SettingsTab {
	type: CoreSettingsType;
	label: string;
	/** Tabs that support creating a new entry from the panel. */
	createKind?: "rule" | "skill";
}

const FALLBACK_TAB: SettingsTab = { type: "rules", label: "Rules", createKind: "rule" };
const TABS: readonly SettingsTab[] = [
	{ type: "rules", label: "Rules", createKind: "rule" },
	{ type: "skills", label: "Skills", createKind: "skill" },
	{ type: "workflows", label: "Workflows" },
	{ type: "plugins", label: "Plugins" },
	{ type: "tools", label: "Tools" },
	{ type: "mcp", label: "MCP" },
];

const SOURCE_BADGE: Record<CoreSettingsItem["source"], string> = {
	global: "border-slate-600 text-slate-300",
	workspace: "border-mint-700 text-mint-300",
	builtin: "border-slate-700 text-slate-400",
	"global-plugin": "border-violet-700 text-violet-300",
	"workspace-plugin": "border-violet-600 text-violet-200",
};

const PLUGIN_STATUS_BADGE: Record<string, string> = {
	ready: "border-emerald-700 text-emerald-300",
	loading: "border-mint-700 text-mint-300",
	error: "border-red-800 text-red-300",
	disabled: "border-slate-700 text-slate-400",
};

function sourceLabel(source: CoreSettingsItem["source"]): string {
	switch (source) {
		case "global-plugin":
			return "global plugin";
		case "workspace-plugin":
			return "workspace plugin";
		default:
			return source;
	}
}

function contributionsSummary(item: CoreSettingsItem): string | undefined {
	const contributions = item.contributions;
	if (contributions === undefined) return undefined;
	return [
		`${contributions.tools.length} tools`,
		`${contributions.skills.length} skills`,
		`${contributions.hooks.length} hooks`,
		`${contributions.commands.length} commands`,
	].join(" · ");
}

export interface CustomisationDialogProps {
	machine: MachineView;
	onClose: () => void;
}

/**
 * Customisation panel for one machine: browse and toggle rules, skills, workflows, plugins,
 * built-in tools and MCP servers for a workspace scope, and create new rules/skills.
 */
export function CustomisationDialog({ machine, onClose }: CustomisationDialogProps) {
	const sessions = useAppStore((state) => state.sessionsByMachine[machine.id] ?? EMPTY_SESSIONS);
	const loadSettings = useAppStore((state) => state.actions.loadSettings);
	const toggleSetting = useAppStore((state) => state.actions.toggleSetting);
	const createSetting = useAppStore((state) => state.actions.createSetting);
	const loadPlugins = useAppStore((state) => state.actions.loadPlugins);
	const reloadPlugins = useAppStore((state) => state.actions.reloadPlugins);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const pluginsState = useAppStore((state) => state.pluginsByMachine[machine.id]);

	const [workspaceChoice, setWorkspaceChoice] = useState("");
	const [customWorkspace, setCustomWorkspace] = useState("");
	const [browseOpen, setBrowseOpen] = useState(false);
	const [activeTab, setActiveTab] = useState<CoreSettingsType>("rules");
	const [busyItem, setBusyItem] = useState<string | undefined>(undefined);
	const [createType, setCreateType] = useState<"rule" | "skill" | undefined>(undefined);
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [content, setContent] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [formError, setFormError] = useState<string | undefined>(undefined);
	const [mcpOpen, setMcpOpen] = useState(false);
	const [providersOpen, setProvidersOpen] = useState(false);
	/** Plugin name being reloaded, or `"*"` while reloading all plugins. */
	const [reloadingPlugin, setReloadingPlugin] = useState<string | undefined>(undefined);

	const machineWorkspaces = machine.workspaces;
	const workspaceOptions = useMemo(() => {
		const options = workspacePickerOptions(machineWorkspaces, sessions);
		if (workspaceChoice.length === 0 || workspaceChoice === CUSTOM_WORKSPACE) return options;
		return options.includes(workspaceChoice) ? options : [...options, workspaceChoice];
	}, [machineWorkspaces, sessions, workspaceChoice]);
	const workspaceOptionLabels = useMemo(
		() => workspaceLabels(workspaceOptions),
		[workspaceOptions],
	);
	const workspaceSelectValue =
		workspaceChoice.length > 0 ? workspaceChoice : (workspaceOptions[0] ?? CUSTOM_WORKSPACE);
	const isCustomWorkspace = workspaceSelectValue === CUSTOM_WORKSPACE;
	const workspaceRoot = isCustomWorkspace
		? customWorkspace.trim().length > 0
			? customWorkspace.trim()
			: undefined
		: workspaceSelectValue;
	const workspaceReady = !isCustomWorkspace || customWorkspace.trim().length > 0;

	const settingsState = useAppStore(
		(state) => state.settingsByMachineWorkspace[settingsKey(machine.id, workspaceRoot)],
	);
	const snapshot = settingsState?.snapshot;

	// Refresh the snapshot whenever the panel opens or the workspace scope changes.
	useEffect(() => {
		if (!workspaceReady) return;
		void loadSettings(machine.id, workspaceRoot, true);
	}, [machine.id, workspaceRoot, workspaceReady, loadSettings]);

	// Reset the create form when switching category or workspace.
	// biome-ignore lint/correctness/useExhaustiveDependencies: activeTab/workspaceRoot are the reset triggers.
	useEffect(() => {
		setCreateType(undefined);
		setFormError(undefined);
	}, [activeTab, workspaceRoot]);

	// Load the machine's plugin lifecycle list when the Plugins tab is opened.
	useEffect(() => {
		if (activeTab !== "plugins") return;
		void loadPlugins(machine.id);
	}, [activeTab, machine.id, loadPlugins]);

	if (browseOpen) {
		return (
			<WorkspaceBrowserDialog
				open
				machineId={machine.id}
				initialPath={customWorkspace.trim().length > 0 ? customWorkspace.trim() : undefined}
				onClose={() => setBrowseOpen(false)}
				onSelect={(path) => {
					setCustomWorkspace(path);
					setWorkspaceChoice(CUSTOM_WORKSPACE);
					setBrowseOpen(false);
				}}
			/>
		);
	}

	const activeTabSpec = TABS.find((tab) => tab.type === activeTab) ?? FALLBACK_TAB;
	const items = snapshot !== undefined ? (snapshot[activeTab] ?? EMPTY_ITEMS) : EMPTY_ITEMS;

	const handleToggle = async (item: CoreSettingsItem) => {
		if (workspaceRoot === undefined) return;
		const enabled = item.enabled ?? true;
		setBusyItem(item.id);
		try {
			await toggleSetting(machine.id, workspaceRoot, {
				type: activeTab,
				id: item.id,
				path: item.path,
				name: item.name,
				enabled: !enabled,
			});
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to update the setting.");
		} finally {
			setBusyItem((current) => (current === item.id ? undefined : current));
		}
	};

	const handleReloadPlugins = async (name?: string) => {
		setReloadingPlugin(name ?? "*");
		try {
			const plugins = await reloadPlugins(machine.id, name);
			pushToast(
				"info",
				name !== undefined ? `Reloaded ${name}.` : `Reloaded ${plugins.length} plugin(s).`,
			);
		} catch {
			// The store toasts the reload failure; the list keeps the previous state.
		} finally {
			setReloadingPlugin(undefined);
		}
	};

	const openCreateForm = (type: "rule" | "skill") => {
		setCreateType(type);
		setName("");
		setDescription("");
		setContent("");
		setFormError(undefined);
	};

	const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (createType === undefined || submitting || workspaceRoot === undefined) return;
		const trimmedName = name.trim();
		if (trimmedName.length === 0) {
			setFormError("A name is required.");
			return;
		}
		if (createType === "skill" && description.trim().length === 0) {
			setFormError("A description is required for skills.");
			return;
		}
		setSubmitting(true);
		setFormError(undefined);
		try {
			const result = await createSetting(machine.id, workspaceRoot, {
				type: createType,
				name: trimmedName,
				...(createType === "skill" ? { description: description.trim() } : {}),
				...(content.trim().length > 0 ? { content } : {}),
			});
			await loadSettings(machine.id, workspaceRoot, true);
			pushToast("info", `Created ${createType} at ${result.path}`);
			setCreateType(undefined);
			setName("");
			setDescription("");
			setContent("");
		} catch (error) {
			const message =
				error instanceof Error ? error.message : `Unable to create the ${createType}.`;
			setFormError(message);
			pushToast("error", message);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<DialogFrame title={`Customise — ${machine.name}`} onClose={onClose} maxWidthClass="max-w-2xl">
			<div className="space-y-4">
				<div>
					<label
						htmlFor="customisation-workspace"
						className="block text-xs font-medium text-slate-400"
					>
						Workspace
					</label>
					<div className="mt-1.5 flex flex-wrap items-center gap-2">
						<select
							id="customisation-workspace"
							value={workspaceSelectValue}
							onChange={(event) => setWorkspaceChoice(event.target.value)}
							className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-mint-500 pointer-coarse:min-h-11"
						>
							{workspaceOptions.map((option, index) => (
								<option key={option} value={option}>
									{workspaceOptionLabels[index] ?? option}
								</option>
							))}
							<option value={CUSTOM_WORKSPACE}>Custom path…</option>
						</select>
					</div>
					{isCustomWorkspace && (
						<div className="mt-2 flex items-center gap-2">
							<input
								value={customWorkspace}
								onChange={(event) => setCustomWorkspace(event.target.value)}
								placeholder="/absolute/path/to/workspace"
								aria-label="Custom workspace path"
								className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
							<button
								type="button"
								onClick={() => setBrowseOpen(true)}
								className="shrink-0 rounded-md border border-slate-700 px-2 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								Browse…
							</button>
						</div>
					)}
					{workspaceRoot !== undefined && (
						<p className="mt-1 break-all font-mono text-[11px] text-slate-500">{workspaceRoot}</p>
					)}
				</div>

				<div className="flex flex-wrap items-center justify-between gap-2">
					<div
						role="tablist"
						aria-label="Customisation categories"
						className="flex flex-wrap gap-1 border-b border-slate-800 pb-1"
					>
						{TABS.map((tab) => {
							const selected = tab.type === activeTab;
							return (
								<button
									key={tab.type}
									type="button"
									role="tab"
									aria-selected={selected}
									onClick={() => setActiveTab(tab.type)}
									className={`rounded-md px-2.5 py-1 text-xs font-medium transition pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center ${
										selected
											? "bg-mint-600/20 text-mint-300"
											: "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
									}`}
								>
									{tab.label}
								</button>
							);
						})}
					</div>
					<button
						type="button"
						onClick={() => setProvidersOpen(true)}
						className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
					>
						Providers &amp; account…
					</button>
				</div>

				{!workspaceReady ? (
					<p className="px-1 py-4 text-center text-xs text-slate-500">
						Enter an absolute workspace path to load its customisation.
					</p>
				) : settingsState?.status === "error" && snapshot === undefined ? (
					<p
						role="alert"
						className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
					>
						{settingsState.error ?? "Unable to load customisation settings."}
					</p>
				) : snapshot === undefined ? (
					<p className="px-1 py-6 text-center text-xs text-slate-500">Loading…</p>
				) : (
					<div className="space-y-3">
						{" "}
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs text-slate-500">
								{items.length} {items.length === 1 ? "item" : "items"} in{" "}
								{activeTabSpec.label.toLowerCase()}
							</p>
							{activeTab === "mcp" && (
								<button
									type="button"
									onClick={() => setMcpOpen(true)}
									className="rounded-md bg-mint-400 px-2 py-1 text-xs font-semibold text-on-mint hover:bg-mint-200 pointer-coarse:min-h-11"
								>
									Manage servers
								</button>
							)}
							{activeTabSpec.createKind !== undefined && (
								<button
									type="button"
									disabled={workspaceRoot === undefined}
									onClick={() => {
										if (createType === activeTabSpec.createKind) setCreateType(undefined);
										else openCreateForm(activeTabSpec.createKind ?? "rule");
									}}
									className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
								>
									{createType === activeTabSpec.createKind
										? "Cancel"
										: `New ${activeTabSpec.createKind}`}
								</button>
							)}
						</div>
						{settingsState?.status === "error" && (
							<p className="text-[11px] text-amber-400">
								{settingsState.error ?? "Refresh failed."}
							</p>
						)}
						{activeTab === "plugins" && (
							<section
								aria-label="Plugin status"
								className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
							>
								<div className="flex items-center justify-between gap-2">
									<p className="text-xs font-medium text-slate-300">Plugin status</p>
									<button
										type="button"
										onClick={() => void handleReloadPlugins()}
										disabled={
											reloadingPlugin !== undefined ||
											pluginsState === undefined ||
											pluginsState.status === "loading"
										}
										className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
									>
										{reloadingPlugin === "*" ? "Reloading…" : "Reload all"}
									</button>
								</div>
								{pluginsState?.status === "error" &&
								(pluginsState.plugins.length === 0 || pluginsState.error !== undefined) ? (
									<p role="alert" className="mt-2 break-words text-xs text-red-300">
										{pluginsState.error ?? "Unable to load plugins."}
									</p>
								) : pluginsState === undefined ||
									(pluginsState.status === "loading" && pluginsState.plugins.length === 0) ? (
									<p className="mt-2 text-xs text-slate-500">Loading plugins…</p>
								) : pluginsState.plugins.length === 0 ? (
									<p className="mt-2 text-xs text-slate-500">
										No plugins loaded by the hub. Install plugins from the CLI with{" "}
										<code className="font-mono">cline plugin install</code>.
									</p>
								) : (
									<ul className="mt-2 divide-y divide-slate-800/70">
										{pluginsState.plugins.map((plugin) => (
											<li key={plugin.name} className="flex items-start gap-2 py-2">
												<div className="min-w-0 flex-1">
													<div className="flex flex-wrap items-center gap-2">
														<span className="truncate text-sm font-medium text-slate-100">
															{plugin.name}
														</span>
														<span
															className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${
																PLUGIN_STATUS_BADGE[plugin.status] ?? PLUGIN_STATUS_BADGE.error
															}`}
														>
															{plugin.status}
														</span>
													</div>
													{plugin.error !== undefined && (
														<p className="mt-1 break-words text-xs text-amber-300">
															{plugin.error}
														</p>
													)}
													{plugin.path !== undefined && (
														<p
															title={plugin.path}
															className="mt-1 break-all font-mono text-[10px] text-slate-600"
														>
															{plugin.path}
														</p>
													)}
												</div>
												<button
													type="button"
													onClick={() => void handleReloadPlugins(plugin.name)}
													disabled={reloadingPlugin !== undefined}
													className="shrink-0 rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:min-h-11"
												>
													{reloadingPlugin === plugin.name ? "Reloading…" : "Reload"}
												</button>
											</li>
										))}
									</ul>
								)}
							</section>
						)}
						{createType !== undefined && createType === activeTabSpec.createKind && (
							<form
								onSubmit={handleCreate}
								className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3"
							>
								<div>
									<label
										htmlFor="customisation-entry-name"
										className="block text-xs font-medium text-slate-300"
									>
										Name
									</label>
									<input
										id="customisation-entry-name"
										value={name}
										onChange={(event) => setName(event.target.value)}
										maxLength={64}
										placeholder={createType === "rule" ? "e.g. Style guide" : "e.g. Release notes"}
										disabled={submitting}
										className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
									/>
								</div>
								{createType === "skill" && (
									<div>
										<label
											htmlFor="customisation-entry-description"
											className="block text-xs font-medium text-slate-300"
										>
											Description
										</label>
										<input
											id="customisation-entry-description"
											value={description}
											onChange={(event) => setDescription(event.target.value)}
											maxLength={1024}
											placeholder="What the skill does (shown in the / palette)"
											disabled={submitting}
											className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
										/>
									</div>
								)}
								<div>
									<label
										htmlFor="customisation-entry-content"
										className="block text-xs font-medium text-slate-300"
									>
										Markdown body <span className="font-normal text-slate-500">(optional)</span>
									</label>
									<textarea
										id="customisation-entry-content"
										value={content}
										onChange={(event) => setContent(event.target.value)}
										rows={4}
										placeholder={
											createType === "rule"
												? "Instructions for every session in this workspace"
												: "Steps the skill should follow"
										}
										disabled={submitting}
										className="mt-1 w-full resize-y rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-500 focus:border-mint-500 disabled:opacity-60"
									/>
								</div>
								{formError !== undefined && (
									<p
										role="alert"
										className="rounded-md border border-red-900 bg-red-950/60 px-2.5 py-1.5 text-xs text-red-300"
									>
										{formError}
									</p>
								)}
								<div className="flex justify-end gap-2">
									<button
										type="button"
										disabled={submitting}
										onClick={() => setCreateType(undefined)}
										className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
									>
										Cancel
									</button>
									<button
										type="submit"
										disabled={submitting || name.trim().length === 0}
										className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
									>
										{submitting ? "Creating…" : `Create ${createType}`}
									</button>
								</div>
							</form>
						)}
						{items.length === 0 ? (
							<p className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
								No {activeTabSpec.label.toLowerCase()} found for this workspace.
							</p>
						) : (
							<ul className="divide-y divide-slate-800/70 rounded-lg border border-slate-800 bg-slate-950/60">
								{items.map((item) => {
									const enabled = item.enabled ?? true;
									const toggleable = item.toggleable !== false;
									const busy = busyItem === item.id;
									const summary = contributionsSummary(item);
									return (
										<li key={item.id} className="flex items-start gap-3 px-3 py-2.5">
											<input
												type="checkbox"
												checked={enabled}
												disabled={!toggleable || busy || workspaceRoot === undefined}
												onChange={() => void handleToggle(item)}
												aria-label={`Enable ${item.name}`}
												title={toggleable ? undefined : "This item cannot be toggled from here."}
												className="mt-0.5 h-4 w-4 shrink-0 accent-mint-500 disabled:cursor-not-allowed disabled:opacity-40 pointer-coarse:h-5 pointer-coarse:w-5"
											/>
											<div className="min-w-0 flex-1">
												<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
													<span className="truncate text-sm font-medium text-slate-100">
														{item.name}
													</span>
													<span
														className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${SOURCE_BADGE[item.source]}`}
													>
														{sourceLabel(item.source)}
													</span>
													{item.toggleable === false && (
														<span className="rounded-full border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400">
															locked
														</span>
													)}
													{item.pluginName !== undefined && (
														<span className="text-[11px] text-slate-500">
															from {item.pluginName}
														</span>
													)}
												</div>
												{item.description !== undefined && item.description.trim().length > 0 && (
													<p className="mt-0.5 break-words text-xs text-slate-400">
														{item.description}
													</p>
												)}
												{summary !== undefined && (
													<p className="mt-1 text-[11px] text-slate-400">Contributes {summary}</p>
												)}
												{item.loadError !== undefined && (
													<p className="mt-1 inline-flex items-center gap-1 rounded-md border border-amber-800/70 bg-amber-950/50 px-1.5 py-0.5 text-[11px] text-amber-300">
														<span aria-hidden="true">⚠</span>
														{item.loadError}
													</p>
												)}
												<p
													title={item.path}
													className="mt-1 break-all font-mono text-[10px] text-slate-600"
												>
													{item.path}
												</p>
											</div>
										</li>
									);
								})}
							</ul>
						)}
					</div>
				)}
			</div>
			{mcpOpen && <McpDialog machine={machine} onClose={() => setMcpOpen(false)} />}
			{providersOpen && (
				<ProvidersDialog machine={machine} onClose={() => setProvidersOpen(false)} />
			)}
		</DialogFrame>
	);
}
