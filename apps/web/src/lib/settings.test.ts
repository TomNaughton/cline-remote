import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SETTINGS,
	loadSettings,
	SETTINGS_STORAGE_KEY,
	sanitizeSettings,
	saveSettings,
} from "./settings";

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

describe("app settings storage", () => {
	let storage: Storage;

	beforeEach(() => {
		storage = memoryStorage();
		vi.stubGlobal("window", { localStorage: storage });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("defaults to auto-approve on and subagents/teams off", () => {
		expect(loadSettings()).toEqual({
			autoApproveTools: true,
			enableSubagents: false,
			enableTeams: false,
			defaultMode: "act",
			defaultCompaction: "agentic",
			sendOnEnter: true,
		});
		expect(DEFAULT_SETTINGS.autoApproveTools).toBe(true);
		expect(DEFAULT_SETTINGS.enableSubagents).toBe(false);
		expect(loadSettings()).not.toBe(DEFAULT_SETTINGS);
	});

	it("round-trips settings", () => {
		saveSettings({
			autoApproveTools: false,
			enableSubagents: true,
			enableTeams: true,
			defaultMode: "plan",
			defaultCompaction: "basic",
			sendOnEnter: false,
		});

		expect(loadSettings()).toEqual({
			autoApproveTools: false,
			enableSubagents: true,
			enableTeams: true,
			defaultMode: "plan",
			defaultCompaction: "basic",
			sendOnEnter: false,
		});
		expect(storage.getItem(SETTINGS_STORAGE_KEY)).not.toBeNull();
	});

	it("keeps agent teams off while auto-approve is enabled", () => {
		const saved = saveSettings({ ...DEFAULT_SETTINGS, enableTeams: true });
		expect(saved.autoApproveTools).toBe(true);
		expect(saved.enableTeams).toBe(false);
		expect(loadSettings().enableTeams).toBe(false);

		const teamsWithApproval = saveSettings({
			...DEFAULT_SETTINGS,
			autoApproveTools: false,
			enableTeams: true,
		});
		expect(teamsWithApproval.enableTeams).toBe(true);
	});

	it("tolerates corrupt JSON and drops invalid fields", () => {
		storage.setItem(SETTINGS_STORAGE_KEY, "{not json");
		expect(loadSettings()).toEqual(DEFAULT_SETTINGS);

		storage.setItem(SETTINGS_STORAGE_KEY, "[1,2,3]");
		expect(loadSettings()).toEqual(DEFAULT_SETTINGS);

		storage.setItem(
			SETTINGS_STORAGE_KEY,
			JSON.stringify({
				autoApproveTools: "yes",
				enableSubagents: 1,
				enableTeams: true,
				defaultMode: "turbo",
				defaultCompaction: "turbo",
				sendOnEnter: null,
			}),
		);
		// autoApproveTools falls back to true, which also forces teams off.
		expect(loadSettings()).toEqual({
			...DEFAULT_SETTINGS,
			enableTeams: false,
		});
	});

	it("sanitizes partial objects", () => {
		expect(sanitizeSettings({ enableSubagents: true })).toEqual({
			...DEFAULT_SETTINGS,
			enableSubagents: true,
		});
		expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
	});

	it("does not throw when storage is unavailable", () => {
		vi.stubGlobal("window", undefined);
		expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
		expect(() => saveSettings({ ...DEFAULT_SETTINGS, sendOnEnter: false })).not.toThrow();
		expect(saveSettings({ ...DEFAULT_SETTINGS, sendOnEnter: false }).sendOnEnter).toBe(false);
	});
});
