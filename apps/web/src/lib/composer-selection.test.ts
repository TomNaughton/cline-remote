import type { ProviderCatalogItem, SessionSummary } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import {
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
