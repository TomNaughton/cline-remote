import type { NodeHubClient } from "@cline/core";
import {
	ProtocolError,
	type ScheduleExecutionView,
	type ScheduleInput,
	type ScheduleMode,
	type ScheduleStats,
	type ScheduleUpcomingRun,
	type ScheduleUpdateInput,
	type ScheduleView,
} from "@cline-remote/protocol";

/** `createdBy` recorded on schedules created through the web app. */
export const SCHEDULE_CREATED_BY = "cline-remote";

/** The subset of the hub schedule API the manager uses (injectable for tests). */
export interface ScheduleHubApi {
	createSchedule(input: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
	listSchedules(input?: { limit?: number }): Promise<Array<Record<string, unknown>>>;
	getSchedule(scheduleId: string): Promise<Record<string, unknown> | undefined>;
	updateSchedule(
		scheduleId: string,
		input: Record<string, unknown>,
	): Promise<Record<string, unknown> | undefined>;
	pauseSchedule(scheduleId: string): Promise<Record<string, unknown> | undefined>;
	resumeSchedule(scheduleId: string): Promise<Record<string, unknown> | undefined>;
	deleteSchedule(scheduleId: string): Promise<boolean>;
	triggerScheduleNow(scheduleId: string): Promise<Record<string, unknown> | undefined>;
	listScheduleExecutions(
		scheduleId: string,
		limit?: number,
	): Promise<Array<Record<string, unknown>>>;
	getScheduleStats(scheduleId: string): Promise<Record<string, unknown> | undefined>;
	getActiveScheduledExecutions(): Promise<Array<Record<string, unknown>>>;
	getUpcomingScheduledRuns(limit?: number): Promise<Array<Record<string, unknown>>>;
}

/** Hub command surface used by the schedule adapter (subset of `NodeHubClient.command`). */
export interface ScheduleHubCommandClient {
	command(
		command:
			| "schedule.create"
			| "schedule.list"
			| "schedule.get"
			| "schedule.update"
			| "schedule.disable"
			| "schedule.enable"
			| "schedule.delete"
			| "schedule.trigger"
			| "schedule.list_executions"
			| "schedule.stats"
			| "schedule.active"
			| "schedule.upcoming",
		payload?: Record<string, unknown>,
		sessionId?: string,
		options?: { retryAfterDispatch?: boolean; timeoutMs?: number | null },
	): Promise<{
		ok: boolean;
		payload?: Record<string, unknown>;
		error?: { code?: string; message?: string };
	}>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function readString(record: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

function readNumber(record: Record<string, unknown>, ...keys: string[]): number | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "number" && Number.isFinite(value)) return value;
	}
	return undefined;
}

function readStringArray(record: Record<string, unknown>, key: string): string[] | undefined {
	const value = record[key];
	if (!Array.isArray(value)) return undefined;
	const items = value.filter((item): item is string => typeof item === "string");
	return items.length > 0 ? items : undefined;
}

/** Normalizes a hub timestamp (milliseconds or ISO string) to milliseconds. */
export function toMillis(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim().length > 0) {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

function toMode(value: unknown): ScheduleMode | undefined {
	return value === "act" || value === "plan" || value === "yolo" ? value : undefined;
}

/**
 * Maps a hub model selection (camelCase `providerId`/`modelId`, tolerating legacy snake_case
 * `provider_id`/`model_id`) into the browser-facing shape.
 */
export function toModelSelection(
	raw: unknown,
): { providerId?: string; modelId?: string } | undefined {
	const record = asRecord(raw);
	if (!record) return undefined;
	const providerId = readString(record, "providerId", "provider_id");
	const modelId = readString(record, "modelId", "model_id");
	if (providerId === undefined && modelId === undefined) return undefined;
	return {
		...(providerId !== undefined ? { providerId } : {}),
		...(modelId !== undefined ? { modelId } : {}),
	};
}

/** Maps a browser model selection into the hub's `GatewayModelSelection` (camelCase). */
export function toHubModelSelection(
	selection: { providerId?: string; modelId?: string } | undefined,
): { providerId: string; modelId?: string } | undefined {
	if (selection === undefined) return undefined;
	const providerId = selection.providerId?.trim() ?? "";
	if (providerId.length === 0) return undefined;
	const modelId = selection.modelId?.trim() ?? "";
	return { providerId, ...(modelId.length > 0 ? { modelId } : {}) };
}

/** Converts a loose hub schedule record into the browser-facing `ScheduleView`. */
export function toScheduleView(record: Record<string, unknown>): ScheduleView {
	const scheduleId = readString(record, "scheduleId", "externalId", "id") ?? "";
	const name = readString(record, "name", "title") ?? "";
	const cronPattern = readString(record, "cronPattern", "cron_pattern", "scheduleExpr") ?? "";
	const timezone = readString(record, "timezone");
	const prompt = readString(record, "prompt") ?? "";
	const workspaceRoot = readString(record, "workspaceRoot", "workspace_root") ?? "";
	const cwd = readString(record, "cwd");
	const modelSelection = toModelSelection(record.modelSelection ?? record.model_selection);
	const mode = toMode(record.mode);
	const systemPrompt = readString(record, "systemPrompt", "system_prompt");
	const maxIterations = readNumber(record, "maxIterations", "max_iterations");
	const timeoutSeconds = readNumber(record, "timeoutSeconds", "timeout_seconds");
	const maxParallel = readNumber(record, "maxParallel", "max_parallel");
	const tags = readStringArray(record, "tags");
	const nextRunAt = toMillis(record.nextRunAt ?? record.next_run_at);
	const lastRunAt = toMillis(record.lastRunAt ?? record.last_run_at);
	const createdAt = toMillis(record.createdAt ?? record.created_at);
	const updatedAt = toMillis(record.updatedAt ?? record.updated_at);
	return {
		scheduleId,
		name,
		cronPattern,
		...(timezone !== undefined ? { timezone } : {}),
		prompt,
		workspaceRoot,
		...(cwd !== undefined ? { cwd } : {}),
		...(modelSelection !== undefined ? { modelSelection } : {}),
		enabled: record.enabled === true,
		...(mode !== undefined ? { mode } : {}),
		...(systemPrompt !== undefined ? { systemPrompt } : {}),
		...(maxIterations !== undefined ? { maxIterations } : {}),
		...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
		...(maxParallel !== undefined ? { maxParallel } : {}),
		...(tags !== undefined ? { tags } : {}),
		...(nextRunAt !== undefined ? { nextRunAt } : {}),
		...(lastRunAt !== undefined ? { lastRunAt } : {}),
		...(createdAt !== undefined ? { createdAt } : {}),
		...(updatedAt !== undefined ? { updatedAt } : {}),
	};
}

/** Converts a loose hub execution record into the browser-facing `ScheduleExecutionView`. */
export function toScheduleExecutionView(record: Record<string, unknown>): ScheduleExecutionView {
	const executionId = readString(record, "executionId", "execution_id");
	const scheduleId = readString(record, "scheduleId", "schedule_id") ?? "";
	const startedAt = toMillis(record.startedAt ?? record.started_at);
	const finishedAt = toMillis(record.finishedAt ?? record.endedAt ?? record.finished_at);
	const explicitDuration = readNumber(record, "durationMs", "duration_ms");
	const durationMs =
		explicitDuration ??
		(startedAt !== undefined && finishedAt !== undefined
			? Math.max(0, finishedAt - startedAt)
			: undefined);
	const inputTokens = readNumber(record, "inputTokens", "input_tokens");
	const outputTokens = readNumber(record, "outputTokens", "output_tokens");
	const cost = readNumber(record, "cost", "costUsd", "cost_usd");
	const error = readString(record, "error", "errorMessage");
	const status = readString(record, "status") ?? (startedAt !== undefined ? "running" : "pending");
	return {
		...(executionId !== undefined ? { executionId } : {}),
		scheduleId,
		status,
		...(startedAt !== undefined ? { startedAt } : {}),
		...(finishedAt !== undefined ? { finishedAt } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		...(inputTokens !== undefined ? { inputTokens } : {}),
		...(outputTokens !== undefined ? { outputTokens } : {}),
		...(cost !== undefined ? { cost } : {}),
		...(error !== undefined ? { error } : {}),
	};
}

/** Maps a loose hub upcoming-run record (`nextRunAt` ISO string) to `{ runAt }` millis. */
export function toScheduleUpcomingRun(
	record: Record<string, unknown>,
): ScheduleUpcomingRun | undefined {
	const scheduleId = readString(record, "scheduleId", "schedule_id");
	if (scheduleId === undefined) return undefined;
	const runAt = toMillis(record.nextRunAt ?? record.runAt ?? record.next_run_at);
	if (runAt === undefined) return undefined;
	return { scheduleId, name: readString(record, "name", "title") ?? "", runAt };
}

/** Loose stats mapping (the hub returns `{ totalRuns, successRate, avgDurationSeconds, … }`). */
export function toScheduleStats(record: Record<string, unknown> | undefined): ScheduleStats {
	if (record === undefined) return {};
	return { ...record };
}

/** Translates a browser create input into the hub's `HubScheduleCreateInput`. */
export function toHubCreateInput(input: ScheduleInput): Record<string, unknown> {
	const { modelSelection, ...rest } = input;
	const selection = toHubModelSelection(modelSelection);
	return {
		...rest,
		...(selection !== undefined ? { modelSelection: selection } : {}),
		createdBy: SCHEDULE_CREATED_BY,
	};
}

/** Translates a browser update input into the hub's `HubScheduleUpdateInput` fields. */
export function toHubUpdateInput(input: ScheduleUpdateInput): Record<string, unknown> {
	const { modelSelection, ...rest } = input;
	if (modelSelection === undefined) return { ...rest };
	const selection = toHubModelSelection(modelSelection);
	if (selection === undefined) return { ...rest };
	return { ...rest, modelSelection: selection };
}

/** Wraps the shared hub client (`NodeHubClient`) schedule commands in the manager's API. */
export function createHubScheduleApi(client: ScheduleHubCommandClient): ScheduleHubApi {
	const command = async (
		name: Parameters<ScheduleHubCommandClient["command"]>[0],
		payload?: Record<string, unknown>,
	): Promise<Record<string, unknown> | undefined> => {
		const reply = await client.command(name, payload);
		if (!reply.ok) {
			throw new ProtocolError("rpc_failed", reply.error?.message ?? `Hub command failed: ${name}`);
		}
		return reply.payload;
	};
	const recordList = (value: unknown): Array<Record<string, unknown>> =>
		Array.isArray(value)
			? value.map(asRecord).filter((item): item is Record<string, unknown> => item !== undefined)
			: [];
	return {
		createSchedule: async (input) => asRecord((await command("schedule.create", input))?.schedule),
		listSchedules: async (input) => {
			const payload = await command(
				"schedule.list",
				input?.limit !== undefined ? { limit: input.limit } : {},
			);
			return recordList(payload?.schedules);
		},
		getSchedule: async (scheduleId) =>
			asRecord((await command("schedule.get", { scheduleId }))?.schedule),
		updateSchedule: async (scheduleId, input) =>
			asRecord((await command("schedule.update", { scheduleId, ...input }))?.schedule),
		pauseSchedule: async (scheduleId) =>
			asRecord((await command("schedule.disable", { scheduleId }))?.schedule),
		resumeSchedule: async (scheduleId) =>
			asRecord((await command("schedule.enable", { scheduleId }))?.schedule),
		deleteSchedule: async (scheduleId) =>
			(await command("schedule.delete", { scheduleId }))?.deleted === true,
		triggerScheduleNow: async (scheduleId) =>
			asRecord((await command("schedule.trigger", { scheduleId }))?.execution),
		listScheduleExecutions: async (scheduleId, limit) => {
			const payload = await command("schedule.list_executions", {
				scheduleId,
				...(limit !== undefined ? { limit } : {}),
			});
			return recordList(payload?.executions);
		},
		getScheduleStats: async (scheduleId) =>
			asRecord((await command("schedule.stats", { scheduleId }))?.stats),
		getActiveScheduledExecutions: async () => {
			const payload = await command("schedule.active", {});
			return recordList(payload?.executions);
		},
		getUpcomingScheduledRuns: async (limit) => {
			const payload = await command("schedule.upcoming", limit !== undefined ? { limit } : {});
			// Current hubs answer `{ runs }`; older hubs answered `{ upcoming }`.
			return recordList(payload?.runs ?? payload?.upcoming);
		},
	};
}

/** Narrows the shared `NodeHubClient` to the schedule command surface. */
export function asScheduleHubCommandClient(
	client: Pick<NodeHubClient, "command">,
): ScheduleHubCommandClient {
	return client as unknown as ScheduleHubCommandClient;
}

export interface SchedulesManagerOptions {
	api: ScheduleHubApi;
}

/**
 * Schedule management for the agent: maps the hub's loose schedule records into the browser's
 * `ScheduleView` shapes and enforces the web-side defaults (`createdBy`, workspace required).
 */
export class SchedulesManager {
	private readonly api: ScheduleHubApi;

	constructor(options: SchedulesManagerOptions) {
		this.api = options.api;
	}

	async list(limit?: number): Promise<ScheduleView[]> {
		const records = await this.api.listSchedules(limit !== undefined ? { limit } : undefined);
		return records.map(toScheduleView);
	}

	async get(scheduleId: string): Promise<ScheduleView | undefined> {
		const record = await this.api.getSchedule(scheduleId);
		return record === undefined ? undefined : toScheduleView(record);
	}

	async create(input: ScheduleInput): Promise<ScheduleView> {
		if (input.workspaceRoot.trim().length === 0) {
			throw new ProtocolError("invalid_params", "workspaceRoot is required for schedules.");
		}
		const record = await this.api.createSchedule(toHubCreateInput(input));
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", "The hub did not return the created schedule.");
		}
		return toScheduleView(record);
	}

	async update(scheduleId: string, input: ScheduleUpdateInput): Promise<ScheduleView> {
		if (input.workspaceRoot !== undefined && input.workspaceRoot.trim().length === 0) {
			throw new ProtocolError("invalid_params", "workspaceRoot is required for schedules.");
		}
		const record = await this.api.updateSchedule(scheduleId, toHubUpdateInput(input));
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", "The schedule does not exist.");
		}
		return toScheduleView(record);
	}

	async delete(scheduleId: string): Promise<boolean> {
		return this.api.deleteSchedule(scheduleId);
	}

	async setEnabled(scheduleId: string, enabled: boolean): Promise<ScheduleView> {
		const record = enabled
			? await this.api.resumeSchedule(scheduleId)
			: await this.api.pauseSchedule(scheduleId);
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", "The schedule does not exist.");
		}
		return toScheduleView(record);
	}

	async trigger(scheduleId: string): Promise<ScheduleExecutionView | undefined> {
		const record = await this.api.triggerScheduleNow(scheduleId);
		return record === undefined ? undefined : toScheduleExecutionView(record);
	}

	async executions(scheduleId: string, limit?: number): Promise<ScheduleExecutionView[]> {
		const records = await this.api.listScheduleExecutions(scheduleId, limit);
		return records.map(toScheduleExecutionView);
	}

	async stats(scheduleId: string): Promise<ScheduleStats> {
		return toScheduleStats(await this.api.getScheduleStats(scheduleId));
	}

	async upcoming(limit?: number): Promise<ScheduleUpcomingRun[]> {
		const records = await this.api.getUpcomingScheduledRuns(limit);
		const runs: ScheduleUpcomingRun[] = [];
		for (const record of records) {
			const run = toScheduleUpcomingRun(record);
			if (run !== undefined) runs.push(run);
		}
		return runs;
	}

	async active(): Promise<ScheduleExecutionView[]> {
		const records = await this.api.getActiveScheduledExecutions();
		return records.map(toScheduleExecutionView);
	}
}

/** Convenience factory mirroring the runtime's other `create*` helpers. */
export function createSchedulesManager(options: SchedulesManagerOptions): SchedulesManager {
	return new SchedulesManager(options);
}
