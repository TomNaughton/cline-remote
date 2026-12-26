import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderCatalogDefaults, ReasonLevel } from "@cline-remote/protocol";

/**
 * Helpers that derive the web composer's default provider/model/reasoning selection from Cline's
 * own on-disk state.
 *
 * The VS Code extension keeps its current selection in `<dataDir>/globalState.json`
 * (`actModeApiProvider`, `actMode<Provider>ModelId`, `actModeReasoningEffort`) and its per-provider
 * model/reasoning settings in `<dataDir>/settings/providers.json` (`providers[id].settings`).
 * Neither file records Cline's `lastUsedProvider`, so `ProviderSettingsManager`'s last-used lookup
 * returns nothing for machines that are driven from VS Code — which is why the composer used to
 * fall back to an arbitrary provider.
 */

/** Per-provider slice of `providers.json` settings relevant to defaults. */
export interface ProviderSettingsSlice {
	model?: unknown;
	reasoning?: { enabled?: unknown; effort?: unknown };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(source: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = source?.[key];
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/** Maps a Cline reasoning effort onto the protocol's {@link ReasonLevel}. */
export function normalizeReasonEffort(value: unknown): ReasonLevel | undefined {
	if (typeof value !== "string") return undefined;
	switch (value.trim().toLowerCase()) {
		case "none":
			return "none";
		case "minimal":
		case "low":
			return "low";
		case "medium":
			return "medium";
		case "high":
			return "high";
		case "xhigh":
			return "xhigh";
		case "max":
			return "max";
		default:
			return undefined;
	}
}

/**
 * Resolves the reasoning level from a Cline provider `reasoning` settings object
 * (`{ enabled, effort }`). `enabled: false` means reasoning is off (`"none"`).
 */
export function reasonLevelFromReasoning(
	reasoning: ProviderSettingsSlice["reasoning"],
): ReasonLevel | undefined {
	if (reasoning === undefined) return undefined;
	if (reasoning.enabled === false) return "none";
	return normalizeReasonEffort(reasoning.effort);
}

function normalizeProviderKey(providerId: string): string {
	return providerId.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

/** Finds the `actMode<Provider>ModelId` value stored for a provider in `globalState.json`. */
export function modelIdFromGlobalState(
	globalState: Record<string, unknown> | undefined,
	providerId: string,
): string | undefined {
	if (globalState === undefined) return undefined;
	const wanted = normalizeProviderKey(providerId);
	for (const [key, value] of Object.entries(globalState)) {
		if (typeof value !== "string" || value.trim().length === 0) continue;
		if (!key.startsWith("actMode") || !key.endsWith("ModelId")) continue;
		const providerKey = key.slice("actMode".length, key.length - "ModelId".length);
		if (normalizeProviderKey(providerKey) === wanted) return value.trim();
	}
	return undefined;
}

export interface ProviderDefaultsInput {
	/** Parsed `<dataDir>/globalState.json` (VS Code extension state), when readable. */
	globalState?: Record<string, unknown>;
	/** Per-provider settings from `providers.json`, when configured. */
	providerSettings?: Record<string, ProviderSettingsSlice | undefined>;
	/** `ProviderSettingsManager` last-used selection, when recorded. */
	lastUsed?: { providerId?: string; modelId?: string };
}

/**
 * Computes composer defaults for a new session. Precedence:
 *
 * 1. VS Code's act-mode selection in `globalState.json` (provider) with the provider's configured
 *    model/reasoning from `providers.json`;
 * 2. the provider settings manager's last-used selection;
 * 3. nothing (callers fall back to the first configured provider).
 */
export function buildProviderDefaults(
	input: ProviderDefaultsInput,
): ProviderCatalogDefaults | undefined {
	const { globalState, providerSettings, lastUsed } = input;
	const providerId = stringField(globalState, "actModeApiProvider") ?? lastUsed?.providerId;
	if (providerId === undefined) return undefined;

	const settings = providerSettings?.[providerId];
	const modelId =
		stringField(settings as Record<string, unknown> | undefined, "model") ??
		modelIdFromGlobalState(globalState, providerId) ??
		(lastUsed?.providerId === providerId ? lastUsed.modelId : undefined);

	const reasonLevel =
		normalizeReasonEffort(globalState?.actModeReasoningEffort) ??
		reasonLevelFromReasoning(settings?.reasoning);

	const defaults: ProviderCatalogDefaults = { providerId };
	if (modelId !== undefined) defaults.modelId = modelId;
	if (reasonLevel !== undefined) defaults.reasonLevel = reasonLevel;
	return defaults;
}

/** The default Cline data dir: `CLINE_DATA_DIR` or `~/.cline/data` (Cline's own default). */
export function defaultClineDataDir(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.CLINE_DATA_DIR?.trim();
	if (configured !== undefined && configured.length > 0) return configured;
	return join(homedir(), ".cline", "data");
}

/** Reads `<dataDir>/globalState.json` (best-effort; `undefined` when missing or malformed). */
export function readGlobalState(dataDir: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(dataDir, "globalState.json"), "utf8"));
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}
