import type { NodeHubClient } from "@cline/core";
import {
	type ConnectorChannel,
	type ConnectorFieldView,
	type ConnectorStartResult,
	ProtocolError,
} from "@cline-remote/protocol";

/** Hub commands used by the connector manager (narrowed for tests). */
export type ConnectorCommandName =
	| "connector.channels"
	| "connector.configure"
	| "connector.delete_config"
	| "connector.start"
	| "connector.stop";

/** Minimal hub command surface used by the connector manager (injectable for tests). */
export interface ConnectorsHubCommandClient {
	command(
		command: ConnectorCommandName,
		payload?: Record<string, unknown>,
		sessionId?: string,
		options?: { retryAfterDispatch?: boolean; timeoutMs?: number | null },
	): Promise<{
		ok: boolean;
		payload?: unknown;
		error?: { code?: string; message?: string };
	}>;
}

/** One configuration field of a connector channel (camelCase key ↔ Cline CLI flag). */
export interface ConnectorFieldDef {
	key: string;
	flag: string;
	label: string;
	required: boolean;
	secret: boolean;
	/** Conditional inclusion (Slack webhook vs socket mode fields). */
	includeWhen?: { key: string; equals?: string; notEquals?: string };
}

/** One connector channel definition exposed by the web app. */
export interface ConnectorChannelDef {
	channel: string;
	fields: ConnectorFieldDef[];
}

/**
 * Per-channel configuration fields (from the Cline CLI docs). The hub's `connector.configure`
 * command expects values keyed by CLI flag (`--bot-token`, `-k`, …), while the web API uses
 * camelCase keys; this table translates between the two and marks secret fields write-only.
 */
export const CONNECTOR_CHANNEL_DEFS: readonly ConnectorChannelDef[] = [
	{
		channel: "telegram",
		fields: [{ key: "botToken", flag: "-k", label: "Bot token", required: true, secret: true }],
	},
	{
		channel: "slack",
		fields: [
			{
				key: "botToken",
				flag: "--bot-token",
				label: "Bot token",
				required: true,
				secret: true,
			},
			{
				key: "baseUrl",
				flag: "--base-url",
				label: "Public base URL",
				required: false,
				secret: false,
			},
			{
				key: "signingSecret",
				flag: "--signing-secret",
				label: "Signing secret",
				required: true,
				secret: true,
				includeWhen: { key: "baseUrl", notEquals: "" },
			},
			{
				key: "appToken",
				flag: "--app-token",
				label: "App-level token (Socket Mode)",
				required: true,
				secret: true,
				includeWhen: { key: "baseUrl", equals: "" },
			},
		],
	},
	{
		channel: "discord",
		fields: [
			{
				key: "applicationId",
				flag: "--application-id",
				label: "Application ID",
				required: true,
				secret: false,
			},
			{
				key: "botToken",
				flag: "--bot-token",
				label: "Bot token",
				required: true,
				secret: true,
			},
			{
				key: "publicKey",
				flag: "--public-key",
				label: "Public key",
				required: true,
				secret: false,
			},
			{
				key: "baseUrl",
				flag: "--base-url",
				label: "Public base URL",
				required: true,
				secret: false,
			},
		],
	},
	{
		channel: "gchat",
		fields: [
			{
				key: "credentialsJson",
				flag: "--credentials-json",
				label: "Service account credentials JSON",
				required: true,
				secret: true,
			},
			{
				key: "baseUrl",
				flag: "--base-url",
				label: "Public base URL",
				required: true,
				secret: false,
			},
		],
	},
	{
		channel: "whatsapp",
		fields: [
			{
				key: "phoneNumberId",
				flag: "--phone-number-id",
				label: "Phone number ID",
				required: true,
				secret: false,
			},
			{
				key: "accessToken",
				flag: "--access-token",
				label: "Access token",
				required: true,
				secret: true,
			},
			{
				key: "appSecret",
				flag: "--app-secret",
				label: "App secret",
				required: true,
				secret: true,
			},
			{
				key: "verifyToken",
				flag: "--verify-token",
				label: "Webhook verify token",
				required: true,
				secret: true,
			},
			{
				key: "baseUrl",
				flag: "--base-url",
				label: "Public base URL",
				required: true,
				secret: false,
			},
		],
	},
	{
		channel: "linear",
		fields: [
			{
				key: "apiKey",
				flag: "--api-key",
				label: "API key",
				required: true,
				secret: true,
			},
			{
				key: "webhookSecret",
				flag: "--webhook-secret",
				label: "Webhook signing secret",
				required: true,
				secret: true,
			},
			{
				key: "baseUrl",
				flag: "--base-url",
				label: "Public base URL",
				required: true,
				secret: false,
			},
		],
	},
];

const CHANNEL_BY_ID = new Map(CONNECTOR_CHANNEL_DEFS.map((def) => [def.channel, def]));

/** Resolves a channel definition (camelCase field keys) for a channel id. */
export function getConnectorChannelDef(channel: string): ConnectorChannelDef | undefined {
	return CHANNEL_BY_ID.get(channel);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Keeps the hub's camelCase field keys and rejects keys that are not part of the channel's
 * configuration table.
 */
export function validateConnectorConfig(
	channel: string,
	config: Record<string, string>,
): ConnectorChannelDef {
	const def = getConnectorChannelDef(channel);
	if (def === undefined) {
		throw new ProtocolError("invalid_params", `Unknown connector channel: ${channel}`);
	}
	const known = new Set(def.fields.map((field) => field.key));
	for (const key of Object.keys(config)) {
		if (!known.has(key)) {
			throw new ProtocolError("invalid_params", `Unknown connector field for ${channel}: ${key}`);
		}
	}
	return def;
}

/** Converts stored hub values (keyed by CLI flag) back to the web app's camelCase keys. */
export function flagsToConnectorValues(
	def: ConnectorChannelDef,
	flags: Record<string, string>,
): Record<string, string> {
	const values: Record<string, string> = {};
	for (const field of def.fields) {
		const value = flags[field.flag];
		if (typeof value === "string" && value.length > 0) values[field.key] = value;
	}
	return values;
}

/**
 * Builds the flag→value map accepted by the Hub (`connector.configure` / connector CLI args).
 * Conditional fields (Slack webhook vs socket mode) are filtered by their `includeWhen` rule and
 * required fields are validated.
 */
export function buildConnectorFlags(
	def: ConnectorChannelDef,
	values: Record<string, string>,
): Record<string, string> {
	const flags: Record<string, string> = {};
	for (const field of def.fields) {
		const value = (values[field.key] ?? "").trim();
		if (field.includeWhen !== undefined) {
			const other = (values[field.includeWhen.key] ?? "").trim();
			if (field.includeWhen.equals !== undefined && other !== field.includeWhen.equals) continue;
			if (field.includeWhen.notEquals !== undefined && other === field.includeWhen.notEquals)
				continue;
		}
		if (field.required && value.length === 0) {
			throw new ProtocolError("invalid_params", `${field.label} is required.`);
		}
		if (value.length > 0) flags[field.flag] = value;
	}
	return flags;
}

/** Builds the flat connector CLI argument list (`["--flag", "value", …]`) from stored values. */
export function buildConnectorArgs(
	def: ConnectorChannelDef,
	values: Record<string, string>,
): string[] {
	const args: string[] = [];
	for (const [flag, value] of Object.entries(buildConnectorFlags(def, values))) {
		args.push(flag, value);
	}
	return args;
}

function unknownChannelDef(record: Record<string, unknown>): ConnectorChannelDef | undefined {
	const id = nonEmptyString(record.id) ?? nonEmptyString(record.channel);
	if (id === undefined) return undefined;
	const fields: ConnectorFieldDef[] = [];
	if (Array.isArray(record.fields)) {
		for (const raw of record.fields) {
			const field = asRecord(raw);
			const flag = nonEmptyString(field?.flag) ?? nonEmptyString(field?.key);
			if (flag === undefined) continue;
			const key = flag
				.replace(/^-+/, "")
				.replace(/-([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
			fields.push({
				key,
				flag,
				label: nonEmptyString(field?.label) ?? key,
				required: field?.required === true,
				secret: false,
			});
		}
	}
	return { channel: id, fields };
}

function activeMatchesChannel(record: Record<string, unknown>, channel: string): boolean {
	if (record.type === channel || record.channel === channel) return true;
	const id = nonEmptyString(record.id);
	return id !== undefined && (id === channel || id.startsWith(`${channel}:`));
}

/**
 * Maps a Hub `ConnectorChannelsResponse` onto the browser-facing view. Secret values are never
 * included — only `set: true` when a secret is stored (from `valuesByChannel`); non-secret fields
 * like `baseUrl` carry their stored `value`.
 */
export function toConnectorChannelViews(
	response: unknown,
	valuesByChannel: Record<string, Record<string, string> | undefined> = {},
	errors: Record<string, string> = {},
): ConnectorChannel[] {
	const raw = asRecord(response) ?? {};
	const available = Array.isArray(raw.available)
		? raw.available
				.map((item) => asRecord(item))
				.filter((item): item is Record<string, unknown> => item !== undefined)
		: [];
	const active = Array.isArray(raw.active)
		? raw.active
				.map((item) => asRecord(item))
				.filter((item): item is Record<string, unknown> => item !== undefined)
		: [];
	const configured = Array.isArray(raw.configured)
		? raw.configured
				.map((item) => asRecord(item))
				.filter((item): item is Record<string, unknown> => item !== undefined)
		: [];

	const configuredIds = new Set<string>();
	for (const record of configured) {
		const id =
			nonEmptyString(record.channel) ?? nonEmptyString(record.id) ?? nonEmptyString(record.type);
		if (id !== undefined) configuredIds.add(id);
	}

	const availableIds = new Set<string>();
	const unknownDefs: ConnectorChannelDef[] = [];
	for (const record of available) {
		const id = nonEmptyString(record.id) ?? nonEmptyString(record.channel);
		if (id === undefined) continue;
		availableIds.add(id);
		if (!CHANNEL_BY_ID.has(id)) {
			const def = unknownChannelDef(record);
			if (def !== undefined && !unknownDefs.some((existing) => existing.channel === def.channel)) {
				unknownDefs.push(def);
			}
		}
	}

	const knownMatched = CONNECTOR_CHANNEL_DEFS.filter((def) => availableIds.has(def.channel));
	const knownDefs =
		availableIds.size === 0 || knownMatched.length === 0
			? [...CONNECTOR_CHANNEL_DEFS]
			: knownMatched;
	const defs = [...knownDefs, ...unknownDefs];

	return defs.map((def) => {
		const configuredFlag = configuredIds.has(def.channel);
		const running = active.some((record) => activeMatchesChannel(record, def.channel));
		const stored = valuesByChannel[def.channel] ?? {};
		const fields: ConnectorFieldView[] = def.fields.map((field) => {
			const value = stored[field.key];
			if (field.secret) {
				const isSet = typeof value === "string" && value.length > 0;
				return {
					key: field.key,
					required: field.required,
					secret: true,
					...(isSet ? { set: true } : {}),
				};
			}
			return {
				key: field.key,
				required: field.required,
				secret: false,
				...(typeof value === "string" && value.length > 0 ? { value } : {}),
			};
		});
		const error = errors[def.channel];
		const status = running
			? "running"
			: error !== undefined
				? "error"
				: configuredFlag
					? "stopped"
					: undefined;
		return {
			channel: def.channel,
			configured: configuredFlag,
			running,
			...(status !== undefined ? { status } : {}),
			...(error !== undefined ? { error } : {}),
			fields,
		};
	});
}

/** Raw connector config rows (values keyed by CLI flag) as read from the machine's store. */
export type StoredConnectorConfigs = Record<string, Record<string, string>>;

/**
 * Reads the connector config store in the Cline data dir (`@cline/shared/db`). Loaded lazily via
 * dynamic import so the agent does not hard-depend on the store being present (remote hubs or
 * isolated test environments simply fall back to in-memory state).
 */
async function readStoredConnectorConfigs(): Promise<StoredConnectorConfigs> {
	try {
		const db = await import("@cline/shared/db");
		return db.withConnectorStore((store) => {
			const configs: StoredConnectorConfigs = {};
			for (const record of store.listConfigs()) {
				configs[record.channel] = record.values;
			}
			return configs;
		});
	} catch {
		return {};
	}
}

export interface ConnectorsManagerOptions {
	client: ConnectorsHubCommandClient;
	/** Injectable config reader (tests); defaults to the machine's connector store. */
	readStoredConfigs?: () => Promise<StoredConnectorConfigs> | StoredConnectorConfigs;
}

/**
 * Chat connector management for the agent: lists connector channels (with secret-redacted config
 * and live status), configures/deletes channel configs and starts/stops them through the Hub
 * supervisor (`connector.*` commands).
 */
export class ConnectorsManager {
	private readonly client: ConnectorsHubCommandClient;
	private readonly readStoredConfigs: () => Promise<StoredConnectorConfigs>;
	/** Values configured through this manager (camelCase keys, includes secrets for start/merge). */
	private readonly cachedValues = new Map<string, Record<string, string>>();
	/** Last start failure per channel (drives the `error` status in the view). */
	private readonly lastErrors = new Map<string, string>();

	constructor(options: ConnectorsManagerOptions) {
		this.client = options.client;
		this.readStoredConfigs = async () =>
			options.readStoredConfigs !== undefined
				? await options.readStoredConfigs()
				: await readStoredConnectorConfigs();
	}

	async channels(): Promise<ConnectorChannel[]> {
		const payload = await this.command("connector.channels", {});
		return this.buildViews(payload, await this.readStoredConfigs());
	}

	async configure(channel: string, config: Record<string, string>): Promise<ConnectorChannel[]> {
		const def = validateConnectorConfig(channel, config);
		const stored = await this.readStoredConfigs();
		const merged: Record<string, string> = {
			...flagsToConnectorValues(def, stored[channel] ?? {}),
			...(this.cachedValues.get(channel) ?? {}),
		};
		for (const field of def.fields) {
			if (!Object.hasOwn(config, field.key)) continue;
			const value = (config[field.key] ?? "").trim();
			// Secrets are write-only: an empty secret means "keep the stored value".
			if (field.secret && value.length === 0) continue;
			merged[field.key] = value;
		}
		const values = buildConnectorFlags(def, merged);
		this.cachedValues.set(channel, merged);
		this.lastErrors.delete(channel);
		const payload = await this.command("connector.configure", { channel, values });
		return this.buildViews(payload, await this.readStoredConfigs());
	}

	async deleteConfig(channel: string): Promise<ConnectorChannel[]> {
		this.requireDef(channel);
		const payload = await this.command("connector.delete_config", { channel });
		this.cachedValues.delete(channel);
		this.lastErrors.delete(channel);
		return this.buildViews(payload, await this.readStoredConfigs());
	}

	async start(
		channel: string,
	): Promise<{ result: ConnectorStartResult; channels: ConnectorChannel[] }> {
		const def = this.requireDef(channel);
		const stored = await this.readStoredConfigs();
		const values: Record<string, string> = {
			...flagsToConnectorValues(def, stored[channel] ?? {}),
			...(this.cachedValues.get(channel) ?? {}),
		};
		const args = buildConnectorArgs(def, values);
		const current = await this.command("connector.channels", {});
		const active = findActiveRecord(current, channel);
		const instanceId = nonEmptyString(active?.instanceId) ?? channel;
		const payload = await this.command("connector.start", { channel, instanceId, args });
		const startRecord = asRecord(payload);
		const started = startRecord?.started === true;
		const reason = nonEmptyString(startRecord?.reason);
		const connectorRecord = asRecord(startRecord?.record);
		const recordError = nonEmptyString(connectorRecord?.lastError);
		const ok = started || reason === "already_running";
		let error: string | undefined;
		if (!ok) {
			error =
				recordError ??
				(reason !== undefined
					? `Connector did not start (${reason}).`
					: "Connector did not start.");
		}
		if (error !== undefined) this.lastErrors.set(channel, error);
		else this.lastErrors.delete(channel);
		const result: ConnectorStartResult = {
			ok,
			channel,
			...(error !== undefined ? { error } : {}),
		};
		const refreshed = await this.command("connector.channels", {});
		return {
			result,
			channels: this.buildViews(refreshed, await this.readStoredConfigs()),
		};
	}

	async stop(channel: string): Promise<ConnectorChannel[]> {
		this.requireDef(channel);
		const current = await this.command("connector.channels", {});
		const active = findActiveRecord(current, channel);
		const instanceId = nonEmptyString(active?.instanceId) ?? channel;
		await this.command("connector.stop", { channel, instanceId });
		this.lastErrors.delete(channel);
		const refreshed = await this.command("connector.channels", {});
		return this.buildViews(refreshed, await this.readStoredConfigs());
	}

	private requireDef(channel: string): ConnectorChannelDef {
		const def = getConnectorChannelDef(channel);
		if (def === undefined) {
			throw new ProtocolError("invalid_params", `Unknown connector channel: ${channel}`);
		}
		return def;
	}

	private buildViews(response: unknown, storedConfigs: StoredConnectorConfigs): ConnectorChannel[] {
		const valuesByChannel: Record<string, Record<string, string>> = {};
		for (const def of CONNECTOR_CHANNEL_DEFS) {
			valuesByChannel[def.channel] = {
				...flagsToConnectorValues(def, storedConfigs[def.channel] ?? {}),
				...(this.cachedValues.get(def.channel) ?? {}),
			};
		}
		return toConnectorChannelViews(response, valuesByChannel, Object.fromEntries(this.lastErrors));
	}

	private async command(
		name: ConnectorCommandName,
		payload: Record<string, unknown>,
	): Promise<unknown> {
		const reply = await this.client.command(name, payload);
		if (!reply.ok) {
			throw new ProtocolError("rpc_failed", reply.error?.message ?? `Hub command failed: ${name}`);
		}
		return reply.payload;
	}
}

function findActiveRecord(response: unknown, channel: string): Record<string, unknown> | undefined {
	const raw = asRecord(response);
	if (!Array.isArray(raw?.active)) return undefined;
	for (const item of raw.active) {
		const record = asRecord(item);
		if (record !== undefined && activeMatchesChannel(record, channel)) return record;
	}
	return undefined;
}

export function createConnectorsManager(options: ConnectorsManagerOptions): ConnectorsManager {
	return new ConnectorsManager(options);
}

/** Narrows a hub client (`NodeHubClient`) to the command surface the connector manager needs. */
export function asConnectorsHubCommandClient(
	client: Pick<NodeHubClient, "command">,
): ConnectorsHubCommandClient {
	return client as unknown as ConnectorsHubCommandClient;
}
