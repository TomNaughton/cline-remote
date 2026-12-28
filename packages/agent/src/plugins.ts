import type { NodeHubClient } from "@cline/core";
import {
	type PluginCommandResult,
	type PluginCommandView,
	type PluginStatusView,
	ProtocolError,
	type SessionPluginIssue,
} from "@cline-remote/protocol";

/** Minimal hub command surface used by the plugin status manager (injectable for tests). */
export interface PluginsHubCommandClient {
	command(
		command: "plugins.list" | "plugins.reload",
		payload?: Record<string, unknown>,
		sessionId?: string,
		options?: { retryAfterDispatch?: boolean; timeoutMs?: number | null },
	): Promise<{
		ok: boolean;
		payload?: unknown;
		error?: { code?: string; message?: string };
	}>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Maps the hub's `PluginRuntimeState` onto the browser-facing status vocabulary: `degraded` and
 * `failed` both surface as `error` (with the last error message), everything else passes through.
 */
export function mapPluginRuntimeState(state: unknown): string {
	if (state === "failed" || state === "degraded") return "error";
	if (state === "loading" || state === "ready" || state === "disabled") return state;
	return nonEmptyString(state) ?? "error";
}

/** Maps one hub `PluginStatusRecord` (loose shape) onto the browser-facing view. */
export function toPluginStatusView(record: unknown): PluginStatusView | undefined {
	const raw = asRecord(record);
	if (raw === undefined) return undefined;
	const name = nonEmptyString(raw.name);
	if (name === undefined) return undefined;
	const lastError = asRecord(raw.lastError);
	const error = nonEmptyString(lastError?.message);
	const path = nonEmptyString(raw.pluginPath);
	return {
		name,
		status: mapPluginRuntimeState(raw.state),
		...(error !== undefined ? { error } : {}),
		...(path !== undefined ? { path } : {}),
	};
}

/** Maps a hub plugin status list, dropping entries that have no name. */
export function toPluginStatusViews(records: unknown): PluginStatusView[] {
	if (!Array.isArray(records)) return [];
	const views: PluginStatusView[] = [];
	for (const record of records) {
		const view = toPluginStatusView(record);
		if (view !== undefined) views.push(view);
	}
	return views;
}

/** Maps one core `PluginSlashCommand` onto the browser-facing command view. */
export function toPluginCommandView(command: unknown): PluginCommandView | undefined {
	const raw = asRecord(command);
	if (raw === undefined) return undefined;
	const name = nonEmptyString(raw.name);
	if (name === undefined) return undefined;
	const description = nonEmptyString(raw.description);
	return { name, ...(description !== undefined ? { description } : {}) };
}

/**
 * Maps a core `PluginCommandCatalog` (`cline.pluginCommands.list`) onto the RPC result shape,
 * dropping malformed command entries.
 */
export function toPluginCommandCatalog(catalog: unknown): {
	status: "ready" | "error";
	commands: PluginCommandView[];
	error?: string;
} {
	const raw = asRecord(catalog);
	const status = raw?.status === "error" ? "error" : "ready";
	const commands: PluginCommandView[] = [];
	if (Array.isArray(raw?.commands)) {
		for (const command of raw.commands) {
			const view = toPluginCommandView(command);
			if (view !== undefined) commands.push(view);
		}
	}
	const error = nonEmptyString(raw?.error);
	return {
		status,
		commands,
		...(error !== undefined ? { error } : {}),
	};
}

/**
 * Maps a core `PluginCommandResult` (or `undefined`) onto the RPC result shape. Empty strings
 * are dropped so the web treats them as "nothing to show / submit".
 */
export function toPluginCommandResult(result: unknown): PluginCommandResult {
	const raw = asRecord(result);
	if (raw === undefined) return {};
	const reply = nonEmptyString(raw.reply);
	const submitPrompt = nonEmptyString(raw.submitPrompt);
	return {
		...(reply !== undefined ? { reply } : {}),
		...(submitPrompt !== undefined ? { submitPrompt } : {}),
	};
}

function issueReason(raw: Record<string, unknown>): string {
	const lastError = asRecord(raw.lastError);
	const message = nonEmptyString(lastError?.message);
	if (message !== undefined) return message;
	if (raw.reason === "session_policy") return "Disabled for this session";
	if (raw.reason === "settings") return "Disabled in settings";
	if (raw.state === "failed") return "Failed to load";
	if (raw.state === "disabled") return "Disabled";
	if (raw.state === "loading") return "Still loading";
	return nonEmptyString(raw.state) ?? "Unavailable";
}

/**
 * Maps core `SessionPluginIssue`s (plugins a session asked for but does not have) onto the
 * compact `{ plugin, reason }` shape toasted by the web app.
 */
export function toSessionPluginIssues(issues: unknown): SessionPluginIssue[] {
	if (!Array.isArray(issues)) return [];
	const views: SessionPluginIssue[] = [];
	for (const issue of issues) {
		const raw = asRecord(issue);
		if (raw === undefined) continue;
		const plugin = nonEmptyString(raw.name);
		if (plugin === undefined) continue;
		views.push({ plugin, reason: issueReason(raw) });
	}
	return views;
}

export interface PluginsManagerOptions {
	client: PluginsHubCommandClient;
}

/**
 * Plugin lifecycle admin for the agent: lists the hub's loaded plugins and reloads them
 * (`plugins.list` / `plugins.reload`) without restarting the hub. Reloading without a name
 * reloads every listed plugin one by one (the hub command requires a plugin name or path).
 */
export class PluginsManager {
	private readonly client: PluginsHubCommandClient;

	constructor(options: PluginsManagerOptions) {
		this.client = options.client;
	}

	async list(): Promise<PluginStatusView[]> {
		const payload = await this.command("plugins.list", {});
		return toPluginStatusViews(asRecord(payload)?.plugins);
	}

	async reload(name?: string): Promise<PluginStatusView[]> {
		if (name !== undefined) {
			const payload = await this.command("plugins.reload", { plugin: name });
			return toPluginStatusViews(asRecord(payload)?.plugins);
		}
		const current = await this.list();
		for (const plugin of current) {
			try {
				await this.command("plugins.reload", { plugin: plugin.name });
			} catch {
				// Keep reloading the remaining plugins; the refreshed list shows each outcome.
			}
		}
		return this.list();
	}

	private async command(
		name: "plugins.list" | "plugins.reload",
		payload: Record<string, unknown>,
	): Promise<unknown> {
		const reply = await this.client.command(name, payload);
		if (!reply.ok) {
			throw new ProtocolError("rpc_failed", reply.error?.message ?? `Hub command failed: ${name}`);
		}
		return reply.payload;
	}
}

/** Convenience factory mirroring the runtime's other `create*` helpers. */
export function createPluginsManager(options: PluginsManagerOptions): PluginsManager {
	return new PluginsManager(options);
}

/** Narrows a hub client (`NodeHubClient`) to the command surface the plugins manager needs. */
export function asPluginsHubCommandClient(
	client: Pick<NodeHubClient, "command">,
): PluginsHubCommandClient {
	return client as unknown as PluginsHubCommandClient;
}
