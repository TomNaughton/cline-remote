import { describe, expect, it, vi } from "vitest";
import {
	buildProviderSettingsPatch,
	fetchAccountInfo,
	mapAccountInfo,
	mapRecommendedModels,
	type ProviderCatalogLike,
	type ProvidersHubApi,
	type ProvidersHubCommandClient,
	ProvidersManager,
	providerConfigDef,
	toProviderSettingsView,
} from "./providers.js";

function createFakeApi(overrides: Partial<ProvidersHubApi> = {}): ProvidersHubApi {
	const catalog: ProviderCatalogLike = {
		providers: [
			{
				id: "anthropic",
				name: "Anthropic",
				configured: true,
				enabled: true,
				apiKey: "sk-ant-super-secret",
				configValues: { apiKey: "sk-ant-super-secret" },
			},
			{
				id: "openai-native",
				name: "OpenAI",
				configured: false,
				enabled: false,
				baseUrl: "https://api.openai.com/v1",
				configValues: { baseUrl: "https://api.openai.com/v1" },
				configFields: [
					{ path: "apiKey", label: "API key", secret: true, required: true, type: "password" },
					{ path: "baseUrl", label: "Base URL", secret: false, type: "url" },
				],
			},
		],
	};
	return {
		list: vi.fn(async () => catalog),
		recommendedModels: vi.fn(async () => ({ recommended: [], free: [], clinePass: [] })),
		saveSettings: vi.fn(async (input: Record<string, unknown>) => ({
			providerId: String(input.providerId ?? ""),
			enabled: input.enabled !== false,
		})),
		add: vi.fn(async (input: Record<string, unknown>) => ({
			providerId: String(input.providerId ?? ""),
			modelsCount: 3,
		})),
		updateModels: vi.fn(async (input: { providerId: string; models?: string[] }) => ({
			providerId: input.providerId,
			modelsCount: input.models?.length ?? 0,
		})),
		...overrides,
	};
}

describe("provider field table and request mapping", () => {
	it("nests dotted request paths and skips blank secrets", () => {
		const def = providerConfigDef("bedrock");
		expect(def).toBeDefined();
		if (def === undefined) return;
		expect(
			buildProviderSettingsPatch(def, {
				awsRegion: " eu-west-1 ",
				awsProfile: "",
				apiKey: "",
			}),
		).toEqual({ aws: { region: "eu-west-1" } });
		expect(
			buildProviderSettingsPatch(def, {
				awsRegion: "us-east-1",
				apiKey: " bedrock-key ",
			}),
		).toEqual({ aws: { region: "us-east-1" }, apiKey: "bedrock-key" });
	});

	it("maps gcp / sap fields onto their nested request objects", () => {
		const vertex = providerConfigDef("vertex");
		const sap = providerConfigDef("sapaicore");
		expect(vertex).toBeDefined();
		expect(sap).toBeDefined();
		if (vertex === undefined || sap === undefined) return;
		expect(
			buildProviderSettingsPatch(vertex, { gcpProjectId: "proj", gcpRegion: "us-central1" }),
		).toEqual({ gcp: { projectId: "proj", region: "us-central1" } });
		expect(
			buildProviderSettingsPatch(sap, {
				baseUrl: "https://api.ai.example.com",
				sapClientId: "client",
				sapClientSecret: "secret",
				sapTokenUrl: "https://token.example.com",
			}),
		).toEqual({
			baseUrl: "https://api.ai.example.com",
			sap: {
				clientId: "client",
				clientSecret: "secret",
				tokenUrl: "https://token.example.com",
			},
		});
	});

	it("rejects unknown provider setting keys before calling the hub", async () => {
		const def = providerConfigDef("anthropic");
		if (def === undefined) throw new Error("anthropic fields missing");
		expect(() => buildProviderSettingsPatch(def, { hookCommand: "rm -rf" })).toThrow(
			/Unknown provider setting: hookCommand/,
		);
		const api = createFakeApi();
		const manager = new ProvidersManager(api);
		await expect(
			manager.saveSettings("anthropic", { apiKey: "x", extra: "y" }),
		).rejects.toMatchObject({ code: "invalid_params" });
		expect(api.saveSettings).not.toHaveBeenCalled();
	});
});

describe("provider settings redaction", () => {
	it("never returns stored secret values from providers.detail", async () => {
		const manager = new ProvidersManager(createFakeApi());
		const view = await manager.detail("anthropic");
		expect(JSON.stringify(view)).not.toContain("sk-ant-super-secret");
		expect(view).toEqual({
			providerId: "anthropic",
			configured: true,
			enabled: true,
			fields: [{ key: "apiKey", label: "API key", secret: true, required: true }],
		});
	});

	it("keeps non-secret values (baseUrl) and uses configFields for unknown providers", () => {
		const view = toProviderSettingsView({
			id: "custom-provider",
			configured: false,
			apiKey: "custom-secret",
			configValues: {
				apiKey: "custom-secret",
				baseUrl: "https://custom.example.com/v1",
			},
			configFields: [
				{ path: "apiKey", label: "API key", secret: true, required: true, type: "password" },
				{ path: "baseUrl", label: "Base URL", secret: false, type: "url" },
			],
		});
		expect(JSON.stringify(view)).not.toContain("custom-secret");
		expect(view.fields).toEqual([
			{ key: "apiKey", label: "API key", secret: true, required: true },
			{
				key: "baseUrl",
				label: "Base URL",
				secret: false,
				required: false,
				value: "https://custom.example.com/v1",
			},
		]);
	});

	it("saveSettings sends only the changed fields and returns no secret values", async () => {
		const api = createFakeApi();
		const manager = new ProvidersManager(api);
		const result = await manager.saveSettings("openai-native", {
			apiKey: "sk-openai-new-secret",
			baseUrl: "",
		});
		expect(api.saveSettings).toHaveBeenCalledWith({
			providerId: "openai-native",
			apiKey: "sk-openai-new-secret",
		});
		expect(result).toEqual({ saved: true, enabled: true });
		expect(JSON.stringify(result)).not.toContain("sk-openai-new-secret");
	});
});

describe("ProvidersManager mutations", () => {
	it("enables built-in providers via saveSettings when providers.add reports they exist", async () => {
		const add = vi.fn(async () => {
			throw new Error('provider "openai-native" already exists');
		});
		const api = createFakeApi({ add });
		const manager = new ProvidersManager(api);
		await expect(manager.add("openai-native")).resolves.toEqual({
			providerId: "openai-native",
			modelsCount: 0,
		});
		expect(api.saveSettings).toHaveBeenCalledWith({ providerId: "openai-native", enabled: true });
	});

	it("uses providers.add when the catalog has a baseUrl and the hub accepts it", async () => {
		const api = createFakeApi();
		const manager = new ProvidersManager(api);
		await expect(manager.add("openai-native")).resolves.toEqual({
			providerId: "openai-native",
			modelsCount: 3,
		});
		expect(api.add).toHaveBeenCalledWith({
			providerId: "openai-native",
			name: "OpenAI",
			baseUrl: "https://api.openai.com/v1",
		});
	});

	it("dedupes and trims the model list on updateModels", async () => {
		const api = createFakeApi();
		const manager = new ProvidersManager(api);
		const result = await manager.updateModels("anthropic", [
			" claude-sonnet ",
			"claude-opus",
			"claude-sonnet",
			"",
		]);
		expect(api.updateModels).toHaveBeenCalledWith({
			providerId: "anthropic",
			models: ["claude-sonnet", "claude-opus"],
		});
		expect(result).toEqual({ providerId: "anthropic", modelsCount: 2 });
	});

	it("maps the recommended feed onto cline / free / clinePass tiers", async () => {
		const mapped = mapRecommendedModels({
			recommended: [{ id: "anthropic/claude-sonnet", name: "Claude Sonnet", tags: ["NEW"] }],
			free: [{ id: "free/model" }],
			clinePass: [{ id: "anthropic/claude-opus", providerId: "cline" }],
		});
		expect(mapped).toEqual({
			cline: [{ id: "anthropic/claude-sonnet", name: "Claude Sonnet" }],
			free: [{ id: "free/model" }],
			clinePass: [{ id: "anthropic/claude-opus", providerId: "cline" }],
		});
	});
});

describe("account mapping", () => {
	it("maps email and the active organization, dropping tokens and secrets", () => {
		const info = mapAccountInfo({
			authenticated: true,
			email: "dev@example.com",
			accessToken: "secret-access-token",
			refreshToken: "secret-refresh-token",
			organizations: [
				{ id: "org_old", name: "Old Org", active: false },
				{ organizationId: "org_active", name: "Acme", active: true },
			],
		});
		expect(info).toEqual({
			authenticated: true,
			email: "dev@example.com",
			organizationName: "Acme",
			organizationId: "org_active",
		});
		expect(JSON.stringify(info)).not.toContain("secret-");
	});

	it("treats an empty payload as signed out", () => {
		expect(mapAccountInfo(undefined)).toEqual({ authenticated: false });
		expect(mapAccountInfo({})).toEqual({ authenticated: false });
	});

	it("reads account info through cline.account.get_current and degrades on unsupported hubs", async () => {
		const client: ProvidersHubCommandClient = {
			command: vi.fn(async () => ({
				ok: true,
				payload: { user: { email: "me@example.com", apiKey: "leak" } },
			})),
		};
		await expect(fetchAccountInfo(client)).resolves.toEqual({
			authenticated: true,
			email: "me@example.com",
		});
		expect(client.command).toHaveBeenCalledWith("cline.account.get_current", {});

		const unsupported: ProvidersHubCommandClient = {
			command: vi.fn(async () => ({
				ok: false,
				error: { code: "unsupported_command", message: "Unsupported provider command" },
			})),
		};
		await expect(fetchAccountInfo(unsupported)).resolves.toEqual({ authenticated: false });
	});
});
