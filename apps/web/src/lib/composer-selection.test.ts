import type { ProviderCatalogItem, SessionSummary } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import {
	applySelectionPreference,
	autoApproveForSession,
	reasonLevelFromProviderReasoning,
	resolveActiveSessionSelection,
	resolveNewSessionSelection,
} from "./composer-selection";

const openrouter: ProviderCatalogItem = {
	id: "openrouter",
	name: "OpenRouter",
	configured: true,
	models: [
		{ id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek", supportsReasoning: true },
		{ id: "other/model", name: "Other" },
	],
	currentModelId: "deepseek/deepseek-v4.1-flash-1214",
	currentReasoning: { enabled: true, effort: "xhigh" },
};
const ollama: ProviderCatalogItem = {
	id: "ollama",
	name: "Ollama",
	configured: true,
	models: [{ id: "qwen3.8:27b", name: "Qwen" }],
};
const usable = [ollama, openrouter];

describe("composer selection", () => {
	it("maps provider reasoning settings", () => {
		expect(reasonLevelFromProviderReasoning({ enabled: false })).toBe("none");
		expect(reasonLevelFromProviderReasoning({ enabled: true, effort: "xhigh" })).toBe("xhigh");
		expect(reasonLevelFromProviderReasoning({ effort: "minimal" })).toBe("low");
		expect(reasonLevelFromProviderReasoning({ effort: "unknown" })).toBeUndefined();
		expect(reasonLevelFromProviderReasoning(undefined)).toBeUndefined();
	});

	it("reflects the selected session's provider, model and reasoning", () => {
		const session: SessionSummary = {
			sessionId: "s1",
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			source: "vscode",
		};
		expect(
			resolveActiveSessionSelection(session, usable, {
				defaults: { providerId: "ollama", reasonLevel: "low" },
			}),
		).toEqual({
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			reasonLevel: "xhigh",
		});
	});

	it("prefers the session reasonLevel over provider settings", () => {
		const session: SessionSummary = {
			sessionId: "s2",
			providerId: "openrouter",
			modelId: "m",
			reasonLevel: "max",
		};
		expect(resolveActiveSessionSelection(session, usable, undefined).reasonLevel).toBe("max");
	});

	it("falls back to catalog defaults when the session has no recorded values", () => {
		const session: SessionSummary = { sessionId: "s3" };
		expect(
			resolveActiveSessionSelection(session, usable, {
				defaults: { providerId: "ollama", modelId: "qwen3.8:27b", reasonLevel: "medium" },
			}),
		).toEqual({ reasonLevel: "medium" });
	});

	it("seeds new sessions from Cline's current selection (catalog defaults)", () => {
		expect(
			resolveNewSessionSelection(usable, {
				defaults: {
					providerId: "openrouter",
					modelId: "deepseek/deepseek-v4.1-flash-1214",
					reasonLevel: "xhigh",
				},
				lastUsed: { providerId: "ollama", modelId: "qwen3.8:27b" },
			}),
		).toEqual({
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			reasonLevel: "xhigh",
		});
	});

	it("falls back to lastUsed then the first configured provider", () => {
		expect(
			resolveNewSessionSelection(usable, {
				lastUsed: { providerId: "ollama", modelId: "qwen3.8:27b" },
			}),
		).toEqual({ providerId: "ollama", modelId: "qwen3.8:27b" });
		expect(resolveNewSessionSelection(usable, undefined)).toEqual({
			providerId: "ollama",
			modelId: "qwen3.8:27b",
		});
		expect(resolveNewSessionSelection([], undefined)).toEqual({});
	});

	it("uses the provider's configured reasoning when no defaults exist", () => {
		const selection = resolveNewSessionSelection(usable, {
			lastUsed: { providerId: "openrouter" },
		});
		expect(selection.modelId).toBe("deepseek/deepseek-v4.1-flash-1214");
		expect(selection.reasonLevel).toBe("xhigh");
	});
});

describe("mode selection preference", () => {
	const base = { providerId: "ollama", modelId: "qwen3.8:27b", reasonLevel: "none" as const };

	it("returns the base selection unchanged when no preference exists", () => {
		expect(applySelectionPreference(base, undefined, usable)).toEqual(base);
	});

	it("applies a stored provider/model/reasoning preference", () => {
		expect(
			applySelectionPreference(
				base,
				{ providerId: "openrouter", modelId: "other/model", reasonLevel: "high" },
				usable,
			),
		).toEqual({
			providerId: "openrouter",
			modelId: "other/model",
			reasonLevel: "high",
		});
	});

	it("keeps base fields the preference does not specify", () => {
		expect(applySelectionPreference(base, { reasonLevel: "max" }, usable)).toEqual({
			providerId: "ollama",
			modelId: "qwen3.8:27b",
			reasonLevel: "max",
		});
	});

	it("ignores a preferred provider that is not available on this machine", () => {
		expect(
			applySelectionPreference(
				base,
				{ providerId: "missing", modelId: "m", reasonLevel: "low" },
				usable,
			),
		).toEqual({
			providerId: "ollama",
			modelId: "qwen3.8:27b",
			reasonLevel: "low",
		});
	});

	it("falls back to the preferred provider's current model when its model is invalid", () => {
		expect(
			applySelectionPreference(base, { providerId: "openrouter", modelId: "not/embedded" }, usable),
		).toEqual({
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			reasonLevel: "none",
		});
	});
});

describe("auto-approve selection", () => {
	it("reflects the active session's recorded auto-approve policy", () => {
		expect(autoApproveForSession({ sessionId: "s1", autoApproveTools: true }, false)).toBe(true);
		expect(autoApproveForSession({ sessionId: "s2", autoApproveTools: false }, true)).toBe(false);
	});

	it("treats a session without the field (legacy) as asking", () => {
		expect(autoApproveForSession({ sessionId: "s3" }, true)).toBe(false);
	});

	it("uses the fallback for a new session", () => {
		expect(autoApproveForSession(undefined, false)).toBe(false);
		expect(autoApproveForSession(undefined, true)).toBe(true);
	});
});
