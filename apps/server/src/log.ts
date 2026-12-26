import pino from "pino";

/** Pino logger type shared across the server modules. */
export type Logger = pino.Logger;

const REDACT_PATHS = [
	"req.headers.authorization",
	"req.headers.cookie",
	'res.headers["set-cookie"]',
	"password",
	"*.password",
	"token",
	"*.token",
	"tokenHash",
	"*.tokenHash",
	"sessionSecret",
	"*.sessionSecret",
];

/** Creates the server logger. Sensitive fields (passwords, tokens, cookies) are redacted. */
export function createLogger(level = "info"): Logger {
	return pino({
		level,
		redact: { paths: REDACT_PATHS, censor: "[redacted]" },
	});
}
