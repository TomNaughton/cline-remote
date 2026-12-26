import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildProviderDefaults,
	defaultClineDataDir,
	modelIdFromGlobalState,
	normalizeReasonEffort,
	readGlobalState,
	reasonLevelFromReasoning,
} from "./provider-defaults.js";

describe("provider defaults", () => {
	it("normalizes reasoning effort values", () => {
		expect(normalizeReasonEffort("xhigh")).toBe("xhigh");
		expect(normalizeReasonEffort(" MAX ")).toBe("max");
		expect(normalizeReasonEffort("minimal")).toBe("low");
		expect(normalizeReasonEffort("none")).toBe("none");
		expect(normalizeReasonEffort("bogus")).toBeUndefined();
		expect(normalizeReasonEffort(undefined)).toBeUndefined();
	});

	it("maps provider reasoning settings", () => {
		expect(reasonLevelFromReasoning({ enabled: false, effort: "high" })).toBe("none");
		expect(reasonLevelFromReasoning({ enabled: true, effort: "xhigh" })).toBe("xhigh");
		expect(reasonLevelFromReasoning({ effort: "medium" })).toBe("medium");
		expect(reasonLevelFromReasoning({ enabled: true })).toBeUndefined();
		expect(reasonLevelFromReasoning(undefined)).toBeUndefined();
	});

	it("finds the act-mode model id for a provider in global state", () => {
		const state = {
			actModeOpenRouterModelId: "deepseek/deepseek-v4.1-flash-1214",
			planModeOpenRouterModelId: "other",
		};
		expect(modelIdFromGlobalState(state, "openrouter")).toBe("deepseek/deepseek-v4.1-flash-1214");
		expect(modelIdFromGlobalState(state, "anthropic")).toBeUndefined();
		expect(modelIdFromGlobalState(undefined, "openrouter")).toBeUndefined();
	});

	it("prefers VS Code global state and provider settings for defaults", () => {
		const defaults = buildProviderDefaults({
			globalState: {
				actModeApiProvider: "openrouter",
				actModeOpenRouterModelId: "deepseek/deepseek-v4.1-flash-1214",
				actModeReasoningEffort: "xhigh",
			},
			providerSettings: {
				openrouter: {
					model: "deepseek/deepseek-v4.1-flash-1214",
					reasoning: { enabled: true, effort: "xhigh" },
				},
			},
			lastUsed: { providerId: "ollama", modelId: "qwen3.8:27b" },
		});
		expect(defaults).toEqual({
			providerId: "openrouter",
			modelId: "deepseek/deepseek-v4.1-flash-1214",
			reasonLevel: "xhigh",
		});
	});

	it("falls back to lastUsed when no global state exists", () => {
		expect(
			buildProviderDefaults({
				lastUsed: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
			}),
		).toEqual({ providerId: "anthropic", modelId: "claude-sonnet-4-5" });
		expect(buildProviderDefaults({})).toBeUndefined();
	});

	it("uses the provider's reasoning settings when global state has no effort", () => {
		const defaults = buildProviderDefaults({
			globalState: { actModeApiProvider: "anthropic" },
			providerSettings: {
				anthropic: { model: "claude-sonnet-4-5", reasoning: { enabled: false } },
			},
		});
		expect(defaults).toEqual({
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			reasonLevel: "none",
		});
	});

	it("reads globalState.json from a data dir (and tolerates missing files)", () => {
		const dir = mkdtempSync(join(tmpdir(), "cline-remote-defaults-"));
		try {
			expect(readGlobalState(dir)).toBeUndefined();
			writeFileSync(
				join(dir, "globalState.json"),
				JSON.stringify({ actModeApiProvider: "openrouter" }),
			);
			expect(readGlobalState(dir)).toEqual({ actModeApiProvider: "openrouter" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		expect(defaultClineDataDir({ CLINE_DATA_DIR: " /custom/data " })).toBe("/custom/data");
		expect(defaultClineDataDir({})).toContain(".cline");
	});
});
