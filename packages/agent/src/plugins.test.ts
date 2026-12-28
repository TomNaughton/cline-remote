import { describe, expect, it, vi } from "vitest";
import {
	createPluginsManager,
	type PluginsHubCommandClient,
	PluginsManager,
	toPluginCommandCatalog,
	toPluginCommandResult,
	toPluginStatusView,
	toPluginStatusViews,
	toSessionPluginIssues,
} from "./plugins.js";

function createFakeClient(
	handler: (
		command: string,
		payload?: Record<string, unknown>,
	) => Promise<{ ok: boolean; payload?: unknown; error?: { code?: string; message?: string } }>,
): PluginsHubCommandClient {
	return {
		command: vi.fn(async (command: string, payload?: Record<string, unknown>) =>
			handler(command, payload),
		),
	} as unknown as PluginsHubCommandClient;
}

describe("plugin status mapping", () => {
	it("maps hub plugin records onto the view shape", () => {
		expect(
			toPluginStatusView({
				name: "example",
				pluginPath: "/plugins/example/index.js",
				state: "ready",
				errorCount: 0,
				timeoutCount: 0,
				sessionIds: [],
				updatedAt: 1,
			}),
		).toEqual({ name: "example", status: "ready", path: "/plugins/example/index.js" });
	});

	it("surfaces failed and degraded plugins as error with the last error message", () => {
		expect(
			toPluginStatusView({
				name: "broken",
				pluginPath: "/plugins/broken/index.js",
				state: "failed",
				lastError: { phase: "setup", message: "missing manifest", pluginPath: "/p", timestamp: 1 },
				updatedAt: 1,
			}),
		).toEqual({
			name: "broken",
			status: "error",
			error: "missing manifest",
			path: "/plugins/broken/index.js",
		});
		expect(toPluginStatusView({ name: "flaky", state: "degraded" })).toEqual({
			name: "flaky",
			status: "error",
		});
		expect(toPluginStatusView({ name: "off", state: "disabled" })).toEqual({
			name: "off",
			status: "disabled",
		});
		expect(toPluginStatusView({ name: "booting", state: "loading" })).toEqual({
			name: "booting",
			status: "loading",
		});
	});

	it("drops malformed records without a name", () => {
		expect(toPluginStatusView({ state: "ready" })).toBeUndefined();
		expect(toPluginStatusView(null)).toBeUndefined();
		expect(toPluginStatusViews([{ name: "ok", state: "ready" }, { state: "ready" }])).toEqual([
			{ name: "ok", status: "ready" },
		]);
		expect(toPluginStatusViews("nope")).toEqual([]);
	});
});

describe("plugin command mapping", () => {
	it("maps the command catalog and drops malformed commands", () => {
		expect(
			toPluginCommandCatalog({
				status: "ready",
				commands: [
					{ name: "check", description: "Run checks" },
					{ name: "" },
					{ description: "x" },
				],
			}),
		).toEqual({ status: "ready", commands: [{ name: "check", description: "Run checks" }] });
		expect(
			toPluginCommandCatalog({ status: "error", commands: [], error: "broken plugin" }),
		).toEqual({
			status: "error",
			commands: [],
			error: "broken plugin",
		});
	});

	it("maps run results, dropping empty strings and undefined", () => {
		expect(toPluginCommandResult(undefined)).toEqual({});
		expect(toPluginCommandResult({ reply: "Done", submitPrompt: "Next step" })).toEqual({
			reply: "Done",
			submitPrompt: "Next step",
		});
		expect(toPluginCommandResult({ reply: "", submitPrompt: "Only submit" })).toEqual({
			submitPrompt: "Only submit",
		});
	});

	it("maps session plugin issues onto { plugin, reason }", () => {
		expect(
			toSessionPluginIssues([
				{
					name: "broken",
					pluginPath: "/plugins/broken",
					state: "failed",
					reason: "error",
					lastError: {
						phase: "setup",
						message: "boom",
						pluginPath: "/plugins/broken",
						timestamp: 1,
					},
				},
				{ name: "off", pluginPath: "/plugins/off", state: "disabled", reason: "settings" },
				{
					name: "policy",
					pluginPath: "/plugins/policy",
					state: "disabled",
					reason: "session_policy",
				},
				{ state: "failed" },
			]),
		).toEqual([
			{ plugin: "broken", reason: "boom" },
			{ plugin: "off", reason: "Disabled in settings" },
			{ plugin: "policy", reason: "Disabled for this session" },
		]);
		expect(toSessionPluginIssues(undefined)).toEqual([]);
	});
});

describe("PluginsManager", () => {
	it("lists and maps plugin statuses through plugins.list", async () => {
		const client = createFakeClient(async (command) => {
			expect(command).toBe("plugins.list");
			return {
				ok: true,
				payload: { plugins: [{ name: "example", state: "ready", pluginPath: "/p/example.js" }] },
			};
		});
		const manager = createPluginsManager({ client });
		await expect(manager.list()).resolves.toEqual([
			{ name: "example", status: "ready", path: "/p/example.js" },
		]);
	});

	it("reloads one plugin by name", async () => {
		const client = createFakeClient(async (command, payload) => {
			expect(command).toBe("plugins.reload");
			expect(payload).toEqual({ plugin: "example" });
			return { ok: true, payload: { plugins: [{ name: "example", state: "ready" }] } };
		});
		const manager = new PluginsManager({ client });
		await expect(manager.reload("example")).resolves.toEqual([
			{ name: "example", status: "ready" },
		]);
	});

	it("reloads every listed plugin when no name is given", async () => {
		const calls: Array<{ command: string; payload?: Record<string, unknown> }> = [];
		const client: PluginsHubCommandClient = {
			command: vi.fn(async (command: string, payload?: Record<string, unknown>) => {
				calls.push({ command, ...(payload !== undefined ? { payload } : {}) });
				if (command === "plugins.list") {
					return {
						ok: true,
						payload: {
							plugins: [
								{ name: "alpha", state: "ready" },
								{ name: "beta", state: "failed", lastError: { message: "boom" } },
							],
						},
					};
				}
				return { ok: true, payload: { plugins: [] } };
			}) as unknown as PluginsHubCommandClient["command"],
		};
		const manager = createPluginsManager({ client });
		const result = await manager.reload();
		expect(calls.map((call) => call.command)).toEqual([
			"plugins.list",
			"plugins.reload",
			"plugins.reload",
			"plugins.list",
		]);
		expect(calls[1]?.payload).toEqual({ plugin: "alpha" });
		expect(calls[2]?.payload).toEqual({ plugin: "beta" });
		expect(result).toEqual([
			{ name: "alpha", status: "ready" },
			{ name: "beta", status: "error", error: "boom" },
		]);
	});

	it("throws rpc_failed when the hub rejects a reload", async () => {
		const client = createFakeClient(async () => ({
			ok: false,
			error: { code: "plugin_not_found", message: 'No loaded plugin matches "missing"' },
		}));
		const manager = createPluginsManager({ client });
		await expect(manager.reload("missing")).rejects.toMatchObject({
			name: "ProtocolError",
			code: "rpc_failed",
			message: 'No loaded plugin matches "missing"',
		});
	});
});
