import type {
	ProviderCatalogDefaults,
	ProviderCatalogItem,
	ProviderReasoningSettings,
	ReasonLevel,
	SessionSummary,
} from "@cline-remote/protocol";
import type { ModeModelPreference } from "./session-options";

const REASON_LEVELS: readonly ReasonLevel[] = ["none", "low", "medium", "high", "xhigh", "max"];

function isReasonLevel(value: unknown): value is ReasonLevel {
	return typeof value === "string" && (REASON_LEVELS as readonly string[]).includes(value);
}

/**
 * Maps Cline provider `reasoning` settings (`{ enabled, effort }`) onto a protocol level.
 * `enabled: false` → `"none"`; `minimal` → `"low"` (not a sendable effort).
 */
export function reasonLevelFromProviderReasoning(
	reasoning: ProviderReasoningSettings | undefined,
): ReasonLevel | undefined {
	if (reasoning === undefined) return undefined;
	if (reasoning.enabled === false) return "none";
	const effort = reasoning.effort?.trim().toLowerCase();
	if (effort === undefined || effort.length === 0) return undefined;
	if (effort === "minimal") return "low";
	return isReasonLevel(effort) ? effort : undefined;
}

export interface CatalogSelectionSource {
	defaults?: ProviderCatalogDefaults;
	lastUsed?: { providerId?: string; modelId?: string };
}

export interface ComposerSelection {
	providerId?: string;
	modelId?: string;
	reasonLevel?: ReasonLevel;
}

/**
 * Dropdown selection for the currently selected session: the session's recorded provider/model,
 * with reasoning taken from the session metadata, then the provider's configured reasoning, then
 * the catalog defaults. Undefined fields mean "keep the current value".
 */
export function resolveActiveSessionSelection(
	session: SessionSummary,
	catalogProviders: readonly ProviderCatalogItem[],
	catalog: CatalogSelectionSource | undefined,
): ComposerSelection {
	const selection: ComposerSelection = {};
	if (session.providerId !== undefined) selection.providerId = session.providerId;
	if (session.modelId !== undefined) selection.modelId = session.modelId;
	const provider = catalogProviders.find((item) => item.id === session.providerId);
	const reasonLevel =
		session.reasonLevel ??
		reasonLevelFromProviderReasoning(provider?.currentReasoning) ??
		catalog?.defaults?.reasonLevel;
	if (reasonLevel !== undefined) selection.reasonLevel = reasonLevel;
	return selection;
}

/**
 * Auto-approve value the composer checkbox should show for the active session. A session
 * without the field (legacy / another client) asks for approval, matching the agent's
 * interpretation; no active session (new session) uses `fallback`.
 */
export function autoApproveForSession(
	session: SessionSummary | undefined,
	fallback: boolean,
): boolean {
	if (session === undefined) return fallback;
	return session.autoApproveTools === true;
}

/**
 * Dropdown selection for a new session: Cline's current selection (catalog `defaults`, derived
 * from the VS Code extension's globalState.json), then the provider settings manager's `lastUsed`,
 * then the first configured provider with its configured model/reasoning.
 */
export function resolveNewSessionSelection(
	usableProviders: readonly ProviderCatalogItem[],
	catalog: CatalogSelectionSource | undefined,
): ComposerSelection {
	const selection: ComposerSelection = {};
	const usable = (providerId: string | undefined): string | undefined =>
		providerId !== undefined && usableProviders.some((provider) => provider.id === providerId)
			? providerId
			: undefined;
	const providerId =
		usable(catalog?.defaults?.providerId) ??
		usable(catalog?.lastUsed?.providerId) ??
		usableProviders[0]?.id;
	if (providerId === undefined) return selection;
	selection.providerId = providerId;
	const provider = usableProviders.find((item) => item.id === providerId);
	const embedded = provider?.models ?? [];
	const fitsProvider = (modelId: string | undefined): string | undefined =>
		modelId !== undefined &&
		(embedded.length === 0 || embedded.some((model) => model.id === modelId))
			? modelId
			: undefined;
	const modelId =
		fitsProvider(catalog?.defaults?.modelId) ??
		fitsProvider(catalog?.lastUsed?.modelId) ??
		provider?.currentModelId ??
		embedded[0]?.id;
	if (modelId !== undefined) selection.modelId = modelId;
	const reasonLevel =
		catalog?.defaults?.reasonLevel ?? reasonLevelFromProviderReasoning(provider?.currentReasoning);
	if (reasonLevel !== undefined) selection.reasonLevel = reasonLevel;
	return selection;
}

/**
 * Applies a stored per-mode preference (provider/model/reasoning) over a base selection.
 * Preference fields that are missing keep the base value; a preferred provider that is not
 * available on this machine is ignored; a preferred model that does not belong to the chosen
 * provider falls back to that provider's configured/first model.
 */
export function applySelectionPreference(
	base: ComposerSelection,
	preference: ModeModelPreference | undefined,
	usableProviders: readonly ProviderCatalogItem[],
): ComposerSelection {
	if (preference === undefined) return base;
	const usable = (providerId: string | undefined): string | undefined =>
		providerId !== undefined && usableProviders.some((provider) => provider.id === providerId)
			? providerId
			: undefined;
	const providerId = usable(preference.providerId) ?? base.providerId;
	if (providerId === undefined) return base;
	const provider = usableProviders.find((item) => item.id === providerId);
	const embedded = provider?.models ?? [];
	const fitsProvider = (modelId: string | undefined): string | undefined =>
		modelId !== undefined &&
		(embedded.length === 0 || embedded.some((model) => model.id === modelId))
			? modelId
			: undefined;
	const providerChanged = providerId !== base.providerId;
	const modelId =
		fitsProvider(preference.modelId) ??
		(providerChanged
			? (fitsProvider(provider?.currentModelId) ?? embedded[0]?.id)
			: (fitsProvider(base.modelId) ?? base.modelId));
	const reasonLevel = preference.reasonLevel ?? base.reasonLevel;
	const selection: ComposerSelection = { ...base, providerId };
	if (modelId !== undefined) selection.modelId = modelId;
	else delete selection.modelId;
	if (reasonLevel !== undefined) selection.reasonLevel = reasonLevel;
	else delete selection.reasonLevel;
	return selection;
}
