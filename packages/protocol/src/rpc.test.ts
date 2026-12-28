import { describe, expect, expectTypeOf, it } from "vitest";
import { MAX_USER_IMAGE_LENGTH, MAX_USER_IMAGES } from "./domain.js";
import { ERROR_CODES, ProtocolError } from "./errors.js";
import {
	AGENT_RPC,
	type AgentRpcMethod,
	type AgentRpcParams,
	type AgentRpcResult,
	type AgentRpcSpec,
	BROWSER_ALLOWED_METHODS,
	type RpcMode,
	validateRpcParams,
	validateRpcResult,
} from "./rpc.js";
import { localPullProgressFixture, rpcFixtures } from "./test/fixtures.js";

function protocolErrorFrom(fn: () => unknown): ProtocolError {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected function to throw ProtocolError");
}

const rpcEntries = Object.entries(AGENT_RPC) as Array<[AgentRpcMethod, AgentRpcSpec]>;

describe("rpc registry", () => {
	it("exposes every registered method as a browser-allowed method", () => {
		expect([...BROWSER_ALLOWED_METHODS]).toEqual(Object.keys(AGENT_RPC));
	});

	it("has a fixture for every registered method", () => {
		expect(Object.keys(rpcFixtures).sort()).toEqual(Object.keys(AGENT_RPC).sort());
	});

	it.each(rpcEntries)("validates the %s params fixture", (method) => {
		const fixture = rpcFixtures[method];
		expect(validateRpcParams(method, fixture.params)).toEqual(fixture.params);
	});

	it.each(rpcEntries)("validates the %s result fixture", (method) => {
		const fixture = rpcFixtures[method];
		expect(validateRpcResult(method, fixture.result)).toEqual(fixture.result);
	});

	it("marks sessions.send as a dispatch without a timeout", () => {
		expect(AGENT_RPC["sessions.send"].mode).toBe("dispatch");
		expect("timeoutMs" in AGENT_RPC["sessions.send"]).toBe(false);
	});

	it("gives every request method a positive timeout", () => {
		for (const [method, spec] of rpcEntries) {
			if (spec.mode === "request") {
				expect(typeof spec.timeoutMs, method).toBe("number");
				expect(spec.timeoutMs ?? 0, method).toBeGreaterThan(0);
			} else {
				expect(spec.timeoutMs, method).toBeUndefined();
			}
		}
	});

	it("infers params and result types per method", () => {
		expectTypeOf<AgentRpcParams<"sessions.get">>().toEqualTypeOf<{ sessionId: string }>();
		expectTypeOf<AgentRpcResult<"sessions.create">>().toEqualTypeOf<{
			sessionId: string;
			pluginIssues?: { plugin: string; reason: string }[];
		}>();
		expectTypeOf<AgentRpcResult<"sessions.send">>().toEqualTypeOf<{ accepted: true }>();
		expectTypeOf<AgentRpcSpec["mode"]>().toEqualTypeOf<RpcMode>();
		expectTypeOf(AGENT_RPC["hub.status"].mode).toEqualTypeOf<"request">();
	});
});

describe("rpc validation", () => {
	it("rejects unknown methods", () => {
		const paramsError = protocolErrorFrom(() => validateRpcParams("nope" as AgentRpcMethod, {}));
		expect(paramsError.code).toBe(ERROR_CODES.unknown_method);
		expect(paramsError.name).toBe("ProtocolError");
		const resultError = protocolErrorFrom(() => validateRpcResult("nope" as AgentRpcMethod, {}));
		expect(resultError.code).toBe(ERROR_CODES.unknown_method);
	});

	it("rejects invalid params with invalid_params", () => {
		const missing = protocolErrorFrom(() => validateRpcParams("sessions.get", {}));
		expect(missing.code).toBe(ERROR_CODES.invalid_params);
		expect(missing.message).toContain("sessionId");

		const cases: Array<[AgentRpcMethod, unknown]> = [
			["sessions.list", { limit: 0 }],
			["sessions.list", { limit: 201 }],
			["sessions.list", { limit: 1.5 }],
			["sessions.search", { query: "" }],
			["sessions.search", { query: "x".repeat(501) }],
			["sessions.search", { query: "x", limit: 0 }],
			["sessions.search", { query: "x", limit: 51 }],
			["sessions.search", { query: "x", limit: 1.5 }],
			["sessions.search", {}],
			["sessions.send", { sessionId: "s_1", prompt: "", mode: "act" }],
			["sessions.create", { prompt: "x", mode: "chat", providerId: "p", modelId: "m" }],
			["sessions.updateMetadata", { sessionId: "s_1", metadata: "nope" }],
			["sessions.setCompaction", { sessionId: "s_1", strategy: "turbo" }],
			["sessions.context", { sessionId: "" }],
			["providers.models", { providerId: "" }],
			["hub.status", null],
			["sessions.abort", "s_1"],
		];
		for (const [method, params] of cases) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}
	});

	it("rejects invalid results with rpc_failed", () => {
		const cases: Array<[AgentRpcMethod, unknown]> = [
			["sessions.get", { session: "not-a-session" }],
			["sessions.search", { hits: [{ sessionId: "s_1", snippet: "x" }] }],
			["sessions.messages", { messages: "nope" }],
			["sessions.send", { accepted: false }],
			["providers.catalog", { providers: [{ id: "anthropic" }] }],
			["hub.status", { healthy: "yes" }],
		];
		for (const [method, result] of cases) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("returns the parsed payload", () => {
		expect(validateRpcParams("sessions.list", { limit: 5 })).toEqual({ limit: 5 });
	});

	it("accepts a sessions.search query with optional limit and workspaceRoot", () => {
		expect(validateRpcParams("sessions.search", { query: "hello" })).toEqual({ query: "hello" });
		expect(
			validateRpcParams("sessions.search", {
				query: "hello",
				limit: 50,
				workspaceRoot: "/srv/repo",
			}),
		).toEqual({ query: "hello", limit: 50, workspaceRoot: "/srv/repo" });
	});

	it("accepts a delivery mode on sessions.send", () => {
		const base = { sessionId: "s_1", prompt: "go", mode: "act" };
		for (const delivery of ["queue", "steer"] as const) {
			expect(validateRpcParams("sessions.send", { ...base, delivery })).toEqual({
				...base,
				delivery,
			});
		}
		const invalid = protocolErrorFrom(() =>
			validateRpcParams("sessions.send", { ...base, delivery: "now" }),
		);
		expect(invalid.code).toBe(ERROR_CODES.invalid_params);
	});

	it("validates pending-prompt RPC params", () => {
		expect(validateRpcParams("sessions.pendingPrompts", { sessionId: "s_1" })).toEqual({
			sessionId: "s_1",
		});
		expect(validateRpcParams("sessions.steerPendingPrompt", { sessionId: "s_1" })).toEqual({
			sessionId: "s_1",
		});
		expect(
			validateRpcParams("sessions.steerPendingPrompt", { sessionId: "s_1", promptId: "pp_1" }),
		).toEqual({ sessionId: "s_1", promptId: "pp_1" });
		expect(
			validateRpcParams("sessions.updatePendingPrompt", {
				sessionId: "s_1",
				promptId: "pp_1",
				prompt: "edited",
				mode: "plan",
				delivery: "steer",
			}),
		).toEqual({
			sessionId: "s_1",
			promptId: "pp_1",
			prompt: "edited",
			mode: "plan",
			delivery: "steer",
		});
		expect(
			validateRpcParams("sessions.removePendingPrompt", { sessionId: "s_1", promptId: "pp_1" }),
		).toEqual({ sessionId: "s_1", promptId: "pp_1" });

		const invalid: Array<[AgentRpcMethod, unknown]> = [
			["sessions.pendingPrompts", { sessionId: "" }],
			["sessions.steerPendingPrompt", { sessionId: "s_1", promptId: "" }],
			["sessions.updatePendingPrompt", { sessionId: "s_1", promptId: "pp_1", prompt: "" }],
			["sessions.updatePendingPrompt", { sessionId: "s_1", promptId: "pp_1", delivery: "now" }],
			["sessions.updatePendingPrompt", { sessionId: "s_1", promptId: "pp_1", mode: "chat" }],
			["sessions.removePendingPrompt", { sessionId: "s_1" }],
		];
		for (const [method, params] of invalid) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}
	});

	it("validates pending-prompt RPC results", () => {
		const prompts = [{ promptId: "pp_1", prompt: "queued", delivery: "queue" }];
		for (const method of [
			"sessions.pendingPrompts",
			"sessions.steerPendingPrompt",
			"sessions.updatePendingPrompt",
			"sessions.removePendingPrompt",
		] as const) {
			expect(validateRpcResult(method, { prompts })).toEqual({ prompts });
			const error = protocolErrorFrom(() =>
				validateRpcResult(method, { prompts: [{ prompt: "x" }] }),
			);
			expect(error.code, method).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("accepts an optional autoApproveTools policy on sessions.send", () => {
		const base = { sessionId: "s_1", prompt: "go", mode: "act" };
		expect(validateRpcParams("sessions.send", base)).toEqual(base);
		expect(validateRpcParams("sessions.send", { ...base, autoApproveTools: true })).toEqual({
			...base,
			autoApproveTools: true,
		});
		expect(validateRpcParams("sessions.send", { ...base, autoApproveTools: false })).toEqual({
			...base,
			autoApproveTools: false,
		});
		const invalid = protocolErrorFrom(() =>
			validateRpcParams("sessions.send", { ...base, autoApproveTools: "yes" }),
		);
		expect(invalid.code).toBe(ERROR_CODES.invalid_params);
	});

	it("accepts bounded image data URLs on sessions.create and sessions.send", () => {
		const image = "data:image/png;base64,AAAA";
		const create = {
			prompt: "look at this",
			mode: "act",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
		};
		expect(validateRpcParams("sessions.create", { ...create, userImages: [image] })).toEqual({
			...create,
			userImages: [image],
		});
		const send = { sessionId: "s_1", prompt: "go", mode: "act" };
		expect(validateRpcParams("sessions.send", { ...send, userImages: [image] })).toEqual({
			...send,
			userImages: [image],
		});
		// jpeg/webp/gif are accepted too.
		for (const type of ["jpeg", "webp", "gif"]) {
			const dataUrl = `data:image/${type};base64,AAAA`;
			expect(validateRpcParams("sessions.send", { ...send, userImages: [dataUrl] })).toEqual({
				...send,
				userImages: [dataUrl],
			});
		}
	});

	it("rejects invalid, too many, or oversize user images", () => {
		const send = { sessionId: "s_1", prompt: "go", mode: "act" };
		const create = {
			prompt: "look",
			mode: "act",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
		};
		const tooMany = Array.from({ length: MAX_USER_IMAGES + 1 }, () => "data:image/png;base64,AAAA");
		const oversize = `data:image/png;base64,${"A".repeat(MAX_USER_IMAGE_LENGTH)}`;
		const cases: Array<[AgentRpcMethod, unknown]> = [
			["sessions.send", { ...send, userImages: ["not-a-data-url"] }],
			["sessions.send", { ...send, userImages: ["data:text/plain;base64,AAAA"] }],
			["sessions.send", { ...send, userImages: ["data:image/svg+xml;base64,AAAA"] }],
			["sessions.send", { ...send, userImages: tooMany }],
			["sessions.send", { ...send, userImages: [oversize] }],
			["sessions.create", { ...create, userImages: ["https://example.com/a.png"] }],
			["sessions.create", { ...create, userImages: tooMany }],
			["sessions.create", { ...create, userImages: [oversize] }],
		];
		for (const [method, params] of cases) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${String(params).slice(0, 80)}`).toBe(
				ERROR_CODES.invalid_params,
			);
		}
	});

	it("validates session fork and update params", () => {
		expect(validateRpcParams("sessions.fork", { sessionId: "s_1" })).toEqual({ sessionId: "s_1" });
		expect(validateRpcParams("sessions.fork", { sessionId: "s_1", upToMessageId: "m_2" })).toEqual({
			sessionId: "s_1",
			upToMessageId: "m_2",
		});
		expect(validateRpcResult("sessions.fork", { sessionId: "s_fork" })).toEqual({
			sessionId: "s_fork",
		});

		expect(validateRpcParams("sessions.update", { sessionId: "s_1" })).toEqual({
			sessionId: "s_1",
		});
		const update = {
			sessionId: "s_1",
			title: "Renamed",
			prompt: "Fix the failing test",
			metadata: { tag: "triage" },
		};
		expect(validateRpcParams("sessions.update", update)).toEqual(update);
		expect(
			validateRpcParams("sessions.update", {
				sessionId: "s_1",
				title: null,
				prompt: null,
				metadata: null,
			}),
		).toEqual({ sessionId: "s_1", title: null, prompt: null, metadata: null });
		expect(validateRpcResult("sessions.update", { ok: true })).toEqual({ ok: true });

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["sessions.fork", {}],
			["sessions.fork", { sessionId: "" }],
			["sessions.fork", { sessionId: "s_1", upToMessageId: "" }],
			["sessions.update", {}],
			["sessions.update", { sessionId: "" }],
			["sessions.update", { sessionId: "s_1", title: 5 }],
			["sessions.update", { sessionId: "s_1", prompt: 5 }],
			["sessions.update", { sessionId: "s_1", metadata: "nope" }],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["sessions.fork", {}],
			["sessions.fork", { sessionId: "" }],
			["sessions.update", { ok: false }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates checkpoint compare and restore params", () => {
		const compare = { sessionId: "s_1", runCount: 3 };
		expect(validateRpcParams("sessions.compareCheckpoint", compare)).toEqual(compare);
		const restore = {
			sessionId: "s_1",
			runCount: 3,
			restore: { messages: true, workspace: false },
		};
		expect(validateRpcParams("sessions.restoreCheckpoint", restore)).toEqual(restore);
		expect(
			validateRpcParams("sessions.restoreCheckpoint", {
				sessionId: "s_1",
				runCount: 1,
				restore: {},
			}),
		).toEqual({ sessionId: "s_1", runCount: 1, restore: {} });

		const invalid: Array<[AgentRpcMethod, unknown]> = [
			["sessions.compareCheckpoint", { sessionId: "s_1", runCount: 0 }],
			["sessions.compareCheckpoint", { sessionId: "s_1", runCount: 1.5 }],
			["sessions.compareCheckpoint", { sessionId: "", runCount: 1 }],
			["sessions.compareCheckpoint", { sessionId: "s_1", runCount: "2" }],
			["sessions.restoreCheckpoint", { sessionId: "s_1", runCount: 1 }],
			["sessions.restoreCheckpoint", { sessionId: "s_1", runCount: 1, restore: "files" }],
			["sessions.restoreCheckpoint", { sessionId: "s_1", runCount: 0, restore: {} }],
			[
				"sessions.restoreCheckpoint",
				{ sessionId: "s_1", runCount: 1, restore: { messages: "yes" } },
			],
		];
		for (const [method, params] of invalid) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}
	});

	it("validates checkpoint compare and restore results", () => {
		const compare = {
			checkpoint: { runCount: 1, createdAt: 1_700_000_000_000, kind: "stash" },
			cwd: "/srv/repo",
			diffs: [{ filePath: "a.ts", leftContent: "", rightContent: "x" }],
			truncated: true,
		};
		expect(validateRpcResult("sessions.compareCheckpoint", compare)).toEqual(compare);
		expect(validateRpcResult("sessions.restoreCheckpoint", { restored: false })).toEqual({
			restored: false,
		});

		const invalid: Array<[AgentRpcMethod, unknown]> = [
			["sessions.compareCheckpoint", { ...compare, truncated: "no" }],
			["sessions.compareCheckpoint", { ...compare, checkpoint: { runCount: 1 } }],
			["sessions.compareCheckpoint", { ...compare, diffs: [{ filePath: "a.ts" }] }],
			["sessions.restoreCheckpoint", { restored: "yes" }],
			["sessions.restoreCheckpoint", { restored: true, sessionId: 2 }],
			["sessions.restoreCheckpoint", { restored: true, messages: "nope" }],
		];
		for (const [method, result] of invalid) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates settings list, toggle and create params", () => {
		const snapshot = rpcFixtures["settings.list"].result.snapshot;
		expect(validateRpcParams("settings.list", {})).toEqual({});
		expect(validateRpcParams("settings.list", { workspaceRoot: "/srv/repo" })).toEqual({
			workspaceRoot: "/srv/repo",
		});

		const toggle = { type: "skills", id: "skill-1", enabled: true };
		expect(validateRpcParams("settings.toggle", toggle)).toEqual(toggle);
		expect(
			validateRpcParams("settings.toggle", {
				workspaceRoot: "/srv/repo",
				type: "mcp",
				path: "/srv/mcp/filesystem.json",
				enabled: false,
			}),
		).toEqual({
			workspaceRoot: "/srv/repo",
			type: "mcp",
			path: "/srv/mcp/filesystem.json",
			enabled: false,
		});

		const create = {
			workspaceRoot: "/srv/repo",
			type: "skill",
			name: "Release notes",
			description: "Draft release notes",
			content: "Body",
		};
		expect(validateRpcParams("settings.create", create)).toEqual(create);

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["settings.list", { workspaceRoot: 5 }],
			["settings.toggle", {}],
			["settings.toggle", { type: "rules", enabled: "yes" }],
			["settings.toggle", { type: "unknown" }],
			["settings.create", { workspaceRoot: "/srv/repo", type: "rule" }],
			["settings.create", { workspaceRoot: "", type: "rule", name: "x" }],
			["settings.create", { workspaceRoot: "/srv/repo", type: "workflow", name: "x" }],
			["settings.create", { workspaceRoot: "/srv/repo", type: "rule", name: "" }],
			[
				"settings.create",
				{ workspaceRoot: "/srv/repo", type: "rule", name: "x", content: "y".repeat(200_001) },
			],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		expect(validateRpcResult("settings.list", { snapshot })).toEqual({ snapshot });
		expect(validateRpcResult("settings.toggle", rpcFixtures["settings.toggle"].result)).toEqual(
			rpcFixtures["settings.toggle"].result,
		);
		expect(validateRpcResult("settings.create", { path: "/srv/repo/.clinerules/x.md" })).toEqual({
			path: "/srv/repo/.clinerules/x.md",
		});

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["settings.list", { snapshot: { rules: [] } }],
			["settings.toggle", { snapshot, changedTypes: ["bogus"] }],
			["settings.create", { path: 5 }],
			["settings.create", {}],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates MCP server management params", () => {
		expect(validateRpcParams("mcp.list", {})).toEqual({});
		const stdio = {
			server: {
				name: "filesystem",
				transport: {
					type: "stdio",
					command: "npx",
					args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
					env: { API_KEY: "secret" },
				},
				autoApprove: ["read_file"],
			},
		};
		expect(validateRpcParams("mcp.upsert", stdio)).toEqual(stdio);
		const remote = {
			server: {
				name: "github",
				transport: {
					type: "streamableHttp",
					url: "https://api.githubcopilot.com/mcp/",
					headers: { Authorization: "Bearer token" },
				},
			},
		};
		expect(validateRpcParams("mcp.upsert", remote)).toEqual(remote);
		expect(validateRpcParams("mcp.setDisabled", { name: "filesystem", disabled: true })).toEqual({
			name: "filesystem",
			disabled: true,
		});
		expect(validateRpcParams("mcp.delete", { name: "filesystem" })).toEqual({ name: "filesystem" });
		expect(validateRpcParams("mcp.inspect", { name: "filesystem" })).toEqual({
			name: "filesystem",
		});
		expect(
			validateRpcParams("mcp.install", { args: ["filesystem", "--", "npx", "-y", "pkg"] }),
		).toEqual({ args: ["filesystem", "--", "npx", "-y", "pkg"] });
		expect(validateRpcParams("mcp.oauthStart", { name: "github" })).toEqual({ name: "github" });
		expect(validateRpcParams("mcp.oauthNext", { loginId: "mcp_oauth_1" })).toEqual({
			loginId: "mcp_oauth_1",
		});
		expect(validateRpcParams("mcp.oauthCancel", { loginId: "mcp_oauth_1" })).toEqual({
			loginId: "mcp_oauth_1",
		});

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			// missing / malformed transport fields
			["mcp.upsert", { server: { name: "x", transport: { command: "npx" } } }],
			["mcp.upsert", { server: { name: "x", transport: { type: "stdio" } } }],
			["mcp.upsert", { server: { name: "x", transport: { type: "stdio", command: "" } } }],
			["mcp.upsert", { server: { name: "x", transport: { type: "sse", command: "npx" } } }],
			["mcp.upsert", { server: { name: "x", transport: { type: "websocket", url: "ws://x" } } }],
			["mcp.upsert", { server: { name: "", transport: { type: "stdio", command: "npx" } } }],
			[
				"mcp.upsert",
				{ server: { name: "x", transport: { type: "stdio", command: "npx", env: { A: 1 } } } },
			],
			["mcp.upsert", {}],
			["mcp.setDisabled", { name: "filesystem" }],
			["mcp.setDisabled", { name: "filesystem", disabled: "yes" }],
			["mcp.delete", { name: "" }],
			["mcp.inspect", { name: "" }],
			["mcp.install", { args: [] }],
			["mcp.install", { args: ["ok", 5] }],
			["mcp.install", { args: Array.from({ length: 65 }, () => "x") }],
			["mcp.oauthStart", { name: "" }],
			["mcp.oauthNext", { loginId: "" }],
			["mcp.oauthCancel", {}],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}
	});

	it("validates MCP server management results", () => {
		const view = rpcFixtures["mcp.list"].result.servers[0];
		expect(validateRpcResult("mcp.list", { servers: [view] })).toEqual({ servers: [view] });
		expect(
			validateRpcResult("mcp.list", { servers: [], settingsPath: "/tmp/settings.json" }),
		).toEqual({ servers: [], settingsPath: "/tmp/settings.json" });
		expect(validateRpcResult("mcp.setDisabled", { servers: [] })).toEqual({ servers: [] });
		expect(validateRpcResult("mcp.inspect", { inspection: { name: "filesystem" } })).toEqual({
			inspection: { name: "filesystem" },
		});
		expect(
			validateRpcResult("mcp.install", {
				name: "filesystem",
				transport: { type: "stdio", command: "npx" },
				warnings: ["placeholder"],
			}),
		).toEqual({
			name: "filesystem",
			transport: { type: "stdio", command: "npx" },
			warnings: ["placeholder"],
		});
		expect(validateRpcResult("mcp.oauthNext", { snapshot: { urls: [] }, done: false })).toEqual({
			snapshot: { urls: [] },
			done: false,
		});
		expect(validateRpcResult("mcp.oauthCancel", { cancelled: true })).toEqual({ cancelled: true });

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["mcp.list", { servers: [{ name: "x", disabled: false }] }],
			[
				"mcp.list",
				{
					servers: [
						{ name: "x", disabled: false, transport: { type: "websocket", url: "ws://x" } },
					],
				},
			],
			[
				"mcp.list",
				{ servers: [{ name: "x", disabled: "no", transport: { type: "stdio", command: "npx" } }] },
			],
			["mcp.list", { servers: "nope" }],
			["mcp.upsert", { servers: "nope" }],
			["mcp.setDisabled", { servers: [{ name: "x" }] }],
			["mcp.install", { name: "x", transport: { type: "stdio", command: "npx" } }],
			["mcp.install", { name: "x", transport: { type: "stdio", command: "npx" }, warnings: [1] }],
			["mcp.oauthStart", { loginId: "" }],
			["mcp.oauthNext", { done: true }],
			["mcp.oauthCancel", { cancelled: "yes" }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates schedule create/update params (cron shape, absolute workspace)", () => {
		const input = {
			name: "Nightly triage",
			cronPattern: "0 9 * * MON-FRI",
			prompt: "Review open pull requests",
			workspaceRoot: "/srv/repo",
		};
		expect(validateRpcParams("schedules.create", { input })).toEqual({ input });
		expect(
			validateRpcParams("schedules.create", {
				input: { ...input, workspaceRoot: "C:\\srv\\repo", mode: "yolo" },
			}),
		).toEqual({ input: { ...input, workspaceRoot: "C:\\srv\\repo", mode: "yolo" } });
		expect(
			validateRpcParams("schedules.update", {
				scheduleId: "sched_1",
				input: { cronPattern: "*/5 * * * *", enabled: false },
			}),
		).toEqual({
			scheduleId: "sched_1",
			input: { cronPattern: "*/5 * * * *", enabled: false },
		});
		expect(validateRpcParams("schedules.list", {})).toEqual({});
		expect(
			validateRpcParams("schedules.setEnabled", { scheduleId: "sched_1", enabled: true }),
		).toEqual({ scheduleId: "sched_1", enabled: true });

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["schedules.create", { input: { ...input, name: "" } }],
			["schedules.create", { input: { ...input, name: "x".repeat(101) } }],
			["schedules.create", { input: { ...input, cronPattern: "* * * *" } }],
			["schedules.create", { input: { ...input, cronPattern: "0 0 0 * * *" } }],
			["schedules.create", { input: { ...input, cronPattern: "" } }],
			["schedules.create", { input: { ...input, prompt: "" } }],
			["schedules.create", { input: { ...input, workspaceRoot: "relative/repo" } }],
			["schedules.create", { input: { ...input, workspaceRoot: "" } }],
			["schedules.create", { input: { ...input, mode: "chat" } }],
			["schedules.create", {}],
			["schedules.update", { scheduleId: "sched_1", input: { cronPattern: "not a cron" } }],
			["schedules.update", { scheduleId: "sched_1", input: { workspaceRoot: "relative" } }],
			["schedules.update", { scheduleId: "", input: {} }],
			["schedules.get", { scheduleId: "" }],
			["schedules.delete", {}],
			["schedules.setEnabled", { scheduleId: "sched_1" }],
			["schedules.trigger", { scheduleId: "" }],
			["schedules.executions", { scheduleId: "sched_1", limit: 0 }],
			["schedules.stats", { scheduleId: "" }],
			["schedules.upcoming", { limit: 51 }],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		expect(validateRpcResult("schedules.delete", { deleted: true })).toEqual({ deleted: true });
		expect(validateRpcResult("schedules.stats", { stats: { totalRuns: 1 } })).toEqual({
			stats: { totalRuns: 1 },
		});
		expect(
			validateRpcResult("schedules.upcoming", {
				runs: [{ scheduleId: "sched_1", name: "Nightly triage", runAt: 1_700_000_000_000 }],
			}),
		).toEqual({
			runs: [{ scheduleId: "sched_1", name: "Nightly triage", runAt: 1_700_000_000_000 }],
		});
		expect(
			validateRpcResult("schedules.executions", {
				executions: [{ scheduleId: "sched_1", status: "success" }],
			}),
		).toEqual({ executions: [{ scheduleId: "sched_1", status: "success" }] });

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["schedules.list", { schedules: [{ scheduleId: "sched_1" }] }],
			["schedules.create", { schedule: { scheduleId: "sched_1" } }],
			["schedules.delete", { deleted: "yes" }],
			["schedules.trigger", { execution: { status: "success" } }],
			["schedules.executions", { executions: [{ scheduleId: "sched_1" }] }],
			["schedules.upcoming", { runs: [{ scheduleId: "sched_1", name: "x" }] }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates connector channel listing, configure, delete, start and stop RPCs", () => {
		expect(validateRpcParams("connectors.channels", {})).toEqual({});
		const channels = rpcFixtures["connectors.channels"].result.channels;
		expect(validateRpcResult("connectors.channels", { channels })).toEqual({ channels });

		const configure = { channel: "telegram", config: { botToken: "123:secret" } };
		expect(validateRpcParams("connectors.configure", configure)).toEqual(configure);
		expect(validateRpcParams("connectors.delete", { channel: "telegram" })).toEqual({
			channel: "telegram",
		});
		expect(validateRpcParams("connectors.start", { channel: "telegram" })).toEqual({
			channel: "telegram",
		});
		expect(validateRpcParams("connectors.stop", { channel: "telegram" })).toEqual({
			channel: "telegram",
		});

		const startResult = rpcFixtures["connectors.start"].result;
		expect(validateRpcResult("connectors.start", startResult)).toEqual(startResult);
		expect(validateRpcResult("connectors.stop", { channels: [] })).toEqual({ channels: [] });

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["connectors.configure", { channel: "telegram" }],
			["connectors.configure", { channel: "", config: {} }],
			["connectors.configure", { channel: "telegram", config: { botToken: 5 } }],
			["connectors.configure", { channel: "telegram", config: "nope" }],
			["connectors.delete", {}],
			["connectors.delete", { channel: "" }],
			["connectors.start", {}],
			["connectors.start", { channel: "" }],
			["connectors.stop", { channel: "" }],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["connectors.channels", { channels: [{ channel: "telegram" }] }],
			[
				"connectors.channels",
				{
					channels: [
						{
							channel: "telegram",
							configured: true,
							running: false,
							status: "booting",
							fields: [],
						},
					],
				},
			],
			[
				"connectors.configure",
				{
					channels: [
						{
							channel: "telegram",
							configured: true,
							running: false,
							fields: [{ key: "botToken", required: true, secret: "yes" }],
						},
					],
				},
			],
			["connectors.start", { result: { ok: "yes", channel: "telegram" }, channels: [] }],
			["connectors.stop", { channels: "nope" }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates provider configuration and account RPCs", () => {
		const detail = rpcFixtures["providers.detail"].result;
		expect(validateRpcResult("providers.detail", detail)).toEqual(detail);
		expect(validateRpcParams("providers.detail", { providerId: "anthropic" })).toEqual({
			providerId: "anthropic",
		});

		const save = {
			providerId: "anthropic",
			settings: { apiKey: "sk-ant-example", baseUrl: "https://api.anthropic.com" },
		};
		expect(validateRpcParams("providers.saveSettings", save)).toEqual(save);
		expect(validateRpcResult("providers.saveSettings", { saved: true, enabled: true })).toEqual({
			saved: true,
			enabled: true,
		});
		expect(validateRpcParams("providers.add", { providerId: "openrouter" })).toEqual({
			providerId: "openrouter",
		});
		expect(
			validateRpcResult("providers.add", { providerId: "openrouter", modelsCount: 0 }),
		).toEqual({ providerId: "openrouter", modelsCount: 0 });
		const updateModels = { providerId: "anthropic", models: ["claude-sonnet-4-5"] };
		expect(validateRpcParams("providers.updateModels", updateModels)).toEqual(updateModels);
		expect(
			validateRpcResult("providers.updateModels", { providerId: "anthropic", modelsCount: 1 }),
		).toEqual({ providerId: "anthropic", modelsCount: 1 });

		const recommended = rpcFixtures["providers.recommended"].result;
		expect(validateRpcResult("providers.recommended", recommended)).toEqual(recommended);
		const account = rpcFixtures["account.current"].result;
		expect(validateRpcResult("account.current", account)).toEqual(account);
		expect(validateRpcResult("account.current", { account: { authenticated: false } })).toEqual({
			account: { authenticated: false },
		});

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["providers.detail", {}],
			["providers.detail", { providerId: "" }],
			["providers.saveSettings", { providerId: "anthropic" }],
			["providers.saveSettings", { providerId: "", settings: {} }],
			["providers.saveSettings", { providerId: "anthropic", settings: "nope" }],
			["providers.add", { providerId: "" }],
			["providers.updateModels", { providerId: "anthropic" }],
			["providers.updateModels", { providerId: "anthropic", models: [""] }],
			["providers.updateModels", { providerId: "anthropic", models: ["m", 5] }],
			["providers.recommended", null],
			["account.current", null],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["providers.detail", { provider: { providerId: "anthropic" } }],
			["providers.detail", { provider: { ...detail.provider, fields: [{ key: "apiKey" }] } }],
			["providers.saveSettings", { saved: "yes", enabled: true }],
			["providers.add", { providerId: "x", modelsCount: -1 }],
			["providers.updateModels", { providerId: "x", modelsCount: 1.5 }],
			["providers.recommended", { recommended: { cline: [{ name: "missing id" }] } }],
			["account.current", { account: { email: "missing authenticated" } }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates local model status, pull, load, unload, delete and server RPCs", () => {
		expect(validateRpcParams("local.status", {})).toEqual({});
		expect(validateRpcParams("local.status", { runtime: "lmstudio" })).toEqual({
			runtime: "lmstudio",
		});
		const statusResult = rpcFixtures["local.status"].result;
		expect(validateRpcResult("local.status", statusResult)).toEqual(statusResult);
		expect(validateRpcResult("local.status", { status: { runtimes: [] } })).toEqual({
			status: { runtimes: [] },
		});

		const pullParams = { runtime: "ollama", model: "llama3.2:3b" };
		expect(validateRpcParams("local.pull", pullParams)).toEqual(pullParams);
		expect(validateRpcParams("local.pullProgress", pullParams)).toEqual(pullParams);
		expect(validateRpcResult("local.pull", { progress: localPullProgressFixture })).toEqual({
			progress: localPullProgressFixture,
		});
		expect(
			validateRpcResult("local.pullProgress", {
				progress: { runtime: "ollama", model: "llama3.2:3b", status: "done", percent: 100 },
			}),
		).toEqual({
			progress: { runtime: "ollama", model: "llama3.2:3b", status: "done", percent: 100 },
		});

		expect(validateRpcParams("local.cancelPull", pullParams)).toEqual(pullParams);
		expect(validateRpcParams("local.unload", pullParams)).toEqual(pullParams);
		expect(validateRpcParams("local.delete", pullParams)).toEqual(pullParams);
		expect(
			validateRpcParams("local.load", {
				runtime: "lmstudio",
				model: "qwen2.5-coder-7b",
				contextLength: 32_768,
			}),
		).toEqual({ runtime: "lmstudio", model: "qwen2.5-coder-7b", contextLength: 32_768 });
		expect(
			validateRpcParams("local.setServer", {
				runtime: "ollama",
				serverUrl: "http://localhost:11434",
				apiKey: "secret",
			}),
		).toEqual({
			runtime: "ollama",
			serverUrl: "http://localhost:11434",
			apiKey: "secret",
		});

		for (const method of [
			"local.cancelPull",
			"local.load",
			"local.unload",
			"local.delete",
			"local.setServer",
		] as const) {
			expect(validateRpcResult(method, { ok: true })).toEqual({ ok: true });
			expect(validateRpcResult(method, { ok: false, error: "unsupported" })).toEqual({
				ok: false,
				error: "unsupported",
			});
		}

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["local.status", { runtime: "llamacpp" }],
			["local.status", { runtime: "" }],
			["local.pull", { runtime: "ollama" }],
			["local.pull", { runtime: "ollama", model: "" }],
			["local.pull", { runtime: "other", model: "m" }],
			["local.pullProgress", { runtime: "ollama", model: "" }],
			["local.cancelPull", { runtime: "ollama" }],
			["local.load", { runtime: "ollama", model: "" }],
			["local.load", { runtime: "ollama", model: "m", contextLength: 0 }],
			["local.load", { runtime: "ollama", model: "m", contextLength: 1.5 }],
			["local.unload", { model: "m" }],
			["local.delete", { runtime: "lmstudio" }],
			["local.setServer", { runtime: "ollama", serverUrl: 5 }],
			["local.setServer", { runtime: "ollama", apiKey: 5 }],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["local.status", { status: { runtimes: [{ runtime: "ollama" }] } }],
			["local.status", { status: { runtimes: "nope" } }],
			["local.status", {}],
			["local.pull", { progress: { runtime: "ollama", model: "m", status: "starting" } }],
			["local.pull", { progress: "nope" }],
			[
				"local.pullProgress",
				{ progress: { runtime: "ollama", model: "m", status: "done", percent: 101 } },
			],
			["local.load", { ok: "yes" }],
			["local.unload", {}],
			["local.delete", { ok: true, error: 5 }],
			["local.setServer", { ok: "yes" }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("validates worktree RPC params and results", () => {
		expect(validateRpcParams("workspace.createWorktree", { workspaceRoot: "/srv/repo" })).toEqual({
			workspaceRoot: "/srv/repo",
		});
		expect(
			validateRpcParams("workspace.createWorktree", {
				workspaceRoot: "/srv/repo",
				name: "fix-login",
			}),
		).toEqual({ workspaceRoot: "/srv/repo", name: "fix-login" });
		expect(
			validateRpcResult("workspace.createWorktree", {
				path: "/home/dev/.cline/worktrees/fix-login",
			}),
		).toEqual({ path: "/home/dev/.cline/worktrees/fix-login" });
		expect(
			validateRpcResult("workspace.createWorktree", {
				path: "/home/dev/.cline/worktrees/fix-login",
				baseCommit: "abc1234",
			}),
		).toEqual({ path: "/home/dev/.cline/worktrees/fix-login", baseCommit: "abc1234" });

		expect(
			validateRpcParams("workspace.removeWorktree", {
				workspaceRoot: "/srv/repo",
				path: "/home/dev/.cline/worktrees/fix-login",
			}),
		).toEqual({
			workspaceRoot: "/srv/repo",
			path: "/home/dev/.cline/worktrees/fix-login",
		});
		expect(
			validateRpcParams("workspace.removeWorktree", {
				workspaceRoot: "/srv/repo",
				path: "/home/dev/.cline/worktrees/fix-login",
				force: true,
			}),
		).toEqual({
			workspaceRoot: "/srv/repo",
			path: "/home/dev/.cline/worktrees/fix-login",
			force: true,
		});
		expect(validateRpcResult("workspace.removeWorktree", { ok: true })).toEqual({ ok: true });

		const invalidParams: Array<[AgentRpcMethod, unknown]> = [
			["workspace.createWorktree", {}],
			["workspace.createWorktree", { workspaceRoot: "" }],
			["workspace.createWorktree", { workspaceRoot: "/srv/repo", name: 5 }],
			["workspace.removeWorktree", { workspaceRoot: "/srv/repo" }],
			["workspace.removeWorktree", { workspaceRoot: "/srv/repo", path: "" }],
			["workspace.removeWorktree", { workspaceRoot: "/srv/repo", path: "/x", force: "yes" }],
		];
		for (const [method, params] of invalidParams) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}

		const invalidResults: Array<[AgentRpcMethod, unknown]> = [
			["workspace.createWorktree", {}],
			["workspace.createWorktree", { path: 5 }],
			["workspace.removeWorktree", { ok: false }],
		];
		for (const [method, result] of invalidResults) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("accepts worktree flags on sessions.create params", () => {
		const base = { prompt: "go", mode: "act", providerId: "p", modelId: "m" };
		expect(validateRpcParams("sessions.create", { ...base, worktree: true })).toEqual({
			...base,
			worktree: true,
		});
		expect(
			validateRpcParams("sessions.create", { ...base, worktree: true, worktreeName: "fix" }),
		).toEqual({ ...base, worktree: true, worktreeName: "fix" });
		const invalid = protocolErrorFrom(() =>
			validateRpcParams("sessions.create", { ...base, worktree: "yes" }),
		);
		expect(invalid.code).toBe(ERROR_CODES.invalid_params);
	});
});
