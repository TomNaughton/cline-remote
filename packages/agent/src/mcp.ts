import { randomUUID } from "node:crypto";
import type { HubMcpApi, NodeHubClient } from "@cline/core";
import {
	type McpServerInput,
	type McpServerOAuthView,
	type McpServerStatus,
	type McpServerTransportView,
	type McpServerView,
	ProtocolError,
} from "@cline-remote/protocol";

type McpServersResponse = Awaited<ReturnType<HubMcpApi["list"]>>;
type McpServerConfigView = McpServersResponse["servers"][number];
type McpServerConfigInput = Parameters<HubMcpApi["upsert"]>[0];
type McpServerInspection = Awaited<ReturnType<HubMcpApi["inspect"]>>;
type McpInstallResult = Awaited<ReturnType<HubMcpApi["install"]>>;

/** The subset of the hub MCP API the manager uses (injectable for tests). */
export type McpHubApi = Pick<
	HubMcpApi,
	"list" | "upsert" | "setDisabled" | "delete" | "ensureSettings" | "inspect" | "install"
>;

/** Minimal hub command surface used by the OAuth primitives (`mcp.oauth.*`). */
export interface McpHubCommandClient {
	command(
		command: "mcp.oauth.start" | "mcp.oauth.next" | "mcp.oauth.cancel",
		payload?: Record<string, unknown>,
		sessionId?: string,
		options?: { retryAfterDispatch?: boolean; timeoutMs?: number | null },
	): Promise<{
		ok: boolean;
		payload?: unknown;
		error?: { code?: string; message?: string };
	}>;
}

/** `mcp.oauth.next` snapshot shape (mirrors `HubMcpOAuthSnapshot` in `@cline/shared`). */
export interface McpOAuthSnapshot {
	urls: string[];
	result?: { name: string; authorized: true };
	error?: { code: string; message: string };
}

/** Options handed to the OAuth authorize driver. */
export interface McpAuthorizeOptions {
	name: string;
	/** Caller-chosen login id (stored with the attempt so `mcp.oauthNext` can poll it). */
	loginId: string;
	/** Called for every browser URL the hub surfaces (one per interaction). */
	openUrl: (url: string) => void | Promise<void>;
	signal: AbortSignal;
}

/** Runs the hub OAuth flow for one login; injectable so tests can fake the browser leg. */
export type McpAuthorize = (options: McpAuthorizeOptions) => Promise<unknown>;

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Default authorize implementation: drives the hub's `mcp.oauth.start` / `next` loop for the
 * given login id, forwarding every browser URL to `openUrl`. Aborting the signal cancels the
 * hub-side attempt (`user` / `disconnected`).
 */
export function createHubMcpAuthorize(client: McpHubCommandClient): McpAuthorize {
	const command = async (
		name: "mcp.oauth.start" | "mcp.oauth.next" | "mcp.oauth.cancel",
		payload: Record<string, unknown>,
	): Promise<unknown> => {
		const reply = await client.command(name, payload, undefined, { retryAfterDispatch: false });
		if (!reply.ok) {
			throw new Error(reply.error?.message ?? `Hub command failed: ${name}`);
		}
		return reply.payload;
	};
	return async ({ name, loginId, openUrl, signal }) => {
		const onAbort = (): void => {
			const reason = signal.reason === "disconnected" ? "disconnected" : "user";
			void command("mcp.oauth.cancel", { loginId, reason }).catch(() => undefined);
		};
		signal.addEventListener("abort", onAbort, { once: true });
		try {
			await command("mcp.oauth.start", { name, loginId });
			for (;;) {
				if (signal.aborted) throw new Error("OAuth login cancelled.");
				const snapshot = (await command("mcp.oauth.next", { loginId })) as
					| McpOAuthSnapshot
					| undefined;
				if (snapshot === undefined) continue;
				if (snapshot.error !== undefined) {
					if (snapshot.error.code === "mcp_oauth_cancelled") return;
					throw new Error(snapshot.error.message);
				}
				for (const url of snapshot.urls ?? []) {
					if (signal.aborted) break;
					await openUrl(url);
				}
				if (snapshot.result !== undefined) return;
			}
		} finally {
			signal.removeEventListener("abort", onAbort);
		}
	};
}

function readAutoApprove(metadata: Record<string, unknown> | undefined): string[] | undefined {
	const raw = metadata?.autoApprove;
	if (!Array.isArray(raw)) return undefined;
	return raw.filter((item): item is string => typeof item === "string");
}

function toOAuthView(oauth: McpServerConfigView["oauthStatus"]): McpServerOAuthView | undefined {
	if (oauth === undefined) return undefined;
	return {
		supported: oauth.supported,
		configured: oauth.configured,
		authorizationRequired: oauth.authorizationRequired,
		...(oauth.lastError !== undefined ? { lastError: oauth.lastError } : {}),
		...(oauth.lastAuthenticatedAt !== undefined
			? { lastAuthenticatedAt: oauth.lastAuthenticatedAt }
			: {}),
	};
}

function mapTransport(
	transportType: McpServerConfigView["transportType"],
	fields: {
		command?: string | undefined;
		args?: string[] | undefined;
		cwd?: string | undefined;
		env?: Record<string, string> | undefined;
		url?: string | undefined;
		headers?: Record<string, string> | undefined;
	},
): McpServerTransportView {
	if (transportType === "stdio") {
		const envKeys = fields.env !== undefined ? Object.keys(fields.env) : undefined;
		return {
			type: "stdio",
			command: fields.command ?? "",
			...(fields.args !== undefined && fields.args.length > 0 ? { args: [...fields.args] } : {}),
			...(fields.cwd !== undefined ? { cwd: fields.cwd } : {}),
			...(envKeys !== undefined && envKeys.length > 0 ? { envKeys } : {}),
		};
	}
	const headerKeys = fields.headers !== undefined ? Object.keys(fields.headers) : undefined;
	return {
		type: transportType,
		url: fields.url ?? "",
		...(headerKeys !== undefined && headerKeys.length > 0 ? { headerKeys } : {}),
	};
}

/**
 * Maps a hub `McpServerConfigView` to the web-facing `McpServerView`. Secret `env` / header
 * **values** are dropped — only the configured key names survive, so they can never leak to a
 * browser.
 */
export function toMcpServerView(server: McpServerConfigView): McpServerView {
	const transport = mapTransport(server.transportType, server);
	const autoApprove = readAutoApprove(server.metadata);
	const oauthStatus = server.oauthStatus;
	const error =
		server.configurationError ??
		oauthStatus?.lastError ??
		(oauthStatus?.authorizationRequired === true ? "OAuth authorization required" : undefined);
	const status: McpServerStatus =
		error !== undefined ? "error" : server.disabled ? "unknown" : "ok";
	const oauth = toOAuthView(oauthStatus);
	return {
		name: server.name,
		disabled: server.disabled,
		transport,
		...(autoApprove !== undefined ? { autoApprove } : {}),
		status,
		...(error !== undefined ? { error } : {}),
		...(oauth !== undefined ? { oauth } : {}),
	};
}

function toInstallTransportView(transport: McpInstallResult["transport"]): McpServerTransportView {
	return mapTransport(transport.type, transport);
}

/**
 * Merges a submitted secret map with the stored one. An entry with an empty value keeps the
 * stored value for that key (editing never requires re-entering secrets); keys absent from the
 * submission are removed.
 */
export function mergeSecretValues(
	provided: Record<string, string> | undefined,
	stored: Record<string, string> | undefined,
): Record<string, string> | undefined {
	if (provided === undefined) return undefined;
	const merged: Record<string, string> = {};
	for (const [rawKey, value] of Object.entries(provided)) {
		const key = rawKey.trim();
		if (key.length === 0) continue;
		if (value.length > 0) {
			merged[key] = value;
			continue;
		}
		const previous = stored?.[key];
		if (previous !== undefined) merged[key] = previous;
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}

interface OAuthLogin {
	loginId: string;
	name: string;
	controller: AbortController;
	urls: string[];
	result?: { name: string; authorized: true };
	error?: { code: string; message: string };
	settled: boolean;
	timer: ReturnType<typeof setTimeout>;
}

export interface McpManagerOptions {
	api: McpHubApi;
	authorize: McpAuthorize;
	/** OAuth login expiry (ms). Defaults to 5 minutes; expiry cancels as `"disconnected"`. */
	oauthTimeoutMs?: number;
	/** How long `oauthStart` waits for the first browser URL (ms). Defaults to 20 s. */
	oauthStartTimeoutMs?: number;
	/** Login id generator (tests). */
	generateLoginId?: () => string;
}

/** Default OAuth login expiry: 5 minutes. */
export const DEFAULT_MCP_OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_OAUTH_START_TIMEOUT_MS = 20_000;

/**
 * MCP server management for the agent: wraps the hub's `mcp.servers.*` admin API, keeps secret
 * values on the machine (merging blank edit fields with the stored values) and owns the
 * login-id based OAuth state machine the browser polls.
 */
export class McpManager {
	private readonly api: McpHubApi;
	private readonly authorize: McpAuthorize;
	private readonly oauthTimeoutMs: number;
	private readonly oauthStartTimeoutMs: number;
	private readonly generateLoginId: () => string;
	private readonly logins = new Map<string, OAuthLogin>();

	constructor(options: McpManagerOptions) {
		this.api = options.api;
		this.authorize = options.authorize;
		this.oauthTimeoutMs = options.oauthTimeoutMs ?? DEFAULT_MCP_OAUTH_TIMEOUT_MS;
		this.oauthStartTimeoutMs = options.oauthStartTimeoutMs ?? DEFAULT_OAUTH_START_TIMEOUT_MS;
		this.generateLoginId = options.generateLoginId ?? (() => `mcp_oauth_${randomUUID()}`);
	}

	async list(): Promise<{ servers: McpServerView[]; settingsPath?: string }> {
		const response = await this.api.list();
		return {
			servers: response.servers.map(toMcpServerView),
			...(response.settingsPath.length > 0 ? { settingsPath: response.settingsPath } : {}),
		};
	}

	async upsert(input: McpServerInput): Promise<McpServerView[]> {
		const response = await this.api.upsert(await this.toConfigInput(input));
		return response.servers.map(toMcpServerView);
	}

	async setDisabled(name: string, disabled: boolean): Promise<McpServerView[]> {
		const response = await this.api.setDisabled(name, disabled);
		return response.servers.map(toMcpServerView);
	}

	async delete(name: string): Promise<McpServerView[]> {
		const response = await this.api.delete(name);
		return response.servers.map(toMcpServerView);
	}

	async inspect(name: string): Promise<McpServerInspection> {
		return this.api.inspect(name);
	}

	async install(
		args: string[],
	): Promise<{ name: string; transport: McpServerTransportView; warnings: string[] }> {
		const result = await this.api.install(args);
		return {
			name: result.name,
			transport: toInstallTransportView(result.transport),
			warnings: [...result.warnings],
		};
	}

	/**
	 * Starts a background OAuth login and resolves once the first browser URL is available (or
	 * the flow finishes without one). `mcp.oauthNext` / `mcp.oauthCancel` address it by loginId.
	 */
	async oauthStart(name: string): Promise<{ loginId: string; url?: string }> {
		const loginId = this.generateLoginId();
		const controller = new AbortController();
		let resolveFirstUrl: ((url: string | undefined) => void) | undefined;
		const firstUrl = new Promise<string | undefined>((resolve) => {
			resolveFirstUrl = resolve;
		});
		const finishFirstUrl = (url: string | undefined): void => {
			const resolve = resolveFirstUrl;
			resolveFirstUrl = undefined;
			resolve?.(url);
		};
		const login: OAuthLogin = {
			loginId,
			name,
			controller,
			urls: [],
			settled: false,
			timer: setTimeout(() => {
				this.cancelLogin(login, "disconnected");
			}, this.oauthTimeoutMs),
		};
		login.timer.unref?.();
		this.logins.set(loginId, login);

		void this.runAuthorize(login, finishFirstUrl);

		// Wait for the first URL, the end of the flow, or the start-time cap (the browser can also
		// pick a URL up from `mcp.oauthNext` snapshots if it arrives later).
		const url = await new Promise<string | undefined>((resolve) => {
			const cap = setTimeout(() => resolve(undefined), this.oauthStartTimeoutMs);
			cap.unref?.();
			void firstUrl.then((value) => {
				clearTimeout(cap);
				resolve(value);
			});
		});
		return url !== undefined ? { loginId, url } : { loginId };
	}

	/** Returns the current OAuth snapshot plus whether the login settled (success/error/cancel). */
	async oauthNext(loginId: string): Promise<{ snapshot: unknown; done: boolean }> {
		const login = this.logins.get(loginId);
		if (login === undefined) {
			throw new ProtocolError("invalid_params", `Unknown OAuth login: ${loginId}`);
		}
		const snapshot: McpOAuthSnapshot = {
			urls: [...login.urls],
			...(login.result !== undefined ? { result: login.result } : {}),
			...(login.error !== undefined ? { error: login.error } : {}),
		};
		return { snapshot, done: login.settled };
	}

	/** Cancels an in-flight OAuth login (`reason: "user"`). */
	async oauthCancel(loginId: string): Promise<{ cancelled: boolean }> {
		const login = this.logins.get(loginId);
		if (login === undefined) return { cancelled: false };
		return { cancelled: this.cancelLogin(login, "user") };
	}

	/** Cancels every in-flight login and clears timers (runtime dispose / hub reattach). */
	dispose(): void {
		for (const login of this.logins.values()) {
			if (!login.settled) {
				login.controller.abort("disconnected");
				login.settled = true;
			}
			clearTimeout(login.timer);
		}
		this.logins.clear();
	}

	private async runAuthorize(
		login: OAuthLogin,
		finishFirstUrl: (url: string | undefined) => void,
	): Promise<void> {
		try {
			await this.authorize({
				name: login.name,
				loginId: login.loginId,
				openUrl: (url) => {
					if (login.settled) return;
					if (!login.urls.includes(url)) login.urls.push(url);
					finishFirstUrl(url);
				},
				signal: login.controller.signal,
			});
			if (login.settled) return;
			login.settled = true;
			clearTimeout(login.timer);
			login.result = { name: login.name, authorized: true };
			finishFirstUrl(undefined);
		} catch (error) {
			if (login.settled) return;
			login.settled = true;
			clearTimeout(login.timer);
			login.error = { code: "mcp_oauth_failed", message: messageOf(error) };
			finishFirstUrl(undefined);
		}
	}

	/** Marks a login cancelled, aborts its signal (which cancels the hub-side attempt) and stops its timer. */
	private cancelLogin(login: OAuthLogin, reason: "user" | "disconnected"): boolean {
		if (login.settled || login.controller.signal.aborted) return false;
		login.controller.abort(reason);
		login.settled = true;
		clearTimeout(login.timer);
		login.error = {
			code: "mcp_oauth_cancelled",
			message: reason === "disconnected" ? "OAuth login timed out." : "OAuth login cancelled.",
		};
		return true;
	}

	private async toConfigInput(input: McpServerInput): Promise<McpServerConfigInput> {
		const response = await this.api.list();
		const existing = response.servers.find((server) => server.name === input.name);
		const metadata: Record<string, unknown> = { ...(existing?.metadata ?? {}) };
		if (input.autoApprove !== undefined) metadata.autoApprove = input.autoApprove;
		const hasMetadata = Object.keys(metadata).length > 0;
		const disabled = input.disabled ?? existing?.disabled ?? false;
		const common = {
			name: input.name,
			disabled,
			...(hasMetadata ? { metadata } : {}),
		};

		if (input.transport.type === "stdio") {
			const storedEnv = existing?.transportType === "stdio" ? existing.env : undefined;
			const env = mergeSecretValues(input.transport.env, storedEnv);
			return {
				...common,
				transportType: "stdio",
				command: input.transport.command,
				...(input.transport.args !== undefined && input.transport.args.length > 0
					? { args: [...input.transport.args] }
					: {}),
				...(input.transport.cwd !== undefined && input.transport.cwd.length > 0
					? { cwd: input.transport.cwd }
					: {}),
				...(env !== undefined ? { env } : {}),
			};
		}

		const storedHeaders =
			existing !== undefined && existing.transportType !== "stdio" ? existing.headers : undefined;
		const headers = mergeSecretValues(input.transport.headers, storedHeaders);
		return {
			...common,
			transportType: input.transport.type,
			url: input.transport.url,
			...(headers !== undefined ? { headers } : {}),
		};
	}
}

/** Convenience factory mirroring the runtime's other `create*` helpers. */
export function createMcpManager(options: McpManagerOptions): McpManager {
	return new McpManager(options);
}

/** Narrows a hub client (`NodeHubClient`) to the command surface the OAuth driver needs. */
export function asMcpHubCommandClient(client: Pick<NodeHubClient, "command">): McpHubCommandClient {
	return client as unknown as McpHubCommandClient;
}
