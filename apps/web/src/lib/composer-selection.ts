import type {
	ProviderCatalogDefaults,
	ProviderCatalogItem,
	ProviderReasoningSettings,
	ReasonLevel,
	SessionSummary,
} from "@cline-remote/protocol";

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
