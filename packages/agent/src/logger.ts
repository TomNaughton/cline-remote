/** Log levels supported by the agent CLI (`--log-level`). */
export const AGENT_LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type AgentLogLevel = (typeof AGENT_LOG_LEVELS)[number];

export interface AgentLogger {
	debug(message: string, fields?: Record<string, unknown>): void;
	info(message: string, fields?: Record<string, unknown>): void;
	warn(message: string, fields?: Record<string, unknown>): void;
	error(message: string, fields?: Record<string, unknown>): void;
}

const LEVEL_RANK: Record<AgentLogLevel, number> = {
	debug: 10,
	info: 20,
	warn: 30,
	error: 40,
};

/**
 * Field names whose values must never reach the log output. The pairing token is a bearer
 * credential and prompts/messages may contain private data, so both are redacted defensively.
 */
const REDACTED_KEYS = new Set([
	"token",
	"authToken",
	"pairingToken",
	"password",
	"authorization",
	"prompt",
]);

export type AgentLogSink = (line: string) => void;

const defaultSink: AgentLogSink = (line) => {
	process.stderr.write(line);
};

function formatFields(fields: Record<string, unknown> | undefined): string {
	if (!fields) return "";
	try {
		const json = JSON.stringify(fields, (key, value) =>
			REDACTED_KEYS.has(key) ? "[redacted]" : value,
		);
		if (!json || json === "{}") return "";
		return ` ${json}`;
	} catch {
		return " [unserializable]";
	}
}

/**
 * Creates the agent logger: `ISO LEVEL [cline-remote-agent] message {json?}` lines written to
 * stderr. Levels below `level` are dropped; sensitive field names are redacted.
 */
export function createAgentLogger(
	level: AgentLogLevel = "info",
	sink: AgentLogSink = defaultSink,
): AgentLogger {
	const threshold = LEVEL_RANK[level];
	const write = (
		entryLevel: AgentLogLevel,
		message: string,
		fields?: Record<string, unknown>,
	): void => {
		if (LEVEL_RANK[entryLevel] < threshold) return;
		const line = `${new Date().toISOString()} ${entryLevel.toUpperCase()} [cline-remote-agent] ${message}${formatFields(fields)}\n`;
		sink(line);
	};
	return {
		debug: (message, fields) => write("debug", message, fields),
		info: (message, fields) => write("info", message, fields),
		warn: (message, fields) => write("warn", message, fields),
		error: (message, fields) => write("error", message, fields),
	};
}
