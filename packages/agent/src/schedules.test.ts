import { describe, expect, it, vi } from "vitest";
import {
	createHubScheduleApi,
	type ScheduleHubApi,
	type ScheduleHubCommandClient,
	SchedulesManager,
	toHubCreateInput,
	toScheduleExecutionView,
	toScheduleUpcomingRun,
	toScheduleView,
} from "./schedules.js";

function createFakeApi(records: Array<Record<string, unknown>> = []) {
	let current = [...records];
	const api = {
		createSchedule: vi.fn(async (input: Record<string, unknown>) => {
			const record = { ...input, scheduleId: "sched_new", enabled: true };
			current = [...current, record];
			return record;
		}),
		listSchedules: vi.fn(async () => [...current]),
		getSchedule: vi.fn(async (scheduleId: string) =>
			current.find((item) => item.scheduleId === scheduleId),
		),
		updateSchedule: vi.fn(async (scheduleId: string, input: Record<string, unknown>) => {
			const existing = current.find((item) => item.scheduleId === scheduleId);
			if (!existing) return undefined;
			const updated = { ...existing, ...input };
			current = current.map((item) => (item.scheduleId === scheduleId ? updated : item));
			return updated;
		}),
		pauseSchedule: vi.fn(async (scheduleId: string) => {
			const existing = current.find((item) => item.scheduleId === scheduleId);
			if (!existing) return undefined;
			return { ...existing, enabled: false };
		}),
		resumeSchedule: vi.fn(async (scheduleId: string) => {
			const existing = current.find((item) => item.scheduleId === scheduleId);
			if (!existing) return undefined;
			return { ...existing, enabled: true };
		}),
		deleteSchedule: vi.fn(async (scheduleId: string) => {
			const before = current.length;
			current = current.filter((item) => item.scheduleId !== scheduleId);
			return current.length !== before;
		}),
		triggerScheduleNow: vi.fn(async (scheduleId: string) => ({
			executionId: "exec_1",
			scheduleId,
			status: "running",
			startedAt: "2023-11-14T22:13:20.000Z",
		})),
		listScheduleExecutions: vi.fn(async () => [
			{
				executionId: "exec_1",
				scheduleId: "sched_1",
				status: "success",
				startedAt: "2023-11-14T22:13:20.000Z",
				endedAt: "2023-11-14T22:13:32.000Z",
				tokensUsed: 100,
				costUsd: 0.001,
			},
		]),
		getScheduleStats: vi.fn(async () => ({
			totalRuns: 2,
			successRate: 0.5,
			avgDurationSeconds: 10,
		})),
		getActiveScheduledExecutions: vi.fn(async () => [
			{ executionId: "exec_2", scheduleId: "sched_1", startedAt: "2023-11-14T22:14:00.000Z" },
		]),
		getUpcomingScheduledRuns: vi.fn(async () => [
			{ scheduleId: "sched_1", name: "Nightly", nextRunAt: "2023-11-15T09:00:00.000Z" },
		]),
	} satisfies ScheduleHubApi;
	return api;
}

const baseRecord = {
	scheduleId: "sched_1",
	name: "Nightly triage",
	cronPattern: "0 9 * * MON-FRI",
	timezone: "UTC",
	prompt: "Review pull requests",
	workspaceRoot: "/srv/repo",
	cwd: "/srv/repo",
	modelSelection: { provider_id: "anthropic", model_id: "claude-sonnet-4-5" },
	enabled: true,
	mode: "act",
	timeoutSeconds: 600,
	maxParallel: 1,
	tags: ["triage"],
	nextRunAt: "2023-11-15T09:00:00.000Z",
	lastRunAt: "2023-11-14T09:00:00.000Z",
	createdAt: 1_700_000_000_000,
	updatedAt: 1_700_000_500_000,
};

describe("schedule record mapping", () => {
	it("maps snake_case model selection and ISO timestamps to the browser shape", () => {
		const view = toScheduleView(baseRecord);
		expect(view).toEqual({
			scheduleId: "sched_1",
			name: "Nightly triage",
			cronPattern: "0 9 * * MON-FRI",
			timezone: "UTC",
			prompt: "Review pull requests",
			workspaceRoot: "/srv/repo",
			cwd: "/srv/repo",
			modelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
			enabled: true,
			mode: "act",
			timeoutSeconds: 600,
			maxParallel: 1,
			tags: ["triage"],
			nextRunAt: Date.parse("2023-11-15T09:00:00.000Z"),
			lastRunAt: Date.parse("2023-11-14T09:00:00.000Z"),
			createdAt: 1_700_000_000_000,
			updatedAt: 1_700_000_500_000,
		});
	});

	it("maps camelCase model selection from current hub records", () => {
		const view = toScheduleView({
			...baseRecord,
			modelSelection: { providerId: "openai", modelId: "gpt-5" },
		});
		expect(view.modelSelection).toEqual({ providerId: "openai", modelId: "gpt-5" });
	});

	it("translates browser model selection back to the hub's camelCase shape with createdBy", () => {
		const input = toHubCreateInput({
			name: "Nightly triage",
			cronPattern: "0 9 * * *",
			prompt: "Review pull requests",
			workspaceRoot: "/srv/repo",
			modelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
		});
		expect(input).toMatchObject({
			name: "Nightly triage",
			workspaceRoot: "/srv/repo",
			modelSelection: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
			createdBy: "cline-remote",
		});
	});

	it("maps execution records into duration/tokens/cost/error fields", () => {
		const view = toScheduleExecutionView({
			executionId: "exec_1",
			scheduleId: "sched_1",
			status: "failed",
			startedAt: "2023-11-14T22:13:20.000Z",
			endedAt: "2023-11-14T22:13:32.000Z",
			inputTokens: 100,
			outputTokens: 20,
			costUsd: 0.002,
			errorMessage: "boom",
		});
		expect(view).toEqual({
			executionId: "exec_1",
			scheduleId: "sched_1",
			status: "failed",
			startedAt: Date.parse("2023-11-14T22:13:20.000Z"),
			finishedAt: Date.parse("2023-11-14T22:13:32.000Z"),
			durationMs: 12_000,
			inputTokens: 100,
			outputTokens: 20,
			cost: 0.002,
			error: "boom",
		});
	});

	it("maps upcoming runs from the hub's nextRunAt ISO string", () => {
		expect(
			toScheduleUpcomingRun({
				scheduleId: "sched_1",
				name: "Nightly",
				nextRunAt: "2023-11-15T09:00:00.000Z",
			}),
		).toEqual({
			scheduleId: "sched_1",
			name: "Nightly",
			runAt: Date.parse("2023-11-15T09:00:00.000Z"),
		});
		expect(toScheduleUpcomingRun({ name: "missing id" })).toBeUndefined();
	});
});

describe("SchedulesManager", () => {
	it("lists and maps schedules", async () => {
		const api = createFakeApi([baseRecord]);
		const manager = new SchedulesManager({ api });
		const schedules = await manager.list(10);
		expect(api.listSchedules).toHaveBeenCalledWith({ limit: 10 });
		expect(schedules[0]?.scheduleId).toBe("sched_1");
		expect(schedules[0]?.modelSelection?.providerId).toBe("anthropic");
	});

	it("create passes createdBy and rejects an empty workspaceRoot", async () => {
		const api = createFakeApi();
		const manager = new SchedulesManager({ api });
		const input = {
			name: "Nightly",
			cronPattern: "0 9 * * *",
			prompt: "Review",
			workspaceRoot: "/srv/repo",
		};
		const created = await manager.create(input);
		expect(api.createSchedule).toHaveBeenCalledWith(
			expect.objectContaining({ createdBy: "cline-remote" }),
		);
		expect(created.scheduleId).toBe("sched_new");

		await expect(manager.create({ ...input, workspaceRoot: "  " })).rejects.toThrow(
			/workspaceRoot/,
		);
	});

	it("delegates delete and trigger", async () => {
		const api = createFakeApi([baseRecord]);
		const manager = new SchedulesManager({ api });
		expect(await manager.delete("sched_1")).toBe(true);
		expect(await manager.delete("sched_1")).toBe(false);
		expect(api.deleteSchedule).toHaveBeenCalledWith("sched_1");

		const execution = await manager.trigger("sched_1");
		expect(api.triggerScheduleNow).toHaveBeenCalledWith("sched_1");
		expect(execution?.executionId).toBe("exec_1");
		expect(execution?.status).toBe("running");
	});

	it("delegates enable/disable to resume/pause", async () => {
		const api = createFakeApi([baseRecord]);
		const manager = new SchedulesManager({ api });
		const disabled = await manager.setEnabled("sched_1", false);
		expect(api.pauseSchedule).toHaveBeenCalledWith("sched_1");
		expect(disabled.enabled).toBe(false);
		const enabled = await manager.setEnabled("sched_1", true);
		expect(api.resumeSchedule).toHaveBeenCalledWith("sched_1");
		expect(enabled.enabled).toBe(true);
	});

	it("maps executions, stats, upcoming and active list", async () => {
		const api = createFakeApi([baseRecord]);
		const manager = new SchedulesManager({ api });
		const executions = await manager.executions("sched_1", 5);
		expect(api.listScheduleExecutions).toHaveBeenCalledWith("sched_1", 5);
		expect(executions[0]).toMatchObject({ executionId: "exec_1", cost: 0.001 });

		expect(await manager.stats("sched_1")).toEqual({
			totalRuns: 2,
			successRate: 0.5,
			avgDurationSeconds: 10,
		});
		expect(await manager.upcoming(10)).toEqual([
			{ scheduleId: "sched_1", name: "Nightly", runAt: Date.parse("2023-11-15T09:00:00.000Z") },
		]);
		const active = await manager.active();
		expect(active[0]).toMatchObject({ executionId: "exec_2", status: "running" });
	});
});

describe("createHubScheduleApi", () => {
	it("wraps hub schedule commands and tolerates the upcoming runs payload", async () => {
		const calls: Array<{ command: string; payload: Record<string, unknown> | undefined }> = [];
		const client: ScheduleHubCommandClient = {
			command: async (command, payload) => {
				calls.push({ command, payload });
				switch (command) {
					case "schedule.list":
						return { ok: true, payload: { schedules: [baseRecord] } };
					case "schedule.upcoming":
						return {
							ok: true,
							payload: {
								runs: [
									{
										scheduleId: "sched_1",
										name: "Nightly",
										nextRunAt: "2023-11-15T09:00:00.000Z",
									},
								],
							},
						};
					case "schedule.delete":
						return { ok: true, payload: { deleted: true } };
					case "schedule.trigger":
						return {
							ok: true,
							payload: {
								execution: {
									executionId: "exec_1",
									scheduleId: "sched_1",
									status: "success",
								},
							},
						};
					default:
						return { ok: true, payload: {} };
				}
			},
		};
		const api = createHubScheduleApi(client);
		const manager = new SchedulesManager({ api });
		expect(await manager.list(5)).toHaveLength(1);
		expect(calls[0]).toEqual({ command: "schedule.list", payload: { limit: 5 } });
		const runs = await manager.upcoming(10);
		expect(runs[0]?.runAt).toBe(Date.parse("2023-11-15T09:00:00.000Z"));
		expect(await manager.delete("sched_1")).toBe(true);
		expect((await manager.trigger("sched_1"))?.status).toBe("success");
	});

	it("surfaces failed hub commands as protocol errors", async () => {
		const client: ScheduleHubCommandClient = {
			command: async () => ({ ok: false, error: { message: "schedule does not exist" } }),
		};
		const manager = new SchedulesManager({ api: createHubScheduleApi(client) });
		await expect(manager.list()).rejects.toThrow(/schedule does not exist/);
	});
});
