import { describe, expect, it, vi } from "vitest";
import {
	buildConnectorArgs,
	buildConnectorFlags,
	type ConnectorChannelDef,
	type ConnectorsHubCommandClient,
	ConnectorsManager,
	createConnectorsManager,
	flagsToConnectorValues,
	toConnectorChannelViews,
	validateConnectorConfig,
} from "./connectors.js";

function createFakeClient(
	handler: (
		command: string,
		payload?: Record<string, unknown>,
	) => Promise<{ ok: boolean; payload?: unknown; error?: { code?: string; message?: string } }>,
): ConnectorsHubCommandClient {
	return {
		command: vi.fn(async (command: string, payload?: Record<string, unknown>) =>
			handler(command, payload),
		),
	} as unknown as ConnectorsHubCommandClient;
}

function hubChannels(
	overrides: { active?: unknown[]; configured?: unknown[]; available?: unknown[] } = {},
) {
	return {
		available: overrides.available ?? [
			{
				id: "telegram",
				name: "Telegram",
				type: "polling",
				fields: [{ flag: "-k", label: "Bot token", required: true }],
			},
			{
				id: "slack",
				name: "Slack",
				type: "hybrid",
				fields: [
					{ flag: "--bot-token", label: "Bot token", required: true },
					{ flag: "--base-url", label: "Public base URL" },
				],
			},
		],
		active: overrides.active ?? [],
		configured: overrides.configured ?? [],
	};
}

describe("connector channel view mapping", () => {
	it("redacts secret values and reports only their presence", () => {
		const views = toConnectorChannelViews(
			hubChannels({
				configured: [{ id: "telegram", type: "telegram" }],
			}),
			{ telegram: { botToken: "super-secret-bot-token" } },
		);
		const telegram = views.find((view) => view.channel === "telegram");
		expect(telegram).toBeDefined();
		expect(JSON.stringify(views)).not.toContain("super-secret-bot-token");
		expect(telegram).toMatchObject({
			channel: "telegram",
			configured: true,
			running: false,
			status: "stopped",
			fields: [{ key: "botToken", required: true, secret: true, set: true }],
		});
		expect(telegram?.fields[0]?.value).toBeUndefined();
	});

	it("keeps non-secret field values like baseUrl and marks active channels running", () => {
		const views = toConnectorChannelViews(
			hubChannels({
				configured: [{ id: "slack", type: "slack" }],
				active: [{ id: "slack:bot", type: "slack", instanceId: "bot" }],
			}),
			{
				slack: {
					botToken: "xoxb-secret",
					baseUrl: "https://cline.example.com",
					signingSecret: "signing-secret",
				},
			},
		);
		const slack = views.find((view) => view.channel === "slack");
		expect(slack?.running).toBe(true);
		expect(slack?.status).toBe("running");
		expect(slack?.fields.find((field) => field.key === "baseUrl")).toEqual({
			key: "baseUrl",
			required: false,
			secret: false,
			value: "https://cline.example.com",
		});
		expect(slack?.fields.find((field) => field.key === "botToken")).toMatchObject({
			secret: true,
			set: true,
		});
		expect(JSON.stringify(views)).not.toContain("xoxb-secret");
		expect(JSON.stringify(views)).not.toContain("signing-secret");
	});

	it("surfaces start errors as an error status and leaves unconfigured channels without status", () => {
		const views = toConnectorChannelViews(hubChannels(), {}, { telegram: "Bot token is invalid." });
		const telegram = views.find((view) => view.channel === "telegram");
		expect(telegram).toMatchObject({
			configured: false,
			running: false,
			status: "error",
			error: "Bot token is invalid.",
		});
		const slack = views.find((view) => view.channel === "slack");
		expect(slack?.status).toBeUndefined();
		expect(slack?.configured).toBe(false);
	});
});

describe("connector field table validation", () => {
	it("accepts known channels and fields only", () => {
		expect(validateConnectorConfig("telegram", { botToken: "token" }).channel).toBe("telegram");
		expect(() => validateConnectorConfig("unknown", {})).toThrow(/Unknown connector channel/);
		expect(() => validateConnectorConfig("telegram", { hookCommand: "rm -rf" })).toThrow(
			/Unknown connector field for telegram: hookCommand/,
		);
	});

	it("converts stored flags to camelCase values and back with Slack conditionals", () => {
		const slack = validateConnectorConfig("slack", {});
		expect(
			flagsToConnectorValues(slack, {
				"--bot-token": "xoxb-1",
				"--base-url": "https://example.com",
				"--signing-secret": "s3",
			}),
		).toEqual({
			botToken: "xoxb-1",
			baseUrl: "https://example.com",
			signingSecret: "s3",
		});
		expect(
			buildConnectorFlags(slack, {
				botToken: "xoxb-1",
				baseUrl: "https://example.com",
				signingSecret: "s3",
				appToken: "stale-app-token",
			}),
		).toEqual({
			"--bot-token": "xoxb-1",
			"--base-url": "https://example.com",
			"--signing-secret": "s3",
		});
		expect(buildConnectorFlags(slack, { botToken: "xoxb-1", appToken: "xapp-1" })).toEqual({
			"--bot-token": "xoxb-1",
			"--app-token": "xapp-1",
		});
		expect(() => buildConnectorFlags(slack, { botToken: "xoxb-1" })).toThrow(/App-level token/);
	});

	it("requires mandatory fields and builds CLI args", () => {
		const telegram = validateConnectorConfig("telegram", {});
		expect(() => buildConnectorFlags(telegram, {})).toThrow(/Bot token is required/);
		expect(buildConnectorArgs(telegram, { botToken: " 123:abc " })).toEqual(["-k", "123:abc"]);
		expect(buildConnectorFlags(telegram, { botToken: "123:abc" })).toEqual({ "-k": "123:abc" });
	});

	it("keeps the slack conditional field shape", () => {
		const slack: ConnectorChannelDef = validateConnectorConfig("slack", {});
		expect(slack.fields.find((field) => field.key === "signingSecret")?.includeWhen).toEqual({
			key: "baseUrl",
			notEquals: "",
		});
	});
});

describe("ConnectorsManager", () => {
	it("delegates channels listing to connector.channels and redacts stored secrets", async () => {
		const client = createFakeClient(async (command) => {
			expect(command).toBe("connector.channels");
			return {
				ok: true,
				payload: hubChannels({ configured: [{ id: "telegram", type: "telegram" }] }),
			};
		});
		const manager = new ConnectorsManager({
			client,
			readStoredConfigs: () => ({ telegram: { "-k": "secret-token-value" } }),
		});
		const channels = await manager.channels();
		expect(JSON.stringify(channels)).not.toContain("secret-token-value");
		expect(channels.find((channel) => channel.channel === "telegram")?.fields[0]).toEqual({
			key: "botToken",
			required: true,
			secret: true,
			set: true,
		});
	});

	it("configures via connector.configure with flag keys and keeps empty secrets unchanged", async () => {
		const calls: Array<{ command: string; payload?: Record<string, unknown> }> = [];
		const client = createFakeClient(async (command, payload) => {
			calls.push({ command, ...(payload !== undefined ? { payload } : {}) });
			return {
				ok: true,
				payload: hubChannels({ configured: [{ id: "telegram", type: "telegram" }] }),
			};
		});
		const manager = createConnectorsManager({
			client,
			readStoredConfigs: () => ({ telegram: { "-k": "stored-secret" } }),
		});
		await manager.configure("telegram", { botToken: "" });
		expect(calls[0]).toEqual({
			command: "connector.configure",
			payload: { channel: "telegram", values: { "-k": "stored-secret" } },
		});
		await manager.configure("telegram", { botToken: "new-secret" });
		expect(calls[1]).toEqual({
			command: "connector.configure",
			payload: { channel: "telegram", values: { "-k": "new-secret" } },
		});
	});

	it("rejects unknown config keys before calling the hub", async () => {
		const client = createFakeClient(async () => ({ ok: true, payload: hubChannels() }));
		const manager = createConnectorsManager({ client, readStoredConfigs: () => ({}) });
		await expect(
			manager.configure("telegram", { botToken: "t", extra: "x" }),
		).rejects.toMatchObject({ code: "invalid_params" });
		expect(client.command).not.toHaveBeenCalled();
	});

	it("deletes config via connector.delete_config", async () => {
		const client = createFakeClient(async (command, payload) => {
			expect(command).toBe("connector.delete_config");
			expect(payload).toEqual({ channel: "telegram" });
			return { ok: true, payload: hubChannels() };
		});
		const manager = createConnectorsManager({ client, readStoredConfigs: () => ({}) });
		await expect(manager.deleteConfig("telegram")).resolves.toHaveLength(2);
	});

	it("starts a configured channel with stored args and an active instance id", async () => {
		const calls: Array<{ command: string; payload?: Record<string, unknown> }> = [];
		const client = createFakeClient(async (command, payload) => {
			calls.push({ command, ...(payload !== undefined ? { payload } : {}) });
			if (command === "connector.channels") {
				const started = calls.some((call) => call.command === "connector.start");
				return {
					ok: true,
					payload: hubChannels({
						configured: [{ id: "telegram", type: "telegram" }],
						active: started ? [{ id: "telegram:bot", type: "telegram", instanceId: "bot" }] : [],
					}),
				};
			}
			if (command === "connector.start") {
				return {
					ok: true,
					payload: {
						started: true,
						record: {
							channel: "telegram",
							instanceId: "telegram",
							state: "running",
							origin: "spawned",
							restarts: 0,
						},
					},
				};
			}
			return { ok: true, payload: {} };
		});
		const manager = createConnectorsManager({
			client,
			readStoredConfigs: () => ({ telegram: { "-k": "token-123" } }),
		});
		const { result, channels } = await manager.start("telegram");
		expect(result).toEqual({ ok: true, channel: "telegram" });
		expect(calls.map((call) => call.command)).toEqual([
			"connector.channels",
			"connector.start",
			"connector.channels",
		]);
		expect(calls[1]?.payload).toEqual({
			channel: "telegram",
			instanceId: "telegram",
			args: ["-k", "token-123"],
		});
		expect(channels.find((channel) => channel.channel === "telegram")?.status).toBe("running");
	});

	it("returns a failed start result with the error surfaced as channel status", async () => {
		const client = createFakeClient(async (command) => {
			if (command === "connector.channels") {
				return {
					ok: true,
					payload: hubChannels({ configured: [{ id: "telegram", type: "telegram" }] }),
				};
			}
			return {
				ok: true,
				payload: {
					started: false,
					reason: "already_running",
					record: { state: "failed", lastError: "boom" },
				},
			};
		});
		const manager = createConnectorsManager({
			client,
			readStoredConfigs: () => ({ telegram: { "-k": "token" } }),
		});
		const already = await manager.start("telegram");
		expect(already.result).toEqual({ ok: true, channel: "telegram" });

		const failing = createConnectorsManager({
			client: createFakeClient(async (command) => {
				if (command === "connector.channels") {
					return {
						ok: true,
						payload: hubChannels({ configured: [{ id: "telegram", type: "telegram" }] }),
					};
				}
				return {
					ok: true,
					payload: {
						started: false,
						record: { state: "failed", lastError: "bot token rejected" },
					},
				};
			}),
			readStoredConfigs: () => ({ telegram: { "-k": "token" } }),
		});
		const failed = await failing.start("telegram");
		expect(failed.result).toEqual({
			ok: false,
			channel: "telegram",
			error: "bot token rejected",
		});
		expect(failed.channels.find((channel) => channel.channel === "telegram")).toMatchObject({
			status: "error",
			error: "bot token rejected",
		});
	});

	it("stops using the running instance id", async () => {
		const calls: Array<{ command: string; payload?: Record<string, unknown> }> = [];
		const client = createFakeClient(async (command, payload) => {
			calls.push({ command, ...(payload !== undefined ? { payload } : {}) });
			if (command === "connector.channels") {
				return {
					ok: true,
					payload: hubChannels({
						configured: [{ id: "telegram", type: "telegram" }],
						active: [{ id: "telegram:mybot", type: "telegram", instanceId: "mybot" }],
					}),
				};
			}
			return { ok: true, payload: { stopped: true, channel: "telegram", instanceId: "mybot" } };
		});
		const manager = createConnectorsManager({ client, readStoredConfigs: () => ({}) });
		await manager.stop("telegram");
		expect(calls[1]).toEqual({
			command: "connector.stop",
			payload: { channel: "telegram", instanceId: "mybot" },
		});
	});

	it("throws rpc_failed when the hub rejects a connector command", async () => {
		const client = createFakeClient(async () => ({
			ok: false,
			error: { code: "connector_command_failed", message: "supervision is unavailable" },
		}));
		const manager = createConnectorsManager({ client, readStoredConfigs: () => ({}) });
		await expect(manager.channels()).rejects.toMatchObject({
			name: "ProtocolError",
			code: "rpc_failed",
			message: "supervision is unavailable",
		});
	});
});
