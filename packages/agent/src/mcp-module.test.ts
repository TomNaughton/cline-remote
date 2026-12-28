import type { HubMcpApi } from "@cline/core";
import { describe, expect, it, vi } from "vitest";
import {
	createHubMcpAuthorize,
	type McpHubApi,
	type McpHubCommandClient,
	McpManager,
	type McpOAuthSnapshot,
	mergeSecretValues,
	toMcpServerView,
} from "./mcp.js";

type McpServersResponse = Awaited<ReturnType<HubMcpApi["list"]>>;
type McpServerConfigView = McpServersResponse["servers"][number];
type McpServerConfigInput = Parameters<HubMcpApi["upsert"]>[0];

function createFakeApi(servers: McpServerConfigView[] = []) {
	let current = [...servers];
	const response = (): McpServersResponse => ({
		settingsPath: "/home/dev/.cline/data/settings/cline_mcp_settings.json",
		hasSettingsFile: true,
		servers: current,
	});
	const list = vi.fn(async () => response());
	const upsert = vi.fn(async (input: McpServerConfigInput) => {
		const next: McpServerConfigView =
			input.transportType === "stdio"
				? {
						name: input.name,
						transportType: "stdio",
						disabled: input.disabled ?? false,
						command: input.command,
						...(input.args !== undefined ? { args: input.args } : {}),
						...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
						...(input.env !== undefined ? { env: input.env } : {}),
						...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
					}
				: {
						name: input.name,
						transportType: input.transportType,
						disabled: input.disabled ?? false,
						url: input.url,
						...(input.headers !== undefined ? { headers: input.headers } : {}),
						...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
					};
		current = [...current.filter((server) => server.name !== input.name), next];
		return response();
	});
	const setDisabled = vi.fn(async (name: string, disabled: boolean) => {
		current = current.map((server) => (server.name === name ? { ...server, disabled } : server));
		return response();
	});
	const remove = vi.fn(async (name: string) => {
		current = current.filter((server) => server.name !== name);
		return response();
	});
	const ensureSettings = vi.fn(async () => ({ settingsPath: response().settingsPath }));
	const inspect = vi.fn(async (name: string) => ({
		name,
		connected: true,
		tools: [{ name: "read_file", description: "Read a file" }],
	}));
	const install = vi.fn(async (args: string[]) => ({
		name: args[0] ?? "mcp-server",
		status: "installed" as const,
		transport: { type: "stdio" as const, command: "npx", args: args.slice(1) },
		warnings: [] as string[],
	}));
	const api: McpHubApi = {
		list,
		upsert,
		setDisabled,
		delete: remove,
		ensureSettings,
		inspect,
		install,
	};
	return { api, list, upsert, setDisabled, remove, inspect, install };
}

describe("toMcpServerView", () => {
	it("strips stdio env values into envKeys", () => {
		const view = toMcpServerView({
			name: "filesystem",
			transportType: "stdio",
			disabled: false,
			command: "npx",
			args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
			env: { API_KEY: "super-secret-value", DEBUG: "1" },
			metadata: { autoApprove: ["read_file", "write_file"], custom: "kept" },
		});
		expect(view).toEqual({
			name: "filesystem",
			disabled: false,
			transport: {
				type: "stdio",
				command: "npx",
				args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
				envKeys: ["API_KEY", "DEBUG"],
			},
			autoApprove: ["read_file", "write_file"],
			status: "ok",
		});
		expect(JSON.stringify(view)).not.toContain("super-secret-value");
	});

	it("strips remote header values into headerKeys and reports OAuth errors", () => {
		const view = toMcpServerView({
			name: "github",
			transportType: "streamableHttp",
			disabled: false,
			url: "https://api.githubcopilot.com/mcp/",
			headers: { Authorization: "Bearer top-secret-token", "X-Trace": "trace" },
			oauthStatus: {
				supported: true,
				configured: false,
				authorizationRequired: true,
				lastAuthenticatedAt: 1_700_000_000_000,
			},
		});
		expect(view.transport).toEqual({
			type: "streamableHttp",
			url: "https://api.githubcopilot.com/mcp/",
			headerKeys: ["Authorization", "X-Trace"],
		});
		expect(view.status).toBe("error");
		expect(view.error).toBe("OAuth authorization required");
		expect(view.oauth).toEqual({
			supported: true,
			configured: false,
			authorizationRequired: true,
			lastAuthenticatedAt: 1_700_000_000_000,
		});
		expect(JSON.stringify(view)).not.toContain("top-secret-token");
	});

	it("reports configuration errors and disabled servers", () => {
		const broken = toMcpServerView({
			name: "broken",
			transportType: "sse",
			disabled: false,
			url: "https://example.com/sse",
			configurationError: 'Invalid MCP server "broken"',
		});
		expect(broken.status).toBe("error");
		expect(broken.error).toContain("Invalid MCP server");

		const disabled = toMcpServerView({
			name: "off",
			transportType: "stdio",
			disabled: true,
			command: "npx",
		});
		expect(disabled.status).toBe("unknown");
		expect(disabled.disabled).toBe(true);
	});
});

describe("mergeSecretValues", () => {
	it("keeps stored values for blank entries and drops omitted keys", () => {
		expect(
			mergeSecretValues({ API_KEY: "", NEW_KEY: "value" }, { API_KEY: "stored", OLD_KEY: "gone" }),
		).toEqual({ API_KEY: "stored", NEW_KEY: "value" });
		expect(mergeSecretValues(undefined, { API_KEY: "stored" })).toBeUndefined();
		expect(mergeSecretValues({}, { API_KEY: "stored" })).toBeUndefined();
	});
});

describe("McpManager", () => {
	it("lists servers with the settings path and mapped views", async () => {
		const fake = createFakeApi([
			{
				name: "filesystem",
				transportType: "stdio",
				disabled: false,
				command: "npx",
				env: { API_KEY: "secret" },
			},
		]);
		const manager = new McpManager({ api: fake.api, authorize: async () => undefined });
		const result = await manager.list();
		expect(result.settingsPath).toBe("/home/dev/.cline/data/settings/cline_mcp_settings.json");
		expect(result.servers).toEqual([
			{
				name: "filesystem",
				disabled: false,
				transport: { type: "stdio", command: "npx", envKeys: ["API_KEY"] },
				status: "ok",
			},
		]);
		expect(JSON.stringify(result)).not.toContain("secret");
	});

	it("upsert merges blank secrets, keeps metadata and preserves disabled state", async () => {
		const fake = createFakeApi([
			{
				name: "filesystem",
				transportType: "stdio",
				disabled: true,
				command: "npx",
				args: ["-y", "pkg"],
				env: { API_KEY: "stored-secret" },
				metadata: { autoApprove: ["read_file"], custom: "keep-me" },
			},
		]);
		const manager = new McpManager({ api: fake.api, authorize: async () => undefined });
		const views = await manager.upsert({
			name: "filesystem",
			transport: {
				type: "stdio",
				command: "npx",
				args: ["-y", "pkg"],
				env: { API_KEY: "", NEW_KEY: "new-value" },
			},
			autoApprove: ["read_file", "write_file"],
		});
		expect(fake.upsert).toHaveBeenCalledTimes(1);
		const input = fake.upsert.mock.calls[0]?.[0];
		expect(input).toMatchObject({
			name: "filesystem",
			transportType: "stdio",
			disabled: true,
			command: "npx",
			args: ["-y", "pkg"],
			env: { API_KEY: "stored-secret", NEW_KEY: "new-value" },
			metadata: { autoApprove: ["read_file", "write_file"], custom: "keep-me" },
		});
		expect(views[0]?.transport).toEqual({
			type: "stdio",
			command: "npx",
			args: ["-y", "pkg"],
			envKeys: ["API_KEY", "NEW_KEY"],
		});
		expect(views[0]?.autoApprove).toEqual(["read_file", "write_file"]);
		expect(views[0]?.disabled).toBe(true);
	});

	it("upsert merges remote headers and forwards the transport", async () => {
		const fake = createFakeApi([
			{
				name: "github",
				transportType: "streamableHttp",
				disabled: false,
				url: "https://api.example.com/mcp",
				headers: { Authorization: "Bearer stored" },
			},
		]);
		const manager = new McpManager({ api: fake.api, authorize: async () => undefined });
		const views = await manager.upsert({
			name: "github",
			transport: {
				type: "streamableHttp",
				url: "https://api.example.com/mcp",
				headers: { Authorization: "", "X-Extra": "1" },
			},
		});
		expect(fake.upsert.mock.calls[0]?.[0]).toMatchObject({
			name: "github",
			transportType: "streamableHttp",
			url: "https://api.example.com/mcp",
			headers: { Authorization: "Bearer stored", "X-Extra": "1" },
		});
		expect(views[0]?.transport).toEqual({
			type: "streamableHttp",
			url: "https://api.example.com/mcp",
			headerKeys: ["Authorization", "X-Extra"],
		});
	});

	it("delegates setDisabled, delete, inspect and install", async () => {
		const fake = createFakeApi([
			{
				name: "filesystem",
				transportType: "stdio",
				disabled: false,
				command: "npx",
			},
		]);
		const manager = new McpManager({ api: fake.api, authorize: async () => undefined });
		const disabled = await manager.setDisabled("filesystem", true);
		expect(disabled[0]?.disabled).toBe(true);
		expect(fake.setDisabled).toHaveBeenCalledWith("filesystem", true);

		const inspected = await manager.inspect("filesystem");
		expect(inspected).toEqual({
			name: "filesystem",
			connected: true,
			tools: [{ name: "read_file", description: "Read a file" }],
		});

		const installed = await manager.install(["filesystem", "--", "npx", "-y", "pkg"]);
		expect(installed).toEqual({
			name: "filesystem",
			transport: { type: "stdio", command: "npx", args: ["--", "npx", "-y", "pkg"] },
			warnings: [],
		});

		const remaining = await manager.delete("filesystem");
		expect(remaining).toEqual([]);
	});
});

describe("McpManager OAuth", () => {
	it("captures openUrl and settles with an authorized result", async () => {
		const manager = new McpManager({
			api: createFakeApi().api,
			authorize: async ({ openUrl }) => {
				await openUrl("https://example.com/oauth/authorize");
			},
			generateLoginId: () => "mcp_oauth_test",
		});
		const started = await manager.oauthStart("github");
		expect(started).toEqual({
			loginId: "mcp_oauth_test",
			url: "https://example.com/oauth/authorize",
		});
		await vi.waitFor(async () => {
			const next = await manager.oauthNext("mcp_oauth_test");
			expect(next.done).toBe(true);
		});
		const next = await manager.oauthNext("mcp_oauth_test");
		expect(next.snapshot).toEqual({
			urls: ["https://example.com/oauth/authorize"],
			result: { name: "github", authorized: true },
		});
	});

	it("reports authorize failures as a failed snapshot", async () => {
		const manager = new McpManager({
			api: createFakeApi().api,
			authorize: async () => {
				throw new Error("server rejected the client");
			},
		});
		const { loginId } = await manager.oauthStart("github");
		await vi.waitFor(async () => {
			const next = await manager.oauthNext(loginId);
			expect(next.done).toBe(true);
		});
		const next = await manager.oauthNext(loginId);
		expect(next.snapshot).toMatchObject({
			error: { code: "mcp_oauth_failed", message: "server rejected the client" },
		});
	});

	it("cancels an in-flight login and aborts the authorize signal", async () => {
		let abortReason: unknown;
		let aborted = false;
		const manager = new McpManager({
			api: createFakeApi().api,
			authorize: async ({ openUrl, signal }) => {
				await openUrl("https://example.com/oauth/authorize");
				await new Promise<void>((resolve) => {
					signal.addEventListener(
						"abort",
						() => {
							aborted = true;
							abortReason = signal.reason;
							resolve();
						},
						{ once: true },
					);
				});
			},
		});
		const { loginId, url } = await manager.oauthStart("github");
		expect(url).toBe("https://example.com/oauth/authorize");
		expect(await manager.oauthCancel(loginId)).toEqual({ cancelled: true });
		expect(aborted).toBe(true);
		expect(abortReason).toBe("user");

		await vi.waitFor(async () => {
			const next = await manager.oauthNext(loginId);
			expect(next.done).toBe(true);
			expect(next.snapshot).toEqual({
				urls: ["https://example.com/oauth/authorize"],
				error: { code: "mcp_oauth_cancelled", message: "OAuth login cancelled." },
			});
		});
		expect(await manager.oauthCancel(loginId)).toEqual({ cancelled: false });
	});

	it("auto-cancels as disconnected after the timeout", async () => {
		vi.useFakeTimers();
		try {
			let abortReason: unknown;
			const manager = new McpManager({
				api: createFakeApi().api,
				oauthTimeoutMs: 10_000,
				authorize: async ({ openUrl, signal }) => {
					await openUrl("https://example.com/oauth/authorize");
					await new Promise<void>((resolve) => {
						signal.addEventListener(
							"abort",
							() => {
								abortReason = signal.reason;
								resolve();
							},
							{ once: true },
						);
					});
				},
			});
			const { loginId, url } = await manager.oauthStart("github");
			expect(url).toBe("https://example.com/oauth/authorize");

			await vi.advanceTimersByTimeAsync(10_000);
			expect(abortReason).toBe("disconnected");
			const next = await manager.oauthNext(loginId);
			expect(next.done).toBe(true);
			expect(next.snapshot).toMatchObject({
				error: { code: "mcp_oauth_cancelled", message: "OAuth login timed out." },
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("rejects unknown login ids", async () => {
		const manager = new McpManager({
			api: createFakeApi().api,
			authorize: async () => undefined,
		});
		await expect(manager.oauthNext("nope")).rejects.toThrow(/Unknown OAuth login/);
		expect(await manager.oauthCancel("nope")).toEqual({ cancelled: false });
	});
});

describe("createHubMcpAuthorize", () => {
	it("drives the hub oauth primitives and forwards browser urls", async () => {
		const calls: Array<{ command: string; payload: Record<string, unknown> }> = [];
		const snapshots: McpOAuthSnapshot[] = [
			{ urls: ["https://example.com/oauth"] },
			{ urls: [], result: { name: "github", authorized: true } },
		];
		let index = 0;
		const client: McpHubCommandClient = {
			command: async (command, payload) => {
				calls.push({ command, payload: payload ?? {} });
				if (command === "mcp.oauth.start")
					return { ok: true, payload: { loginId: payload?.loginId } };
				if (command === "mcp.oauth.next") {
					return { ok: true, payload: snapshots[index++] ?? { urls: [] } };
				}
				return { ok: true, payload: { cancelled: true } };
			},
		};
		const authorize = createHubMcpAuthorize(client);
		const opened: string[] = [];
		await authorize({
			name: "github",
			loginId: "mcp_oauth_1",
			openUrl: (url) => {
				opened.push(url);
			},
			signal: new AbortController().signal,
		});
		expect(opened).toEqual(["https://example.com/oauth"]);
		expect(calls.map((call) => call.command)).toEqual([
			"mcp.oauth.start",
			"mcp.oauth.next",
			"mcp.oauth.next",
		]);
		expect(calls[0]?.payload).toEqual({ name: "github", loginId: "mcp_oauth_1" });
	});

	it("cancels the hub login with the abort reason", async () => {
		const calls: Array<{ command: string; payload: Record<string, unknown> }> = [];
		const controller = new AbortController();
		const client: McpHubCommandClient = {
			command: async (command, payload) => {
				calls.push({ command, payload: payload ?? {} });
				if (command === "mcp.oauth.start")
					return { ok: true, payload: { loginId: payload?.loginId } };
				if (command === "mcp.oauth.next") {
					return await new Promise((resolve) => {
						controller.signal.addEventListener(
							"abort",
							() =>
								resolve({
									ok: true,
									payload: {
										urls: [],
										error: { code: "mcp_oauth_cancelled", message: "cancelled" },
									},
								}),
							{ once: true },
						);
					});
				}
				return { ok: true, payload: { cancelled: true } };
			},
		};
		const authorize = createHubMcpAuthorize(client);
		const run = authorize({
			name: "github",
			loginId: "mcp_oauth_2",
			openUrl: () => undefined,
			signal: controller.signal,
		});
		// Let the start command settle and the `next` long-poll begin.
		await new Promise((resolve) => setTimeout(resolve, 0));
		controller.abort("user");
		await run;
		const cancelCall = calls.find((call) => call.command === "mcp.oauth.cancel");
		expect(cancelCall?.payload).toEqual({ loginId: "mcp_oauth_2", reason: "user" });
	});
});
