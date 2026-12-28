import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	loadSessionOptions,
	preferenceForMode,
	SESSION_OPTIONS_STORAGE_PREFIX,
	saveSessionOptions,
} from "./session-options";

function memoryStorage(): Storage {
	const items = new Map<string, string>();
	return {
		get length() {
			return items.size;
		},
		clear: () => items.clear(),
		getItem: (key) => items.get(key) ?? null,
		key: (index) => [...items.keys()][index] ?? null,
		removeItem: (key) => {
			items.delete(key);
		},
		setItem: (key, value) => {
			items.set(key, value);
		},
	};
}

describe("session options storage", () => {
	let storage: Storage;

	beforeEach(() => {
		storage = memoryStorage();
		vi.stubGlobal("window", { localStorage: storage });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("returns defaults when nothing is stored or no machine is selected", () => {
		expect(loadSessionOptions("m1")).toEqual({});
		expect(loadSessionOptions(undefined)).toEqual({});
	});

	it("round-trips preferences per machine", () => {
		saveSessionOptions("m1", {
			act: { providerId: "openrouter", modelId: "model-act", reasonLevel: "high" },
			plan: { providerId: "ollama", modelId: "qwen3.8:27b", reasonLevel: "none" },
			systemPrompt: "Be brief.",
			maxIterations: 12,
		});
		saveSessionOptions("m2", { act: { providerId: "anthropic", modelId: "claude-sonnet-4" } });

		expect(loadSessionOptions("m1")).toEqual({
			act: { providerId: "openrouter", modelId: "model-act", reasonLevel: "high" },
			plan: { providerId: "ollama", modelId: "qwen3.8:27b", reasonLevel: "none" },
			systemPrompt: "Be brief.",
			maxIterations: 12,
		});
		expect(loadSessionOptions("m2")).toEqual({
			act: { providerId: "anthropic", modelId: "claude-sonnet-4" },
		});
		expect(loadSessionOptions("m3")).toEqual({});
		expect(storage.getItem(`${SESSION_OPTIONS_STORAGE_PREFIX}m1`)).not.toBeNull();
	});

	it("tolerates corrupt JSON and drops invalid fields", () => {
		storage.setItem(`${SESSION_OPTIONS_STORAGE_PREFIX}m1`, "{not json");
		expect(loadSessionOptions("m1")).toEqual({});

		storage.setItem(`${SESSION_OPTIONS_STORAGE_PREFIX}m1`, "[1,2,3]");
		expect(loadSessionOptions("m1")).toEqual({});

		storage.setItem(
			`${SESSION_OPTIONS_STORAGE_PREFIX}m1`,
			JSON.stringify({
				act: { providerId: 42, modelId: "", reasonLevel: "turbo" },
				plan: { providerId: "ollama", reasonLevel: "low" },
				systemPrompt: 7,
				maxIterations: 0,
			}),
		);
		expect(loadSessionOptions("m1")).toEqual({
			plan: { providerId: "ollama", reasonLevel: "low" },
		});

		storage.setItem(
			`${SESSION_OPTIONS_STORAGE_PREFIX}m1`,
			JSON.stringify({ maxIterations: 2.5, systemPrompt: "", act: "nope" }),
		);
		expect(loadSessionOptions("m1")).toEqual({});
	});

	it("does not throw when storage is unavailable", () => {
		vi.stubGlobal("window", undefined);
		expect(loadSessionOptions("m1")).toEqual({});
		expect(() => saveSessionOptions("m1", { systemPrompt: "x" })).not.toThrow();
	});
});

describe("preferenceForMode", () => {
	it("returns the preference stored for the requested mode", () => {
		const options = {
			act: { providerId: "openrouter", modelId: "a" },
			plan: { providerId: "ollama", modelId: "b", reasonLevel: "high" as const },
		};
		expect(preferenceForMode(options, "act")).toEqual({ providerId: "openrouter", modelId: "a" });
		expect(preferenceForMode(options, "plan")).toEqual({
			providerId: "ollama",
			modelId: "b",
			reasonLevel: "high",
		});
	});

	it("returns undefined when the mode has no usable preference", () => {
		expect(preferenceForMode({}, "plan")).toBeUndefined();
		expect(preferenceForMode({ act: {} }, "act")).toBeUndefined();
		expect(preferenceForMode({ systemPrompt: "x", maxIterations: 3 }, "plan")).toBeUndefined();
	});
});
