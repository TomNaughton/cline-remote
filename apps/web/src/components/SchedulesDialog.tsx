import type {
	MachineView,
	ProviderModelView,
	ScheduleExecutionView,
	ScheduleInput,
	ScheduleMode,
	ScheduleStats,
	ScheduleUpcomingRun,
	ScheduleUpdateInput,
	ScheduleView,
} from "@cline-remote/protocol";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { cronPresets, describeCron, validateCron5 } from "../lib/cron";
import { formatRelativeTime } from "../lib/format";
import { workspacePickerOptions } from "../lib/session-groups";
import { useAppStore } from "../lib/store";
import { DialogFrame } from "./AddMachineDialog";

interface ScheduleFormState {
	name: string;
	cronPattern: string;
	prompt: string;
	workspaceRoot: string;
	providerId: string;
	modelId: string;
	mode: ScheduleMode;
	timeoutSeconds: string;
	maxParallel: string;
	tags: string;
	enabled: boolean;
	editingScheduleId?: string;
}

const EMPTY_SCHEDULES: ScheduleView[] = [];
const EMPTY_ACTIVE: ScheduleExecutionView[] = [];
const EMPTY_UPCOMING: ScheduleUpcomingRun[] = [];

const EMPTY_FORM: ScheduleFormState = {
	name: "",
	cronPattern: "*/5 * * * *",
	prompt: "",
	workspaceRoot: "",
	providerId: "",
	modelId: "",
	mode: "act",
	timeoutSeconds: "",
	maxParallel: "",
	tags: "",
	enabled: true,
};

interface ScheduleFormErrors {
	name?: string;
	cronPattern?: string;
	prompt?: string;
	workspaceRoot?: string;
	timeoutSeconds?: string;
	maxParallel?: string;
}

function toForm(schedule: ScheduleView, defaultWorkspace: string): ScheduleFormState {
	return {
		name: schedule.name,
		cronPattern: schedule.cronPattern,
		prompt: schedule.prompt,
		workspaceRoot: schedule.workspaceRoot || defaultWorkspace,
		providerId: schedule.modelSelection?.providerId ?? "",
		modelId: schedule.modelSelection?.modelId ?? "",
		mode: schedule.mode ?? "act",
		timeoutSeconds: schedule.timeoutSeconds !== undefined ? String(schedule.timeoutSeconds) : "",
		maxParallel: schedule.maxParallel !== undefined ? String(schedule.maxParallel) : "",
		tags: (schedule.tags ?? []).join(", "),
		enabled: schedule.enabled,
		editingScheduleId: schedule.scheduleId,
	};
}

function isAbsolutePath(value: string): boolean {
	return /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value.trim());
}

function validateForm(form: ScheduleFormState): ScheduleFormErrors {
	const errors: ScheduleFormErrors = {};
	if (form.name.trim().length === 0) errors.name = "Name is required.";
	else if (form.name.trim().length > 100) errors.name = "Name must be at most 100 characters.";
	const cron = validateCron5(form.cronPattern);
	if (!cron.valid) errors.cronPattern = cron.error ?? "Invalid cron expression.";
	if (form.prompt.trim().length === 0) errors.prompt = "Prompt is required.";
	if (form.workspaceRoot.trim().length === 0) {
		errors.workspaceRoot = "Workspace is required.";
	} else if (!isAbsolutePath(form.workspaceRoot)) {
		errors.workspaceRoot = "Workspace must be an absolute path.";
	}
	if (form.timeoutSeconds.trim().length > 0) {
		const value = Number(form.timeoutSeconds);
		if (!Number.isInteger(value) || value <= 0) {
			errors.timeoutSeconds = "Timeout must be a positive whole number of seconds.";
		}
	}
	if (form.maxParallel.trim().length > 0) {
		const value = Number(form.maxParallel);
		if (!Number.isInteger(value) || value <= 0) {
			errors.maxParallel = "Max parallel must be a positive whole number.";
		}
	}
	return errors;
}

function parseTags(value: string): string[] {
	return value
		.split(/[,\n]/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function buildInput(form: ScheduleFormState): ScheduleInput {
	const input: ScheduleInput = {
		name: form.name.trim(),
		cronPattern: form.cronPattern.trim().replace(/\s+/g, " "),
		prompt: form.prompt.trim(),
		workspaceRoot: form.workspaceRoot.trim(),
		mode: form.mode,
		enabled: form.enabled,
	};
	if (form.providerId.length > 0) {
		input.modelSelection = {
			providerId: form.providerId,
			...(form.modelId.length > 0 ? { modelId: form.modelId } : {}),
		};
	}
	if (form.timeoutSeconds.trim().length > 0) input.timeoutSeconds = Number(form.timeoutSeconds);
	if (form.maxParallel.trim().length > 0) input.maxParallel = Number(form.maxParallel);
	const tags = parseTags(form.tags);
	if (tags.length > 0) input.tags = tags;
	return input;
}

function formatDuration(ms: number | undefined): string {
	if (ms === undefined) return "—";
	if (ms < 1000) return `${ms} ms`;
	return `${(ms / 1000).toFixed(1)} s`;
}

function formatCost(cost: number | undefined): string {
	if (cost === undefined) return "—";
	return `$${cost.toFixed(4)}`;
}

function formatTokens(execution: ScheduleExecutionView): string {
	if (execution.inputTokens === undefined && execution.outputTokens === undefined) return "—";
	return `${execution.inputTokens ?? 0} / ${execution.outputTokens ?? 0}`;
}

function lastRunKind(execution: ScheduleExecutionView | undefined): "ok" | "failed" | undefined {
	if (execution === undefined) return undefined;
	const status = execution.status.toLowerCase();
	if (status === "success" || status === "completed") return "ok";
	if (status === "failed" || status === "timeout" || status === "aborted") return "failed";
	return undefined;
}

function statusClass(status: string): string {
	const normalized = status.toLowerCase();
	if (normalized === "success" || normalized === "completed") {
		return "border-emerald-800 bg-emerald-950/50 text-emerald-300";
	}
	if (normalized === "failed" || normalized === "timeout") {
		return "border-red-900 bg-red-950/60 text-red-300";
	}
	if (normalized === "aborted") return "border-amber-800 bg-amber-950/50 text-amber-300";
	return "border-mint-800 bg-mint-950/40 text-mint-200";
}

export interface SchedulesDialogProps {
	machine: MachineView;
	onClose: () => void;
}

interface HistoryView {
	scheduleId: string;
	name: string;
	executions: ScheduleExecutionView[];
}

interface StatsView {
	scheduleId: string;
	name: string;
	stats: ScheduleStats;
}

/**
 * Schedules dialog: manage the cron-scheduled agents stored and executed by the machine's Hub
 * daemon (list/create/edit/pause/resume/run-now, execution history, stats, upcoming runs).
 */
export function SchedulesDialog({ machine, onClose }: SchedulesDialogProps) {
	const schedulesState = useAppStore((state) => state.schedulesByMachine[machine.id]);
	const sessions = useAppStore((state) => state.sessionsByMachine[machine.id]);
	const catalog = useAppStore((state) => state.catalogByMachine[machine.id]);
	const loadSchedules = useAppStore((state) => state.actions.loadSchedules);
	const createSchedule = useAppStore((state) => state.actions.createSchedule);
	const updateSchedule = useAppStore((state) => state.actions.updateSchedule);
	const deleteSchedule = useAppStore((state) => state.actions.deleteSchedule);
	const setScheduleEnabled = useAppStore((state) => state.actions.setScheduleEnabled);
	const triggerSchedule = useAppStore((state) => state.actions.triggerSchedule);
	const loadScheduleExecutions = useAppStore((state) => state.actions.loadScheduleExecutions);
	const loadScheduleStats = useAppStore((state) => state.actions.loadScheduleStats);
	const loadCatalog = useAppStore((state) => state.actions.loadCatalog);
	const loadModels = useAppStore((state) => state.actions.loadModels);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	const [formOpen, setFormOpen] = useState(false);
	const [form, setForm] = useState<ScheduleFormState>(EMPTY_FORM);
	const [formErrors, setFormErrors] = useState<ScheduleFormErrors>({});
	const [formError, setFormError] = useState<string | undefined>(undefined);
	const [saving, setSaving] = useState(false);
	const [busyId, setBusyId] = useState<string | undefined>(undefined);
	const [deleteTarget, setDeleteTarget] = useState<string | undefined>(undefined);
	const [history, setHistory] = useState<HistoryView | undefined>(undefined);
	const [stats, setStats] = useState<StatsView | undefined>(undefined);
	const [lastRuns, setLastRuns] = useState<Record<string, ScheduleExecutionView | undefined>>({});
	const [models, setModels] = useState<ProviderModelView[]>([]);

	const schedules = schedulesState?.schedules ?? EMPTY_SCHEDULES;
	const active = schedulesState?.active ?? EMPTY_ACTIVE;
	const upcoming = schedulesState?.upcoming ?? EMPTY_UPCOMING;
	const workspaceOptions = useMemo(() => {
		const options = workspacePickerOptions(machine.workspaces, sessions ?? []);
		for (const schedule of schedules) {
			if (schedule.workspaceRoot.length > 0 && !options.includes(schedule.workspaceRoot)) {
				options.push(schedule.workspaceRoot);
			}
		}
		return options;
	}, [machine.workspaces, sessions, schedules]);
	const usableProviders = useMemo(
		() => (catalog?.providers ?? []).filter((provider) => provider.configured !== false),
		[catalog],
	);

	// Refresh the schedules whenever the dialog opens and every 15 s while it stays open.
	useEffect(() => {
		void loadSchedules(machine.id, true);
	}, [machine.id, loadSchedules]);

	useEffect(() => {
		const timer = setInterval(() => {
			void loadSchedules(machine.id, true);
		}, 15_000);
		return () => clearInterval(timer);
	}, [machine.id, loadSchedules]);

	// Load the provider catalog once the machine is online.
	useEffect(() => {
		if (catalog?.status === "idle") void loadCatalog(machine.id);
	}, [machine.id, catalog?.status, loadCatalog]);

	// Fetch the most recent execution for each schedule (drives the last-run badge).
	useEffect(() => {
		if (schedules.length === 0) {
			setLastRuns({});
			return;
		}
		let cancelled = false;
		void Promise.all(
			schedules.map(async (schedule) => {
				try {
					const executions = await loadScheduleExecutions(machine.id, schedule.scheduleId, 1);
					return [schedule.scheduleId, executions[0]] as const;
				} catch {
					return [schedule.scheduleId, undefined] as const;
				}
			}),
		).then((entries) => {
			if (!cancelled) setLastRuns(Object.fromEntries(entries));
		});
		return () => {
			cancelled = true;
		};
	}, [machine.id, schedules, loadScheduleExecutions]);

	// Resolve the model list for the form's selected provider (embedded catalog first).
	useEffect(() => {
		if (!formOpen || form.providerId.length === 0) {
			setModels([]);
			return;
		}
		const provider = catalog?.providers.find((item) => item.id === form.providerId);
		const embedded = provider?.models ?? [];
		if (embedded.length > 0) {
			setModels(embedded);
			return;
		}
		let cancelled = false;
		void loadModels(machine.id, form.providerId).then(
			(list) => {
				if (!cancelled) setModels(list);
			},
			() => {
				if (!cancelled) setModels([]);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [formOpen, form.providerId, catalog, machine.id, loadModels]);

	const updateForm = <K extends keyof ScheduleFormState>(
		key: K,
		value: ScheduleFormState[K],
	): void => {
		setForm((current) => ({ ...current, [key]: value }));
		setFormErrors((current) => ({ ...current, [key]: undefined }));
		setFormError(undefined);
	};

	const defaultWorkspace = workspaceOptions[0] ?? "";
	const defaultProvider = (() => {
		const preferred = catalog?.defaults?.providerId ?? catalog?.lastUsed?.providerId;
		if (preferred !== undefined && usableProviders.some((p) => p.id === preferred))
			return preferred;
		return usableProviders[0]?.id ?? "";
	})();
	const defaultModel = (() => {
		const provider = usableProviders.find((p) => p.id === defaultProvider);
		const preferred = catalog?.defaults?.modelId ?? catalog?.lastUsed?.modelId;
		if (provider?.models?.some((model) => model.id === preferred)) return preferred ?? "";
		return provider?.currentModelId ?? provider?.models?.[0]?.id ?? "";
	})();

	const openAddForm = (): void => {
		setForm({
			...EMPTY_FORM,
			workspaceRoot: defaultWorkspace,
			providerId: defaultProvider,
			modelId: defaultModel,
		});
		setFormErrors({});
		setFormError(undefined);
		setFormOpen(true);
		setHistory(undefined);
		setStats(undefined);
	};

	const openEditForm = (schedule: ScheduleView): void => {
		setForm(toForm(schedule, defaultWorkspace));
		setFormErrors({});
		setFormError(undefined);
		setFormOpen(true);
		setHistory(undefined);
		setStats(undefined);
	};

	const closeForm = (): void => {
		setFormOpen(false);
		setForm(EMPTY_FORM);
		setFormErrors({});
		setFormError(undefined);
	};

	const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (saving) return;
		const errors = validateForm(form);
		setFormErrors(errors);
		if (Object.values(errors).some((value) => value !== undefined)) return;
		setSaving(true);
		setFormError(undefined);
		try {
			const input = buildInput(form);
			if (form.editingScheduleId !== undefined) {
				const update: ScheduleUpdateInput = { ...input };
				await updateSchedule(machine.id, form.editingScheduleId, update);
				pushToast("info", `Updated ${input.name}.`);
			} else {
				await createSchedule(machine.id, input);
				pushToast("info", `Created ${input.name}.`);
			}
			closeForm();
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unable to save the schedule.";
			setFormError(message);
			pushToast("error", message);
		} finally {
			setSaving(false);
		}
	};

	const handleToggle = async (schedule: ScheduleView): Promise<void> => {
		setBusyId(schedule.scheduleId);
		try {
			await setScheduleEnabled(machine.id, schedule.scheduleId, !schedule.enabled);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to update the schedule.");
		} finally {
			setBusyId((current) => (current === schedule.scheduleId ? undefined : current));
		}
	};

	const handleTrigger = async (schedule: ScheduleView): Promise<void> => {
		setBusyId(schedule.scheduleId);
		try {
			const execution = await triggerSchedule(machine.id, schedule.scheduleId);
			pushToast(
				"info",
				execution === undefined
					? `Triggered ${schedule.name}.`
					: `Triggered ${schedule.name} (${execution.status}).`,
			);
		} catch (error) {
			pushToast(
				"error",
				error instanceof Error ? error.message : "Unable to trigger the schedule.",
			);
		} finally {
			setBusyId((current) => (current === schedule.scheduleId ? undefined : current));
		}
	};

	const handleDelete = async (schedule: ScheduleView): Promise<void> => {
		setBusyId(schedule.scheduleId);
		try {
			await deleteSchedule(machine.id, schedule.scheduleId);
			pushToast("info", `Deleted ${schedule.name}.`);
			setDeleteTarget(undefined);
			if (history?.scheduleId === schedule.scheduleId) setHistory(undefined);
			if (stats?.scheduleId === schedule.scheduleId) setStats(undefined);
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to delete the schedule.");
		} finally {
			setBusyId((current) => (current === schedule.scheduleId ? undefined : current));
		}
	};

	const handleHistory = async (schedule: ScheduleView): Promise<void> => {
		setBusyId(schedule.scheduleId);
		setStats(undefined);
		try {
			const executions = await loadScheduleExecutions(machine.id, schedule.scheduleId, 20);
			setHistory({ scheduleId: schedule.scheduleId, name: schedule.name, executions });
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to load history.");
		} finally {
			setBusyId((current) => (current === schedule.scheduleId ? undefined : current));
		}
	};

	const handleStats = async (schedule: ScheduleView): Promise<void> => {
		setBusyId(schedule.scheduleId);
		setHistory(undefined);
		try {
			const result = await loadScheduleStats(machine.id, schedule.scheduleId);
			setStats({ scheduleId: schedule.scheduleId, name: schedule.name, stats: result });
		} catch (error) {
			pushToast("error", error instanceof Error ? error.message : "Unable to load stats.");
		} finally {
			setBusyId((current) => (current === schedule.scheduleId ? undefined : current));
		}
	};

	return (
		<DialogFrame title={`Schedules — ${machine.name}`} onClose={onClose} maxWidthClass="max-w-3xl">
			<div className="space-y-4">
				<div className="flex flex-wrap items-start justify-between gap-2">
					<div className="min-w-0">
						<p className="text-xs text-slate-400">
							Cron-scheduled agents stored and executed by the Hub daemon on this machine. Schedules
							keep running while the browser is closed.
						</p>
						{active.length > 0 && (
							<p className="mt-1 text-xs text-emerald-300">
								{active.length} active {active.length === 1 ? "execution" : "executions"} now.
							</p>
						)}
					</div>
					<button
						type="button"
						onClick={openAddForm}
						className="rounded-md bg-mint-400 px-2.5 py-1 text-xs font-semibold text-on-mint hover:bg-mint-200 pointer-coarse:min-h-11"
					>
						New schedule
					</button>
				</div>

				{upcoming.length > 0 && (
					<section className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
						<h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
							Upcoming
						</h4>
						<ul className="mt-1.5 space-y-1">
							{upcoming.slice(0, 10).map((run) => (
								<li
									key={`${run.scheduleId}:${run.runAt}:${run.name}`}
									className="flex items-center justify-between gap-2 text-xs"
								>
									<span className="truncate text-slate-300">{run.name || run.scheduleId}</span>
									<span
										title={new Date(run.runAt).toLocaleString()}
										className="shrink-0 text-slate-500"
									>
										{formatRelativeTime(run.runAt)}
									</span>
								</li>
							))}
						</ul>
					</section>
				)}

				{formOpen && (
					<form
						onSubmit={handleSubmit}
						className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3"
					>
						<h4 className="text-sm font-semibold text-slate-100">
							{form.editingScheduleId !== undefined ? "Edit schedule" : "New schedule"}
						</h4>
						<div>
							<label htmlFor="schedule-name" className="block text-xs font-medium text-slate-400">
								Name
							</label>
							<input
								id="schedule-name"
								value={form.name}
								onChange={(event) => updateForm("name", event.target.value)}
								placeholder="Nightly triage"
								className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
							{formErrors.name !== undefined && (
								<p role="alert" className="mt-1 text-xs text-red-300">
									{formErrors.name}
								</p>
							)}
						</div>
						<div>
							<label htmlFor="schedule-cron" className="block text-xs font-medium text-slate-400">
								Cron pattern (minute hour day month weekday)
							</label>
							<input
								id="schedule-cron"
								value={form.cronPattern}
								onChange={(event) => updateForm("cronPattern", event.target.value)}
								placeholder="*/5 * * * *"
								className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
							<div className="mt-1.5 flex flex-wrap gap-1">
								{cronPresets.map((preset) => (
									<button
										key={preset.expression}
										type="button"
										onClick={() => updateForm("cronPattern", preset.expression)}
										title={preset.expression}
										className="rounded border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
									>
										{preset.label}
									</button>
								))}
							</div>
							<p className="mt-1 text-[11px] text-slate-500">{describeCron(form.cronPattern)}</p>
							{formErrors.cronPattern !== undefined && (
								<p role="alert" className="mt-1 text-xs text-red-300">
									{formErrors.cronPattern}
								</p>
							)}
						</div>
						<div>
							<label htmlFor="schedule-prompt" className="block text-xs font-medium text-slate-400">
								Prompt
							</label>
							<textarea
								id="schedule-prompt"
								value={form.prompt}
								onChange={(event) => updateForm("prompt", event.target.value)}
								rows={3}
								placeholder="Review open pull requests and summarise blockers."
								className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500"
							/>
							{formErrors.prompt !== undefined && (
								<p role="alert" className="mt-1 text-xs text-red-300">
									{formErrors.prompt}
								</p>
							)}
						</div>
						<div className="grid gap-2 sm:grid-cols-2">
							<div>
								<label
									htmlFor="schedule-workspace"
									className="block text-xs font-medium text-slate-400"
								>
									Workspace
								</label>
								<input
									id="schedule-workspace"
									list="schedule-workspace-options"
									value={form.workspaceRoot}
									onChange={(event) => updateForm("workspaceRoot", event.target.value)}
									placeholder="/absolute/path/to/repo"
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
								/>
								<datalist id="schedule-workspace-options">
									{workspaceOptions.map((workspaceRoot) => (
										<option key={workspaceRoot} value={workspaceRoot} />
									))}
								</datalist>
								{formErrors.workspaceRoot !== undefined && (
									<p role="alert" className="mt-1 text-xs text-red-300">
										{formErrors.workspaceRoot}
									</p>
								)}
							</div>
							<div>
								<label htmlFor="schedule-mode" className="block text-xs font-medium text-slate-400">
									Mode
								</label>
								<select
									id="schedule-mode"
									value={form.mode}
									onChange={(event) => updateForm("mode", event.target.value as ScheduleMode)}
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-mint-500 pointer-coarse:min-h-11"
								>
									<option value="act">act — makes changes</option>
									<option value="plan">plan — plans only</option>
									<option value="yolo">yolo — auto-approves tools</option>
								</select>
							</div>
							<div>
								<label
									htmlFor="schedule-provider"
									className="block text-xs font-medium text-slate-400"
								>
									Provider
								</label>
								<select
									id="schedule-provider"
									value={form.providerId}
									onChange={(event) => {
										const providerId = event.target.value;
										const provider = usableProviders.find((p) => p.id === providerId);
										updateForm("providerId", providerId);
										updateForm(
											"modelId",
											provider?.models?.[0]?.id ?? provider?.currentModelId ?? "",
										);
									}}
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-mint-500 pointer-coarse:min-h-11"
								>
									<option value="">Default model</option>
									{usableProviders.map((provider) => (
										<option key={provider.id} value={provider.id}>
											{provider.name}
										</option>
									))}
								</select>
							</div>
							<div>
								<label
									htmlFor="schedule-model"
									className="block text-xs font-medium text-slate-400"
								>
									Model
								</label>
								<select
									id="schedule-model"
									value={form.modelId}
									disabled={form.providerId.length === 0}
									onChange={(event) => updateForm("modelId", event.target.value)}
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-mint-500 disabled:opacity-60 pointer-coarse:min-h-11"
								>
									<option value="">Default model</option>
									{models.map((model) => (
										<option key={model.id} value={model.id}>
											{model.name}
										</option>
									))}
								</select>
							</div>
						</div>

						{form.mode === "yolo" && (
							<p className="rounded-lg border border-amber-800/60 bg-amber-950/50 px-2 py-1.5 text-[11px] text-amber-200">
								Yolo mode: scheduled runs approve their own tool calls, including file edits and
								commands, without asking in the browser.
							</p>
						)}

						<div className="grid gap-2 sm:grid-cols-2">
							<div>
								<label
									htmlFor="schedule-timeout"
									className="block text-xs font-medium text-slate-400"
								>
									Timeout (seconds)
								</label>
								<input
									id="schedule-timeout"
									type="number"
									min={1}
									value={form.timeoutSeconds}
									onChange={(event) => updateForm("timeoutSeconds", event.target.value)}
									placeholder="600"
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
								/>
								{formErrors.timeoutSeconds !== undefined && (
									<p role="alert" className="mt-1 text-xs text-red-300">
										{formErrors.timeoutSeconds}
									</p>
								)}
							</div>
							<div>
								<label
									htmlFor="schedule-max-parallel"
									className="block text-xs font-medium text-slate-400"
								>
									Max parallel
								</label>
								<input
									id="schedule-max-parallel"
									type="number"
									min={1}
									value={form.maxParallel}
									onChange={(event) => updateForm("maxParallel", event.target.value)}
									placeholder="1"
									className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
								/>
								{formErrors.maxParallel !== undefined && (
									<p role="alert" className="mt-1 text-xs text-red-300">
										{formErrors.maxParallel}
									</p>
								)}
							</div>
						</div>

						<div>
							<label htmlFor="schedule-tags" className="block text-xs font-medium text-slate-400">
								Tags (comma separated)
							</label>
							<input
								id="schedule-tags"
								value={form.tags}
								onChange={(event) => updateForm("tags", event.target.value)}
								placeholder="triage, nightly"
								className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-slate-200 outline-none placeholder:text-slate-500 focus:border-mint-500 pointer-coarse:min-h-11"
							/>
						</div>

						<label className="flex items-center gap-2 text-xs text-slate-300">
							<input
								type="checkbox"
								checked={form.enabled}
								onChange={(event) => updateForm("enabled", event.target.checked)}
								className="h-4 w-4 accent-mint-500 pointer-coarse:h-5 pointer-coarse:w-5"
							/>
							Enabled
						</label>

						{formError !== undefined && (
							<p role="alert" className="text-xs text-red-300">
								{formError}
							</p>
						)}
						<div className="flex justify-end gap-2">
							<button
								type="button"
								disabled={saving}
								onClick={closeForm}
								className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								Cancel
							</button>
							<button
								type="submit"
								disabled={saving}
								className="rounded-md bg-mint-400 px-2.5 py-1.5 text-xs font-semibold text-on-mint hover:bg-mint-200 disabled:opacity-50 pointer-coarse:min-h-11"
							>
								{saving
									? "Saving…"
									: form.editingScheduleId !== undefined
										? "Save changes"
										: "Create schedule"}
							</button>
						</div>
					</form>
				)}

				{history !== undefined ? (
					<section className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
						<div className="flex items-center justify-between gap-2">
							<h4 className="text-sm font-semibold text-slate-100">History — {history.name}</h4>
							<button
								type="button"
								onClick={() => setHistory(undefined)}
								className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								Back
							</button>
						</div>
						{history.executions.length === 0 ? (
							<p className="text-xs text-slate-500">No executions recorded yet.</p>
						) : (
							<div className="overflow-x-auto">
								<table className="min-w-full text-left text-xs">
									<thead>
										<tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-500">
											<th className="py-1 pr-3">Status</th>
											<th className="py-1 pr-3">Started</th>
											<th className="py-1 pr-3">Duration</th>
											<th className="py-1 pr-3">Tokens (in/out)</th>
											<th className="py-1 pr-3">Cost</th>
											<th className="py-1">Error</th>
										</tr>
									</thead>
									<tbody>
										{history.executions.map((execution, index) => (
											<tr
												key={
													execution.executionId ??
													`${execution.scheduleId}:${execution.startedAt ?? index}`
												}
												className="border-b border-slate-800/60 align-top last:border-0"
											>
												<td className="py-1.5 pr-3">
													<span
														className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusClass(execution.status)}`}
													>
														{execution.status}
													</span>
												</td>
												<td
													className="py-1.5 pr-3 text-slate-400"
													title={
														execution.startedAt !== undefined
															? new Date(execution.startedAt).toLocaleString()
															: undefined
													}
												>
													{execution.startedAt !== undefined
														? formatRelativeTime(execution.startedAt)
														: "—"}
												</td>
												<td className="py-1.5 pr-3 text-slate-400">
													{formatDuration(execution.durationMs)}
												</td>
												<td className="py-1.5 pr-3 font-mono text-slate-400">
													{formatTokens(execution)}
												</td>
												<td className="py-1.5 pr-3 font-mono text-slate-400">
													{formatCost(execution.cost)}
												</td>
												<td className="max-w-[220px] break-words py-1.5 text-red-300">
													{execution.error ?? ""}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						)}
					</section>
				) : stats !== undefined ? (
					<section className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
						<div className="flex items-center justify-between gap-2">
							<h4 className="text-sm font-semibold text-slate-100">Stats — {stats.name}</h4>
							<button
								type="button"
								onClick={() => setStats(undefined)}
								className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 pointer-coarse:min-h-11"
							>
								Back
							</button>
						</div>
						<dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
							<div>
								<dt className="text-slate-500">Total runs</dt>
								<dd className="font-mono text-slate-200">
									{typeof stats.stats.totalRuns === "number" ? stats.stats.totalRuns : "—"}
								</dd>
							</div>
							<div>
								<dt className="text-slate-500">Success rate</dt>
								<dd className="font-mono text-slate-200">
									{typeof stats.stats.successRate === "number"
										? `${Math.round(stats.stats.successRate * 100)}%`
										: "—"}
								</dd>
							</div>
							<div>
								<dt className="text-slate-500">Avg duration</dt>
								<dd className="font-mono text-slate-200">
									{typeof stats.stats.avgDurationSeconds === "number"
										? `${stats.stats.avgDurationSeconds.toFixed(1)} s`
										: "—"}
								</dd>
							</div>
						</dl>
						{stats.stats.lastFailure !== undefined && (
							<div>
								<p className="text-[11px] font-medium text-slate-500">Last failure</p>
								<pre className="mt-1 max-h-40 overflow-auto rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-300">
									{JSON.stringify(stats.stats.lastFailure, null, 2)}
								</pre>
							</div>
						)}
					</section>
				) : (
					<>
						{schedulesState?.status === "error" && schedulesState.error !== undefined && (
							<p
								role="alert"
								className="rounded-lg border border-red-900 bg-red-950/60 px-3 py-2 text-xs text-red-300"
							>
								{schedulesState.error}
							</p>
						)}
						{schedulesState === undefined ||
						(schedulesState.status === "loading" && schedules.length === 0) ? (
							<p className="px-1 py-6 text-center text-xs text-slate-500">Loading…</p>
						) : schedules.length === 0 ? (
							<p className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-xs text-slate-500">
								No schedules on this machine yet. Create one to run an agent on a cron schedule.
							</p>
						) : (
							<ul className="space-y-2">
								{schedules.map((schedule) => {
									const busy = busyId === schedule.scheduleId;
									const confirmingDelete = deleteTarget === schedule.scheduleId;
									const lastRun = lastRuns[schedule.scheduleId];
									const lastKind = lastRunKind(lastRun);
									const isActive = active.some(
										(execution) => execution.scheduleId === schedule.scheduleId,
									);
									return (
										<li
											key={schedule.scheduleId}
											className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2.5"
										>
											<div className="flex items-start gap-2">
												<div className="min-w-0 flex-1">
													<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
														<span className="truncate text-sm font-medium text-slate-100">
															{schedule.name}
														</span>
														{schedule.mode !== undefined && (
															<span className="rounded-full border border-slate-700 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-300">
																{schedule.mode}
															</span>
														)}
														{isActive && (
															<span className="rounded-full border border-emerald-800 bg-emerald-950/50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300">
																Running
															</span>
														)}
														{lastKind === "ok" && (
															<span className="rounded-full border border-emerald-800 bg-emerald-950/50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
																Last: ok
															</span>
														)}
														{lastKind === "failed" && (
															<span className="rounded-full border border-red-900 bg-red-950/60 px-1.5 py-0.5 text-[10px] font-medium text-red-300">
																Last: failed
															</span>
														)}
													</div>
													<p className="mt-0.5 font-mono text-[11px] text-slate-400">
														{schedule.cronPattern}
														<span className="ml-2 font-sans text-slate-500">
															{describeCron(schedule.cronPattern)}
														</span>
													</p>
													<p
														className="mt-0.5 truncate font-mono text-[11px] text-slate-500"
														title={schedule.workspaceRoot}
													>
														{schedule.workspaceRoot}
													</p>
													<div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
														{schedule.nextRunAt !== undefined && (
															<span title={new Date(schedule.nextRunAt).toLocaleString()}>
																Next: {formatRelativeTime(schedule.nextRunAt)}
															</span>
														)}
														{schedule.lastRunAt !== undefined && (
															<span title={new Date(schedule.lastRunAt).toLocaleString()}>
																Last: {formatRelativeTime(schedule.lastRunAt)}
															</span>
														)}
														{schedule.tags !== undefined && schedule.tags.length > 0 && (
															<span>#{schedule.tags.join(" #")}</span>
														)}
													</div>
												</div>
												<label className="flex shrink-0 items-center gap-1.5 text-[11px] text-slate-400">
													<input
														type="checkbox"
														checked={schedule.enabled}
														disabled={busy}
														onChange={() => void handleToggle(schedule)}
														aria-label={`Enable ${schedule.name}`}
														className="h-4 w-4 accent-mint-500 disabled:opacity-40 pointer-coarse:h-5 pointer-coarse:w-5"
													/>
													{schedule.enabled ? "On" : "Off"}
												</label>
											</div>
											<div className="mt-2 flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													disabled={busy}
													onClick={() => void handleTrigger(schedule)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Run now
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => void handleToggle(schedule)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													{schedule.enabled ? "Pause" : "Resume"}
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => void handleHistory(schedule)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													History
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => void handleStats(schedule)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Stats
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => openEditForm(schedule)}
													className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Edit
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => setDeleteTarget(schedule.scheduleId)}
													className="rounded-md border border-red-900 px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-950/60 disabled:opacity-50 pointer-coarse:min-h-11"
												>
													Delete
												</button>
											</div>
											{confirmingDelete && (
												<div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-900 bg-red-950/40 px-2 py-1.5 text-xs text-red-200">
													<span>
														Delete {schedule.name}? Its Hub execution history is removed too.
													</span>
													<div className="flex gap-1.5">
														<button
															type="button"
															disabled={busy}
															onClick={() => setDeleteTarget(undefined)}
															className="rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 pointer-coarse:min-h-11"
														>
															Cancel
														</button>
														<button
															type="button"
															disabled={busy}
															onClick={() => void handleDelete(schedule)}
															className="rounded-md bg-red-600 px-2 py-1 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50 pointer-coarse:min-h-11"
														>
															Delete
														</button>
													</div>
												</div>
											)}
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
