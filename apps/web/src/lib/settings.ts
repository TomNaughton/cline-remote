import type { SessionMode } from "./session-options";

/** Compaction strategy choices shared by the composer select and the settings pane. */
export type CompactionChoice = "off" | "basic" | "agentic";

/**
 * App-wide defaults and UI preferences persisted in `localStorage` (per browser/device).
 * New sessions start with these values; the composer can still override them per session.
 */
export interface AppSettings {
	/** Start new sessions with auto-approve tools enabled (tools run without approval). */
	autoApproveTools: boolean;
	/** Allow Cline to spawn subagents in new sessions. */
	enableSubagents: boolean;
	/** Enable Cline's experimental agent teams in new sessions. */
	enableTeams: boolean;
	/** Interaction mode pre-selected for new sessions. */
	defaultMode: SessionMode;
	/** Compaction strategy pre-selected for new sessions. */
	defaultCompaction: CompactionChoice;
	/** On desktop, Enter sends the prompt (Shift+Enter inserts a newline). */
	sendOnEnter: boolean;
}

export const SETTINGS_STORAGE_KEY = "cline-remote.settings";

/** Built-in defaults: auto-approve on, subagents/teams off, Act mode, agentic compaction. */
export const DEFAULT_SETTINGS: AppSettings = {
	autoApproveTools: true,
	enableSubagents: false,
	enableTeams: false,
	defaultMode: "act",
	defaultCompaction: "agentic",
	sendOnEnter: true,
};

const COMPACTION_CHOICES: readonly CompactionChoice[] = ["off", "basic", "agentic"];

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function isCompactionChoice(value: unknown): value is CompactionChoice {
	return typeof value === "string" && (COMPACTION_CHOICES as readonly string[]).includes(value);
}

/**
 * Coerces unknown JSON into a complete settings object: missing or invalid fields fall back to
 * {@link DEFAULT_SETTINGS}. Agent teams stay off while auto-approve is enabled (they are
 * unavailable in yolo mode).
 */
export function sanitizeSettings(value: unknown): AppSettings {
	const settings: AppSettings = { ...DEFAULT_SETTINGS };
	const record = asRecord(value);
	if (record === undefined) return settings;
	if (typeof record.autoApproveTools === "boolean") {
		settings.autoApproveTools = record.autoApproveTools;
	}
	if (typeof record.enableSubagents === "boolean") {
		settings.enableSubagents = record.enableSubagents;
	}
	if (typeof record.enableTeams === "boolean") settings.enableTeams = record.enableTeams;
	if (record.defaultMode === "act" || record.defaultMode === "plan") {
		settings.defaultMode = record.defaultMode;
	}
	if (isCompactionChoice(record.defaultCompaction)) {
		settings.defaultCompaction = record.defaultCompaction;
	}
	if (typeof record.sendOnEnter === "boolean") settings.sendOnEnter = record.sendOnEnter;
	if (settings.autoApproveTools) settings.enableTeams = false;
	return settings;
}

function browserStorage(): Storage | undefined {
	if (typeof window === "undefined") return undefined;
	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

/**
 * Reads the persisted settings. Missing/corrupt/unavailable storage yields
 * {@link DEFAULT_SETTINGS} and never throws.
 */
export function loadSettings(): AppSettings {
	const storage = browserStorage();
	if (storage === undefined) return { ...DEFAULT_SETTINGS };
	let raw: string | null;
	try {
		raw = storage.getItem(SETTINGS_STORAGE_KEY);
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
	if (raw === null) return { ...DEFAULT_SETTINGS };
	try {
		return sanitizeSettings(JSON.parse(raw));
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
}

/** Persists the settings; invalid fields are dropped. Returns the sanitized settings. */
export function saveSettings(settings: AppSettings): AppSettings {
	const sanitized = sanitizeSettings(settings);
	const storage = browserStorage();
	if (storage === undefined) return sanitized;
	try {
		storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(sanitized));
	} catch {
		// Storage unavailable (private mode / quota): settings still apply for this page.
	}
	return sanitized;
}
