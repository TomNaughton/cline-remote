import { readFileSync, statSync } from "node:fs";
import { hostname as osHostname } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { AGENT_LOG_LEVELS, type AgentLogLevel } from "./logger.js";

/**
 * Reads this package's version from `../package.json` (works from both `src/` under vitest and
 * `dist/` after `tsc`). Falls back to `"0.0.0"` when the file cannot be read.
 */
export function readAgentVersion(): string {
	try {
		const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
		const parsed: unknown = JSON.parse(raw);
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			"version" in parsed &&
			typeof (parsed as { version?: unknown }).version === "string"
		) {
			return (parsed as { version: string }).version;
		}
	} catch {
		// ignore — version is informational only
	}
	return "0.0.0";
}

export interface AgentReconnectConfig {
	minMs: number;
	maxMs: number;
}

export interface AgentConfig {
	/** Server URL normalized to `ws:`/`wss:` (input may be `http(s)://` or `ws(s)://`). */
	server: string;
	/** Pairing token (`crp_…`). */
	token: string;
	/** Display name; `--name` → `CLINE_REMOTE_NAME` → `os.hostname()`. */
	name?: string;
	/**
	 * All workspace directories this agent serves (`--workspace` may be repeated). The first one
	 * is the primary workspace, kept in {@link workspaceRoot}. Custom workspaces can additionally
	 * be selected per session from the web UI (validated as absolute existing directories).
	 */
	workspaces: string[];
	/** Primary workspace directory (alias of `workspaces[0]`). */
	workspaceRoot: string;
	/**
	 * Absolute Cline data dir (the directory holding `settings/`, `sessions/`, `db/` — usually
	 * `~/.cline/data`, which is also Cline's own default when `CLINE_DATA_DIR` is unset); also
	 * assigned to `process.env.CLINE_DATA_DIR` before hub spawn.
	 */
	dataDir?: string;
	/** Attach to an existing hub instead of discovering/spawning one. */
	hubOverride?: { url: string; authToken: string };
	/** Default true; `--no-spawn-hub` requires an already-running hub. */
	spawnHub: boolean;
	approvalTimeoutMs: number;
	reconnect: AgentReconnectConfig;
	/** `--insecure` → skip TLS certificate verification (dev only). */
	insecure: boolean;
	logLevel: AgentLogLevel;
}

/** Thrown for invalid CLI/env configuration; the CLI maps {@link exitCode} to process exit code 2. */
export class AgentConfigError extends Error {
	readonly exitCode = 2;

	constructor(message: string) {
		super(`${message}\nRun "cline-remote-agent --help" for usage.`);
		this.name = "AgentConfigError";
	}
}

/** Faked process environment hooks for {@link resolveAgentConfig} (optional for tests). */
export interface AgentConfigPlatform {
	hostname(): string;
	cwd(): string;
	/** Whether `path` exists and is a directory; defaults to a real filesystem check. */
	isDirectory?(path: string): boolean;
}

const DEFAULT_APPROVAL_TIMEOUT_MS = 600_000;
const DEFAULT_LOG_LEVEL: AgentLogLevel = "info";
const DEFAULT_RECONNECT = { minMs: 1_000, maxMs: 60_000 } as const;

const SERVER_PROTOCOLS: Record<string, "ws:" | "wss:"> = {
	"http:": "ws:",
	"https:": "wss:",
	"ws:": "ws:",
	"wss:": "wss:",
};

const HUB_PROTOCOLS = new Set(["ws:", "wss:", "http:", "https:"]);

const PARSE_OPTIONS = {
	server: { type: "string" },
	token: { type: "string" },
	name: { type: "string" },
	workspace: { type: "string", multiple: true },
	"data-dir": { type: "string" },
	"hub-url": { type: "string" },
	"hub-token": { type: "string" },
	"no-spawn-hub": { type: "boolean" },
	"approval-timeout-ms": { type: "string" },
	insecure: { type: "boolean" },
	"log-level": { type: "string" },
	help: { type: "boolean" },
	version: { type: "boolean" },
} as const;

function defaultIsDirectory(target: string): boolean {
	try {
		return statSync(target).isDirectory();
	} catch {
		return false;
	}
}

const DEFAULT_PLATFORM: Required<AgentConfigPlatform> = {
	hostname: osHostname,
	cwd: process.cwd,
	isDirectory: defaultIsDirectory,
};

function readEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const raw = env[name];
	if (raw === undefined) return undefined;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Normalizes a server URL to `ws:`/`wss:` and trims trailing slashes from the path.
 * Throws {@link AgentConfigError} when the URL is not parseable or uses another protocol.
 */
export function normalizeServerUrl(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new AgentConfigError(`Invalid --server URL: "${raw}"`);
	}
	const wsProtocol = SERVER_PROTOCOLS[url.protocol.toLowerCase()];
	if (!wsProtocol) {
		throw new AgentConfigError(
			`Invalid --server protocol "${url.protocol}" (expected http:, https:, ws: or wss:).`,
		);
	}
	const pathname = url.pathname.replace(/\/+$/, "");
	return `${wsProtocol}//${url.host}${pathname}`;
}

/**
 * Resolves and validates the agent configuration from CLI arguments and environment variables.
 *
 * Precedence is CLI flag → environment variable → default. Throws {@link AgentConfigError} for
 * missing/invalid required values. When a data dir is configured, `process.env.CLINE_DATA_DIR` is
 * assigned immediately so the hub daemon (spawned later as a child process) inherits it.
 */
export function resolveAgentConfig(
	argv: string[],
	env: NodeJS.ProcessEnv,
	platform: AgentConfigPlatform = DEFAULT_PLATFORM,
): AgentConfig {
	let values: Record<string, string | boolean | undefined>;
	try {
		const parsed = parseArgs({
			args: argv,
			options: PARSE_OPTIONS,
			allowPositionals: false,
			strict: true,
		});
		values = parsed.values as Record<string, string | boolean | undefined>;
	} catch (error) {
		throw new AgentConfigError(error instanceof Error ? error.message : String(error));
	}

	const readFlag = (name: string): string | undefined => {
		const raw = values[name];
		if (typeof raw !== "string") return undefined;
		const trimmed = raw.trim();
		return trimmed.length > 0 ? trimmed : undefined;
	};
	/** Reads a repeatable string flag (`multiple: true`), dropping blank entries. */
	const readFlagList = (name: string): string[] => {
		const raw = values[name];
		if (!Array.isArray(raw)) return [];
		const list: string[] = [];
		for (const item of raw) {
			if (typeof item !== "string") continue;
			const trimmed = item.trim();
			if (trimmed.length > 0) list.push(trimmed);
		}
		return list;
	};
	const readBoolean = (name: string): boolean => values[name] === true;
	const cwd = platform.cwd();
	const isDirectory = platform.isDirectory ?? defaultIsDirectory;

	const rawServer = readFlag("server") ?? readEnv(env, "CLINE_REMOTE_SERVER");
	if (rawServer === undefined) {
		throw new AgentConfigError("Missing --server (or CLINE_REMOTE_SERVER).");
	}
	const server = normalizeServerUrl(rawServer);

	const token = readFlag("token") ?? readEnv(env, "CLINE_REMOTE_TOKEN");
	if (token === undefined) {
		throw new AgentConfigError("Missing --token (or CLINE_REMOTE_TOKEN).");
	}
	if (!token.startsWith("crp_")) {
		throw new AgentConfigError('Invalid --token: pairing tokens start with "crp_".');
	}

	const name = readFlag("name") ?? readEnv(env, "CLINE_REMOTE_NAME") ?? platform.hostname();

	// Repeatable `--workspace` (first = primary); env/cwd are the single-workspace fallback.
	const rawWorkspaces = readFlagList("workspace");
	if (rawWorkspaces.length === 0) {
		const envWorkspace = readEnv(env, "CLINE_REMOTE_WORKSPACE");
		if (envWorkspace !== undefined) rawWorkspaces.push(envWorkspace);
	}
	const workspaces: string[] = [];
	for (const raw of rawWorkspaces) {
		const resolved = path.resolve(cwd, raw);
		if (!workspaces.includes(resolved)) workspaces.push(resolved);
	}
	if (workspaces.length === 0) workspaces.push(path.resolve(cwd, ""));
	const workspaceRoot = workspaces[0] as string;

	const hubUrl = readFlag("hub-url");
	const hubToken = readFlag("hub-token");
	if (hubUrl === undefined && hubToken !== undefined) {
		throw new AgentConfigError("--hub-token requires --hub-url.");
	}
	let hubOverride: AgentConfig["hubOverride"];
	if (hubUrl !== undefined) {
		let parsedHub: URL;
		try {
			parsedHub = new URL(hubUrl);
		} catch {
			throw new AgentConfigError(`Invalid --hub-url: "${hubUrl}"`);
		}
		if (!HUB_PROTOCOLS.has(parsedHub.protocol.toLowerCase())) {
			throw new AgentConfigError(
				`Invalid --hub-url protocol "${parsedHub.protocol}" (expected ws:, wss:, http: or https:).`,
			);
		}
		if (hubToken === undefined) {
			throw new AgentConfigError("--hub-url requires --hub-token.");
		}
		hubOverride = { url: hubUrl, authToken: hubToken };
	}

	if (hubOverride === undefined) {
		for (const workspace of workspaces) {
			if (!isDirectory(workspace)) {
				throw new AgentConfigError(`--workspace directory does not exist: ${workspace}`);
			}
		}
	}

	const rawDataDir = readFlag("data-dir") ?? readEnv(env, "CLINE_DATA_DIR");
	let dataDir: string | undefined;
	if (rawDataDir !== undefined) {
		dataDir = path.resolve(cwd, rawDataDir);
		// The hub daemon is spawned as a child process and inherits env, so this must be set
		// before the hub is ensured (step 07 assigns it again defensively before spawning).
		process.env.CLINE_DATA_DIR = dataDir;
	}

	const rawTimeout = readFlag("approval-timeout-ms");
	let approvalTimeoutMs = DEFAULT_APPROVAL_TIMEOUT_MS;
	if (rawTimeout !== undefined) {
		const parsedTimeout = Number(rawTimeout);
		if (!Number.isInteger(parsedTimeout) || parsedTimeout <= 0) {
			throw new AgentConfigError(
				`Invalid --approval-timeout-ms: expected a positive integer (got "${rawTimeout}").`,
			);
		}
		approvalTimeoutMs = parsedTimeout;
	}

	const rawLogLevel =
		readFlag("log-level") ?? readEnv(env, "CLINE_REMOTE_LOG_LEVEL") ?? DEFAULT_LOG_LEVEL;
	if (!(AGENT_LOG_LEVELS as readonly string[]).includes(rawLogLevel)) {
		throw new AgentConfigError(
			`Invalid log level "${rawLogLevel}" (expected one of: ${AGENT_LOG_LEVELS.join(", ")}).`,
		);
	}

	return {
		server,
		token,
		name,
		workspaces,
		workspaceRoot,
		dataDir,
		hubOverride,
		spawnHub: !readBoolean("no-spawn-hub"),
		approvalTimeoutMs,
		reconnect: { ...DEFAULT_RECONNECT },
		insecure: readBoolean("insecure"),
		logLevel: rawLogLevel as AgentLogLevel,
	};
}
