#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { AgentConfigError, readAgentVersion, resolveAgentConfig } from "./config.js";
import { AGENT_EXIT, AgentConnectionError } from "./connection.js";
import { runAgent } from "./index.js";

const USAGE = `cline-remote-agent — connect a Cline Hub on this machine to a cline-remote server

Usage:
  cline-remote-agent --server <url> --token <crp_...> [options]

Options:
  --server <url>              Relay URL, http(s):// or ws(s):// (env: CLINE_REMOTE_SERVER)
  --token <token>             Pairing token starting with crp_ (env: CLINE_REMOTE_TOKEN)
  --name <name>               Display name (env: CLINE_REMOTE_NAME, default: hostname)
  --workspace <dir>           Workspace root, repeatable to offer several (env: CLINE_REMOTE_WORKSPACE, default: cwd)
  --data-dir <dir>            Cline data dir, usually ~/.cline/data; sets CLINE_DATA_DIR (env: CLINE_DATA_DIR)
  --hub-url <url>             Attach to a specific Cline hub endpoint (requires --hub-token)
  --hub-token <token>         Auth token for --hub-url
  --no-spawn-hub              Do not spawn a hub; require an already running one
  --approval-timeout-ms <ms>  Tool approval timeout (default: 600000)
  --insecure                  Skip TLS certificate verification (development only)
  --log-level <level>         debug | info | warn | error (env: CLINE_REMOTE_LOG_LEVEL)
  --help                      Show this help
  --version                   Print the agent version

Exit codes:
  0 clean · 1 unexpected · 2 bad config · 3 protocol mismatch · 4 token revoked · 5 hub unavailable
`;

/** Reads a process exit code from an error (config/connection/hub errors carry `exitCode`). */
export function exitCodeForError(error: unknown): number {
	if (error instanceof AgentConfigError) return error.exitCode;
	if (error instanceof AgentConnectionError) return error.exitCode;
	if (error !== null && typeof error === "object" && "exitCode" in error) {
		const code = (error as { exitCode?: unknown }).exitCode;
		if (typeof code === "number" && Number.isInteger(code)) return code;
	}
	return AGENT_EXIT.unexpected;
}

/**
 * CLI entry: parses `--help`/`--version` first, resolves config (exit 2 on errors), runs the
 * agent until SIGINT/SIGTERM, and maps failures to the documented exit codes.
 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
	if (argv.includes("--help") || argv.includes("-h")) {
		process.stdout.write(USAGE);
		return AGENT_EXIT.clean;
	}
	if (argv.includes("--version")) {
		process.stdout.write(`${readAgentVersion()}\n`);
		return AGENT_EXIT.clean;
	}

	let config: ReturnType<typeof resolveAgentConfig>;
	try {
		config = resolveAgentConfig(argv, process.env);
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		return exitCodeForError(error);
	}

	const controller = new AbortController();
	const onSignal = (): void => controller.abort();
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		await runAgent(config, { signal: controller.signal });
		return AGENT_EXIT.clean;
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		return exitCodeForError(error);
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	}
}

function isMainModule(): boolean {
	const entry = process.argv[1];
	return entry !== undefined && import.meta.url === pathToFileURL(entry).href;
}

if (isMainModule()) {
	void main().then((code) => {
		process.exitCode = code;
	});
}
