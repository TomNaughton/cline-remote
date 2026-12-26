import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AgentConfigError,
	type AgentConfigPlatform,
	normalizeServerUrl,
	resolveAgentConfig,
} from "./config.js";

function fakePlatform(overrides: Partial<AgentConfigPlatform> = {}): AgentConfigPlatform {
	return {
		hostname: () => "test-host",
		cwd: () => path.join(tmpdir(), "cline-remote-cwd"),
		isDirectory: () => true,
		...overrides,
	};
}

const invalidCases: Array<{ label: string; argv: string[]; env?: Record<string, string> }> = [
	{ label: "missing server", argv: ["--token", "crp_x"] },
	{ label: "missing token", argv: ["--server", "http://localhost:8080"] },
	{
		label: "token without the crp_ prefix",
		argv: ["--server", "http://localhost:8080", "--token", "not-a-token"],
	},
	{ label: "unsupported server protocol", argv: ["--server", "ftp://host", "--token", "crp_x"] },
	{ label: "unparseable server URL", argv: ["--server", "not a url", "--token", "crp_x"] },
	{ label: "unknown flag", argv: ["--bogus"] },
	{
		label: "invalid log level",
		argv: ["--server", "http://localhost:8080", "--token", "crp_x", "--log-level", "trace"],
	},
	{
		label: "invalid approval timeout",
		argv: ["--server", "http://localhost:8080", "--token", "crp_x", "--approval-timeout-ms", "0"],
	},
	{
		label: "non-numeric approval timeout",
		argv: [
			"--server",
			"http://localhost:8080",
			"--token",
			"crp_x",
			"--approval-timeout-ms",
			"soon",
		],
	},
	{
		label: "hub token without hub url",
		argv: ["--server", "http://localhost:8080", "--token", "crp_x", "--hub-token", "hub-token"],
	},
	{
		label: "hub url without hub token",
		argv: [
			"--server",
			"http://localhost:8080",
			"--token",
			"crp_x",
			"--hub-url",
			"ws://127.0.0.1:4010/hub",
		],
	},
	{
		label: "unsupported hub url protocol",
		argv: [
			"--server",
			"http://localhost:8080",
			"--token",
			"crp_x",
			"--hub-url",
			"ftp://127.0.0.1/hub",
			"--hub-token",
			"t",
		],
	},
];

describe("normalizeServerUrl", () => {
	it("maps http(s) to ws(s) and preserves paths", () => {
		expect(normalizeServerUrl("http://localhost:8080")).toBe("ws://localhost:8080");
		expect(normalizeServerUrl("https://example.com/")).toBe("wss://example.com");
		expect(normalizeServerUrl("https://example.com/base/")).toBe("wss://example.com/base");
		expect(normalizeServerUrl("ws://host:1/ws")).toBe("ws://host:1/ws");
		expect(normalizeServerUrl("wss://host")).toBe("wss://host");
	});

	it("rejects unsupported protocols and junk", () => {
		expect(() => normalizeServerUrl("ftp://host")).toThrow(AgentConfigError);
		expect(() => normalizeServerUrl("not a url")).toThrow(AgentConfigError);
	});
});

describe("resolveAgentConfig", () => {
	let savedDataDir: string | undefined;

	beforeEach(() => {
		savedDataDir = process.env.CLINE_DATA_DIR;
		delete process.env.CLINE_DATA_DIR;
	});

	afterEach(() => {
		if (savedDataDir === undefined) delete process.env.CLINE_DATA_DIR;
		else process.env.CLINE_DATA_DIR = savedDataDir;
	});

	it.each(invalidCases)("rejects $label with AgentConfigError", ({ argv, env }) => {
		expect(() => resolveAgentConfig(argv, env ?? {}, fakePlatform())).toThrow(AgentConfigError);
	});

	it("exposes exit code 2 and a usage hint on AgentConfigError", () => {
		let caught: unknown;
		try {
			resolveAgentConfig([], {}, fakePlatform());
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(AgentConfigError);
		expect((caught as AgentConfigError).exitCode).toBe(2);
		expect((caught as AgentConfigError).message).toContain("--help");
	});

	it("resolves defaults from the platform", () => {
		const cwd = path.join(tmpdir(), "cline-remote-defaults");
		const config = resolveAgentConfig(
			["--server", "http://localhost:8080", "--token", "crp_abc"],
			{},
			fakePlatform({ cwd: () => cwd }),
		);
		expect(config.server).toBe("ws://localhost:8080");
		expect(config.token).toBe("crp_abc");
		expect(config.name).toBe("test-host");
		expect(config.workspaceRoot).toBe(cwd);
		expect(config.workspaces).toEqual([cwd]);
		expect(config.spawnHub).toBe(true);
		expect(config.approvalTimeoutMs).toBe(600_000);
		expect(config.reconnect).toEqual({ minMs: 1_000, maxMs: 60_000 });
		expect(config.insecure).toBe(false);
		expect(config.logLevel).toBe("info");
		expect(config.hubOverride).toBeUndefined();
		expect(config.dataDir).toBeUndefined();
	});

	it("prefers CLI flags over environment variables", () => {
		const config = resolveAgentConfig(
			[
				"--server",
				"https://flags.example.com",
				"--token",
				"crp_flags",
				"--name",
				"flag-name",
				"--log-level",
				"debug",
				"--approval-timeout-ms",
				"1500",
				"--insecure",
				"--no-spawn-hub",
			],
			{
				CLINE_REMOTE_SERVER: "http://env.example.com",
				CLINE_REMOTE_TOKEN: "crp_env",
				CLINE_REMOTE_NAME: "env-name",
				CLINE_REMOTE_LOG_LEVEL: "warn",
			},
			fakePlatform(),
		);
		expect(config.server).toBe("wss://flags.example.com");
		expect(config.token).toBe("crp_flags");
		expect(config.name).toBe("flag-name");
		expect(config.logLevel).toBe("debug");
		expect(config.approvalTimeoutMs).toBe(1_500);
		expect(config.insecure).toBe(true);
		expect(config.spawnHub).toBe(false);
	});

	it("falls back to environment variables", () => {
		const cwd = path.join(tmpdir(), "cline-remote-env");
		const config = resolveAgentConfig(
			[],
			{
				CLINE_REMOTE_SERVER: "https://env.example.com/",
				CLINE_REMOTE_TOKEN: "crp_env",
				CLINE_REMOTE_NAME: "env-box",
				CLINE_REMOTE_LOG_LEVEL: "warn",
				CLINE_REMOTE_WORKSPACE: "env-workspace",
			},
			fakePlatform({ cwd: () => cwd }),
		);
		expect(config.server).toBe("wss://env.example.com");
		expect(config.token).toBe("crp_env");
		expect(config.name).toBe("env-box");
		expect(config.logLevel).toBe("warn");
		expect(config.workspaceRoot).toBe(path.resolve(cwd, "env-workspace"));
	});

	it("accepts repeated --workspace flags with the first as the primary workspace", () => {
		const cwd = path.join(tmpdir(), "cline-remote-multi");
		const config = resolveAgentConfig(
			[
				"--server",
				"http://localhost:8080",
				"--token",
				"crp_x",
				"--workspace",
				"alpha",
				"--workspace",
				"beta",
				"--workspace",
				"alpha",
			],
			{},
			fakePlatform({ cwd: () => cwd }),
		);
		expect(config.workspaces).toEqual([path.resolve(cwd, "alpha"), path.resolve(cwd, "beta")]);
		expect(config.workspaceRoot).toBe(path.resolve(cwd, "alpha"));
	});

	it("rejects when any repeated --workspace directory is missing", () => {
		const cwd = path.join(tmpdir(), "cline-remote-multi-missing");
		expect(() =>
			resolveAgentConfig(
				[
					"--server",
					"http://localhost:8080",
					"--token",
					"crp_x",
					"--workspace",
					"present",
					"--workspace",
					"missing",
				],
				{},
				fakePlatform({
					cwd: () => cwd,
					isDirectory: (target: string) => !target.endsWith("missing"),
				}),
			),
		).toThrow(AgentConfigError);
	});

	it("rejects a missing --workspace directory unless a hub override is given", () => {
		expect(() =>
			resolveAgentConfig(
				["--server", "http://localhost:8080", "--token", "crp_x", "--workspace", "missing-dir"],
				{},
				fakePlatform({ isDirectory: () => false }),
			),
		).toThrow(AgentConfigError);

		const config = resolveAgentConfig(
			[
				"--server",
				"http://localhost:8080",
				"--token",
				"crp_x",
				"--workspace",
				"missing-dir",
				"--hub-url",
				"ws://127.0.0.1:4010/hub",
				"--hub-token",
				"hub-token",
			],
			{},
			fakePlatform({ isDirectory: () => false }),
		);
		expect(config.hubOverride).toEqual({ url: "ws://127.0.0.1:4010/hub", authToken: "hub-token" });
	});

	it("sets process.env.CLINE_DATA_DIR when a data dir is configured", () => {
		const cwd = path.join(tmpdir(), "cline-remote-data");
		const config = resolveAgentConfig(
			["--server", "http://localhost:8080", "--token", "crp_x", "--data-dir", "agent-data"],
			{},
			fakePlatform({ cwd: () => cwd }),
		);
		const expected = path.resolve(cwd, "agent-data");
		expect(config.dataDir).toBe(expected);
		expect(process.env.CLINE_DATA_DIR).toBe(expected);
	});

	it("uses CLINE_DATA_DIR from the environment as the data dir fallback", () => {
		const cwd = path.join(tmpdir(), "cline-remote-env-data");
		const envDataDir = path.join(tmpdir(), "cline-remote-env-dir");
		const config = resolveAgentConfig(
			["--server", "http://localhost:8080", "--token", "crp_x"],
			{ CLINE_DATA_DIR: envDataDir },
			fakePlatform({ cwd: () => cwd }),
		);
		expect(config.dataDir).toBe(envDataDir);
		expect(process.env.CLINE_DATA_DIR).toBe(envDataDir);
	});
});
