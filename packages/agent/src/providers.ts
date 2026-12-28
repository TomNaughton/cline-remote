import type { NodeHubClient } from "@cline/core";
import {
	type AccountInfo,
	ProtocolError,
	type ProviderSettingsField,
	type ProviderSettingsView,
	type RecommendedModel,
	type RecommendedModels,
} from "@cline-remote/protocol";

/** Shape of one `providers.list` item (narrowed so tests don't need `@cline/core`). */
export interface ProviderConfigFieldLike {
	path?: string;
	label?: string;
	type?: string;
	secret?: boolean;
	required?: boolean;
	options?: Array<{ label?: string; value?: string | number | boolean }>;
	defaultValue?: string | number | boolean | null;
}

export interface ProviderListItemLike {
	id: string;
	name?: string;
	enabled?: boolean;
	configured?: boolean;
	/** Raw stored API key from the hub — used only to report presence, never echoed back. */
	apiKey?: string;
	baseUrl?: string;
	configFields?: ProviderConfigFieldLike[];
	configValues?: Record<string, unknown>;
}

export interface ProviderCatalogLike {
	providers: ProviderListItemLike[];
	settingsPath?: string;
}

/** The subset of `createHubProvidersApi` the agent uses (injectable for tests). */
export interface ProvidersHubApi {
	list(input?: Record<string, unknown>): Promise<ProviderCatalogLike>;
	recommendedModels(): Promise<unknown>;
	saveSettings(input: Record<string, unknown>): Promise<{
		providerId?: string;
		enabled: boolean;
		settingsPath?: string;
		clineCredentialsChanged?: boolean;
	}>;
	add(input: Record<string, unknown>): Promise<{
		providerId?: string;
		modelsCount?: number;
		settingsPath?: string;
		modelsPath?: string;
	}>;
	updateModels(input: {
		providerId: string;
		models?: string[];
	}): Promise<{ providerId?: string; modelsCount?: number }>;
}

/** Minimal hub command surface used by the account lookup (injectable for tests). */
export interface ProvidersHubCommandClient {
	command(
		command: "cline.account.get_current",
		payload?: Record<string, unknown>,
		sessionId?: string,
		options?: { retryAfterDispatch?: boolean; timeoutMs?: number | null },
	): Promise<{
		ok: boolean;
		payload?: unknown;
		error?: { code?: string; message?: string };
	}>;
}

/** Input kind for a provider field (drives coercion in {@link buildProviderSettingsPatch}). */
export type ProviderFieldType = "text" | "password" | "url" | "number" | "select" | "boolean";

/** One provider configuration field. `key` matches Cline's `configValues` path. */
export interface ProviderFieldDef {
	key: string;
	label: string;
	secret: boolean;
	required: boolean;
	type?: ProviderFieldType;
	options?: Array<{ label: string; value: string }>;
}

export interface ProviderConfigDef {
	providerId: string;
	fields: readonly ProviderFieldDef[];
}

/**
 * Maps flat field keys (Cline's `configValues` paths) onto the nested
 * `SaveProviderSettingsActionRequest` fields.
 */
const FIELD_REQUEST_PATHS: Record<string, string> = {
	apiKey: "apiKey",
	baseUrl: "baseUrl",
	model: "model",
	modelId: "model",
	region: "region",
	apiLine: "apiLine",
	awsAccessKey: "aws.accessKey",
	awsSecretKey: "aws.secretKey",
	awsSessionToken: "aws.sessionToken",
	awsRegion: "aws.region",
	awsProfile: "aws.profile",
	awsAuthentication: "aws.authentication",
	awsEndpoint: "aws.endpoint",
	awsCustomModelBaseId: "aws.customModelBaseId",
	gcpProjectId: "gcp.projectId",
	gcpRegion: "gcp.region",
	azureApiVersion: "azure.apiVersion",
	azureUseIdentity: "azure.useIdentity",
	sapClientId: "sap.clientId",
	sapClientSecret: "sap.clientSecret",
	sapTokenUrl: "sap.tokenUrl",
	sapResourceGroup: "sap.resourceGroup",
	sapDeploymentId: "sap.deploymentId",
	reasoningEnabled: "reasoning.enabled",
	reasoningEffort: "reasoning.effort",
};

/** Resolves the request path for a provider field key (`awsRegion` → `aws.region`). */
export function requestPathForField(key: string): string {
	return FIELD_REQUEST_PATHS[key] ?? key;
}

const API_KEY_FIELD: ProviderFieldDef = {
	key: "apiKey",
	label: "API key",
	secret: true,
	required: true,
	type: "password",
};

const BASE_URL_FIELD: ProviderFieldDef = {
	key: "baseUrl",
	label: "Base URL",
	secret: false,
	required: false,
	type: "url",
};

/**
 * Static field table for the common providers. The table is plain data — extend it with any
 * provider id that needs a tailored form; unknown providers fall back to the hub's
 * `configFields` metadata (see {@link providerConfigDefFromItem}).
 */
export const PROVIDER_FIELDS: Readonly<Record<string, readonly ProviderFieldDef[]>> = {
	anthropic: [API_KEY_FIELD],
	openai: [API_KEY_FIELD, BASE_URL_FIELD],
	"openai-native": [API_KEY_FIELD, BASE_URL_FIELD],
	openrouter: [API_KEY_FIELD, BASE_URL_FIELD],
	gemini: [API_KEY_FIELD],
	deepseek: [API_KEY_FIELD],
	xai: [API_KEY_FIELD],
	grok: [API_KEY_FIELD],
	mistral: [API_KEY_FIELD],
	ollama: [
		{
			key: "baseUrl",
			label: "Ollama base URL",
			secret: false,
			required: false,
			type: "url",
		},
		{
			key: "apiKey",
			label: "API key (optional)",
			secret: true,
			required: false,
			type: "password",
		},
	],
	lmstudio: [
		{
			key: "baseUrl",
			label: "LM Studio base URL",
			secret: false,
			required: false,
			type: "url",
		},
		{
			key: "apiKey",
			label: "API key (optional)",
			secret: true,
			required: false,
			type: "password",
		},
	],
	"openai-compatible": [
		{
			key: "baseUrl",
			label: "Base URL",
			secret: false,
			required: true,
			type: "url",
		},
		{
			key: "apiKey",
			label: "API key (optional)",
			secret: true,
			required: false,
			type: "password",
		},
		{
			key: "azureApiVersion",
			label: "Azure API version (optional)",
			secret: false,
			required: false,
			type: "text",
		},
	],
	bedrock: [
		{ key: "awsRegion", label: "AWS region", secret: false, required: true, type: "text" },
		{
			key: "awsProfile",
			label: "AWS profile (optional)",
			secret: false,
			required: false,
			type: "text",
		},
		{
			key: "apiKey",
			label: "Bedrock API key (optional)",
			secret: true,
			required: false,
			type: "password",
		},
	],
	vertex: [
		{
			key: "gcpProjectId",
			label: "Google Cloud project ID",
			secret: false,
			required: false,
			type: "text",
		},
		{
			key: "gcpRegion",
			label: "Google Cloud region",
			secret: false,
			required: false,
			type: "text",
		},
		{
			key: "apiKey",
			label: "API key (optional)",
			secret: true,
			required: false,
			type: "password",
		},
	],
	sapaicore: [
		{
			key: "baseUrl",
			label: "AI Core base URL",
			secret: false,
			required: true,
			type: "url",
		},
		{ key: "sapClientId", label: "Client ID", secret: false, required: true, type: "text" },
		{
			key: "sapClientSecret",
			label: "Client secret",
			secret: true,
			required: true,
			type: "password",
		},
		{ key: "sapTokenUrl", label: "Token URL", secret: false, required: true, type: "url" },
		{
			key: "sapResourceGroup",
			label: "Resource group (optional)",
			secret: false,
			required: false,
			type: "text",
		},
		{
			key: "sapDeploymentId",
			label: "Deployment ID (optional)",
			secret: false,
			required: false,
			type: "text",
		},
	],
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** Resolves the static field table entry for a provider id (when defined). */
export function providerConfigDef(providerId: string): ProviderConfigDef | undefined {
	const fields = PROVIDER_FIELDS[providerId];
	return fields !== undefined ? { providerId, fields } : undefined;
}

function fieldTypeOf(value: unknown): ProviderFieldType {
	switch (value) {
		case "password":
		case "url":
		case "number":
		case "boolean":
		case "select":
			return value;
		default:
			return "text";
	}
}

/** Builds a config definition from a hub provider item (static table, else `configFields`). */
export function providerConfigDefFromItem(item: ProviderListItemLike): ProviderConfigDef {
	const known = providerConfigDef(item.id);
	if (known !== undefined) return known;
	const fields: ProviderFieldDef[] = [];
	for (const raw of item.configFields ?? []) {
		const key = nonEmptyString(raw.path);
		if (key === undefined) continue;
		const type = fieldTypeOf(raw.type);
		const options = Array.isArray(raw.options)
			? raw.options.flatMap((option) => {
					const value = option.value;
					if (
						typeof value !== "string" &&
						typeof value !== "number" &&
						typeof value !== "boolean"
					) {
						return [];
					}
					return [{ label: option.label ?? String(value), value: String(value) }];
				})
			: undefined;
		fields.push({
			key,
			label: nonEmptyString(raw.label) ?? key,
			secret: raw.secret === true || type === "password",
			required: raw.required === true,
			type,
			...(options !== undefined ? { options } : {}),
		});
	}
	if (fields.length === 0)
		return { providerId: item.id, fields: [{ ...API_KEY_FIELD, required: false }] };
	return { providerId: item.id, fields };
}

/** Reads one stored value for a field key from a hub provider item. */
function fieldValueOf(item: ProviderListItemLike, key: string): unknown {
	const values = item.configValues;
	if (values !== undefined && Object.hasOwn(values, key)) return values[key];
	if (key === "apiKey") return item.apiKey;
	if (key === "baseUrl") return item.baseUrl;
	return undefined;
}

/**
 * Maps a hub provider item to the browser-facing `ProviderSettingsView`. Secret field values
 * are **never** included — only metadata and the provider-level `configured` flag.
 */
export function toProviderSettingsView(
	item: ProviderListItemLike,
	def: ProviderConfigDef = providerConfigDefFromItem(item),
): ProviderSettingsView {
	const fields: ProviderSettingsField[] = def.fields.map((field) => {
		if (field.secret) {
			return { key: field.key, label: field.label, secret: true, required: field.required };
		}
		const raw = fieldValueOf(item, field.key);
		const value =
			typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean"
				? String(raw)
				: undefined;
		return {
			key: field.key,
			label: field.label,
			secret: false,
			required: field.required,
			...(value !== undefined && value.length > 0 ? { value } : {}),
		};
	});
	const view: ProviderSettingsView = {
		providerId: item.id,
		configured: item.configured ?? item.enabled === true,
		fields,
	};
	if (typeof item.enabled === "boolean") view.enabled = item.enabled;
	return view;
}

function setNested(target: Record<string, unknown>, path: string, value: unknown): void {
	const parts = path.split(".").filter((part) => part.length > 0);
	if (parts.length === 0) return;
	let cursor = target;
	for (let index = 0; index < parts.length - 1; index += 1) {
		const part = parts[index];
		if (part === undefined) continue;
		const existing = cursor[part];
		if (!isRecord(existing)) {
			const next: Record<string, unknown> = {};
			cursor[part] = next;
			cursor = next;
		} else {
			cursor = existing;
		}
	}
	const leaf = parts[parts.length - 1];
	if (leaf !== undefined) cursor[leaf] = value;
}

function coerceFieldValue(field: ProviderFieldDef, raw: unknown): unknown {
	if (typeof raw === "boolean") return raw;
	if (typeof raw === "number") return raw;
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	// Blank values leave the stored setting unchanged (secrets are write-only).
	if (trimmed.length === 0) return undefined;
	if (field.type === "number") {
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	if (field.type === "boolean") {
		if (trimmed === "true" || trimmed === "1") return true;
		if (trimmed === "false" || trimmed === "0") return false;
		return undefined;
	}
	return trimmed;
}

/**
 * Builds the partial `SaveProviderSettingsActionRequest` payload from submitted form settings.
 * Only known fields are accepted; blank values (empty secrets) are omitted so the stored value
 * is kept, and dotted request paths (`aws.region`) are nested.
 */
export function buildProviderSettingsPatch(
	def: ProviderConfigDef,
	settings: Record<string, unknown>,
): Record<string, unknown> {
	const known = new Map(def.fields.map((field) => [field.key, field]));
	const patch: Record<string, unknown> = {};
	for (const [key, raw] of Object.entries(settings)) {
		const field = known.get(key);
		if (field === undefined) {
			throw new ProtocolError("invalid_params", `Unknown provider setting: ${key}`);
		}
		if (field.secret && (typeof raw !== "string" || raw.trim().length === 0)) continue;
		const value = coerceFieldValue(field, raw);
		if (value === undefined) continue;
		setNested(patch, requestPathForField(field.key), value);
	}
	return patch;
}

/** Maps the hub `providers.models.recommended` payload onto the protocol `RecommendedModels`. */
export function mapRecommendedModels(raw: unknown): RecommendedModels {
	const record = isRecord(raw) ? raw : {};
	const listOf = (value: unknown): RecommendedModel[] | undefined => {
		if (!Array.isArray(value)) return undefined;
		const models: RecommendedModel[] = [];
		for (const entry of value) {
			if (!isRecord(entry)) continue;
			const id = nonEmptyString(entry.id);
			if (id === undefined) continue;
			const model: RecommendedModel = { id };
			const name = nonEmptyString(entry.name);
			if (name !== undefined) model.name = name;
			const providerId = nonEmptyString(entry.providerId);
			if (providerId !== undefined) model.providerId = providerId;
			models.push(model);
		}
		return models;
	};
	const result: RecommendedModels = {};
	const cline = listOf(record.recommended) ?? listOf(record.cline);
	if (cline !== undefined) result.cline = cline;
	const coding = listOf(record.coding);
	if (coding !== undefined) result.coding = coding;
	const free = listOf(record.free);
	if (free !== undefined) result.free = free;
	const clinePass = listOf(record.clinePass);
	if (clinePass !== undefined) result.clinePass = clinePass;
	return result;
}

/**
 * Maps a `cline.account.get_current` payload onto `AccountInfo`, keeping only email/organization
 * fields (any tokens, API keys or other secrets in the payload are dropped).
 */
export function mapAccountInfo(raw: unknown): AccountInfo {
	const root = isRecord(raw) ? raw : {};
	const nestedCandidate = [root.account, root.data, root.user, root.me].find(isRecord);
	const nested = nestedCandidate ?? root;
	const user = isRecord(nested.user) ? nested.user : nested;
	const organizations = Array.isArray(user.organizations)
		? user.organizations.filter(isRecord)
		: Array.isArray(root.organizations)
			? root.organizations.filter(isRecord)
			: [];
	const activeOrganization =
		organizations.find((organization) => organization.active === true) ?? organizations[0];
	const email = nonEmptyString(user.email) ?? nonEmptyString(root.email);
	const organizationName =
		nonEmptyString(user.organizationName) ?? nonEmptyString(activeOrganization?.name);
	const organizationId =
		nonEmptyString(user.organizationId) ??
		nonEmptyString(activeOrganization?.organizationId) ??
		nonEmptyString(activeOrganization?.id);
	const explicit =
		typeof nested.authenticated === "boolean"
			? nested.authenticated
			: typeof root.authenticated === "boolean"
				? root.authenticated
				: undefined;
	const info: AccountInfo = {
		authenticated: explicit ?? (email !== undefined || nonEmptyString(user.id) !== undefined),
	};
	if (email !== undefined) info.email = email;
	if (organizationName !== undefined) info.organizationName = organizationName;
	if (organizationId !== undefined) info.organizationId = organizationId;
	return info;
}

function isUnsupportedCommand(error: { code?: string; message?: string } | undefined): boolean {
	if (error === undefined) return false;
	if (error.code === "unsupported_command" || error.code === "unknown_command") return true;
	return /unsupported|unknown command/i.test(error.message ?? "");
}

/** Fetches and redacts the Cline account status through the hub (`cline.account.get_current`). */
export async function fetchAccountInfo(client: ProvidersHubCommandClient): Promise<AccountInfo> {
	const reply = await client.command("cline.account.get_current", {});
	if (!reply.ok) {
		// Older hubs don't implement the command: report signed-out instead of failing the dialog.
		if (isUnsupportedCommand(reply.error)) return { authenticated: false };
		throw new ProtocolError(
			"rpc_failed",
			reply.error?.message ?? "Hub command failed: cline.account.get_current",
		);
	}
	return mapAccountInfo(reply.payload);
}

function isValidUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "http:" || url.protocol === "https:";
	} catch {
		return false;
	}
}

function isAlreadyExistsError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /already exists/i.test(message);
}

/**
 * Provider configuration management for the agent: wraps the hub's `providers.*` API, keeps
 * secret values write-only (never echoed in `detail`/`saveSettings` responses) and maps the
 * field table onto `SaveProviderSettingsActionRequest` patches.
 */
export class ProvidersManager {
	private readonly api: ProvidersHubApi;

	constructor(api: ProvidersHubApi) {
		this.api = api;
	}

	async detail(providerId: string): Promise<ProviderSettingsView> {
		const catalog = await this.api.list();
		const item = catalog.providers.find((provider) => provider.id === providerId);
		if (item === undefined) {
			throw new ProtocolError("invalid_params", `Unknown provider: ${providerId}`);
		}
		return toProviderSettingsView(item);
	}

	async saveSettings(
		providerId: string,
		settings: Record<string, unknown>,
	): Promise<{ saved: boolean; enabled: boolean }> {
		const def = await this.resolveDef(providerId);
		const patch = buildProviderSettingsPatch(def, settings);
		const result = await this.api.saveSettings({ providerId, ...patch });
		return { saved: true, enabled: result.enabled === true };
	}

	async add(providerId: string): Promise<{ providerId: string; modelsCount: number }> {
		const catalog = await this.api.list().catch((): ProviderCatalogLike => ({ providers: [] }));
		const item = catalog.providers.find((provider) => provider.id === providerId);
		const name = nonEmptyString(item?.name) ?? providerId;
		const baseUrl =
			typeof item?.baseUrl === "string" && isValidUrl(item.baseUrl) ? item.baseUrl : undefined;
		if (baseUrl !== undefined) {
			try {
				const result = await this.api.add({ providerId, name, baseUrl });
				return {
					providerId: result.providerId ?? providerId,
					modelsCount: Math.max(0, result.modelsCount ?? 0),
				};
			} catch (error) {
				if (!isAlreadyExistsError(error)) throw error;
			}
		}
		// Built-in providers are already in the hub's provider registry; enabling the entry creates
		// the providers.json record that the edit form then fills with credentials.
		await this.api.saveSettings({ providerId, enabled: true });
		return { providerId, modelsCount: 0 };
	}

	async updateModels(
		providerId: string,
		models: string[],
	): Promise<{ providerId: string; modelsCount: number }> {
		const unique = [
			...new Set(models.map((model) => model.trim()).filter((model) => model.length > 0)),
		];
		const result = await this.api.updateModels({ providerId, models: unique });
		return {
			providerId: result.providerId ?? providerId,
			modelsCount: result.modelsCount ?? unique.length,
		};
	}

	async recommendedModels(): Promise<RecommendedModels> {
		return mapRecommendedModels(await this.api.recommendedModels());
	}

	private async resolveDef(providerId: string): Promise<ProviderConfigDef> {
		const known = providerConfigDef(providerId);
		if (known !== undefined) return known;
		const catalog = await this.api.list();
		const item = catalog.providers.find((provider) => provider.id === providerId);
		if (item === undefined) {
			throw new ProtocolError("invalid_params", `Unknown provider: ${providerId}`);
		}
		return providerConfigDefFromItem(item);
	}
}

export function createProvidersManager(api: ProvidersHubApi): ProvidersManager {
	return new ProvidersManager(api);
}

/** Narrows a hub client (`NodeHubClient`) to the command surface the account lookup needs. */
export function asProvidersHubCommandClient(
	client: Pick<NodeHubClient, "command">,
): ProvidersHubCommandClient {
	return client as unknown as ProvidersHubCommandClient;
}
