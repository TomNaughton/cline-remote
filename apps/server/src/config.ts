import { fileURLToPath } from "node:url";
import { generatePassword } from "./auth/password.js";

export interface ServerConfig {
	port: number;
	host: string;
	dataDir: string;
	adminPassword: string;
	adminPasswordGenerated: boolean;
	/**
	 * Secret used to sign the `cr_session` cookie. May be `""` after {@link loadConfig};
	 * `buildServer` then resolves it from the `meta` table (generating and persisting one on
	 * first boot) and assigns the resolved value back onto the config object.
	 */
	sessionSecret: string;
	publicUrl?: string;
	cookieSecure: boolean;
	tls?: { certFile: string; keyFile: string };
	trustProxy: boolean;
	approvalTimeoutMs: number;
	logLevel: string;
	webDistDir: string;
}

type Env = Record<string, string | undefined>;

const DEFAULT_PORT = 8080;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_DATA_DIR = "./data";
const DEFAULT_APPROVAL_TIMEOUT_MS = 600_000;
const DEFAULT_LOG_LEVEL = "info";

function readString(env: Env, name: string): string | undefined {
	const raw = env[name];
	if (raw === undefined) return undefined;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function readFlag(env: Env, name: string): boolean {
	const raw = readString(env, name);
	if (raw === undefined) return false;
	return raw === "1" || raw.toLowerCase() === "true";
}

function readInt(
	env: Env,
	name: string,
	options: { defaultValue: number; min: number; max: number },
): number {
	const raw = readString(env, name);
	if (raw === undefined) return options.defaultValue;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < options.min || value > options.max) {
		throw new Error(
			`Invalid ${name}: expected an integer between ${options.min} and ${options.max} (got "${raw}")`,
		);
	}
	return value;
}

/**
 * Loads and validates the server configuration from environment variables.
 * Throws an `Error` naming the offending variable on invalid input.
 */
export function loadConfig(env: Env = process.env): ServerConfig {
	const isProduction = env.NODE_ENV === "production";

	const port = readInt(env, "PORT", { defaultValue: DEFAULT_PORT, min: 1, max: 65535 });
	const host = readString(env, "HOST") ?? DEFAULT_HOST;
	const dataDir = readString(env, "CLINE_REMOTE_DATA_DIR") ?? DEFAULT_DATA_DIR;

	let adminPassword = readString(env, "CLINE_REMOTE_ADMIN_PASSWORD");
	let adminPasswordGenerated = false;
	if (adminPassword === undefined) {
		if (isProduction) {
			throw new Error(
				"CLINE_REMOTE_ADMIN_PASSWORD must be set when NODE_ENV=production (the web UI password)",
			);
		}
		adminPassword = generatePassword();
		adminPasswordGenerated = true;
	}

	const publicUrl = readString(env, "CLINE_REMOTE_PUBLIC_URL")?.replace(/\/+$/, "");
	const cookieSecure =
		readFlag(env, "CLINE_REMOTE_COOKIE_SECURE") ||
		(publicUrl?.toLowerCase().startsWith("https://") ?? false);

	const certFile = readString(env, "CLINE_REMOTE_TLS_CERT");
	const keyFile = readString(env, "CLINE_REMOTE_TLS_KEY");
	if ((certFile === undefined) !== (keyFile === undefined)) {
		throw new Error(
			"CLINE_REMOTE_TLS_CERT and CLINE_REMOTE_TLS_KEY must be set together to enable TLS",
		);
	}
	const tls = certFile !== undefined && keyFile !== undefined ? { certFile, keyFile } : undefined;

	const approvalTimeoutMs = readInt(env, "CLINE_REMOTE_APPROVAL_TIMEOUT_MS", {
		defaultValue: DEFAULT_APPROVAL_TIMEOUT_MS,
		min: 1,
		max: Number.MAX_SAFE_INTEGER,
	});

	return {
		port,
		host,
		dataDir,
		adminPassword,
		adminPasswordGenerated,
		sessionSecret: readString(env, "CLINE_REMOTE_SESSION_SECRET") ?? "",
		publicUrl,
		cookieSecure,
		tls,
		trustProxy: readFlag(env, "CLINE_REMOTE_TRUST_PROXY"),
		approvalTimeoutMs,
		logLevel: readString(env, "CLINE_REMOTE_LOG_LEVEL") ?? DEFAULT_LOG_LEVEL,
		webDistDir:
			readString(env, "CLINE_REMOTE_WEB_DIST") ??
			fileURLToPath(new URL("../../web/dist", import.meta.url)),
	};
}
