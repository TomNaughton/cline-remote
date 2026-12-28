import type { ReasonLevel } from "@cline-remote/protocol";

/** Interaction modes that keep their own preferred provider/model/reasoning. */
export type SessionMode = "act" | "plan";

/**
 * Per-machine session preferences persisted in `localStorage`:
 * provider/model/reasoning for each mode (like Cline's "different models for Plan and Act"),
 * plus the optional system-prompt override and iteration cap for new sessions.
 */
export interface ModeModelPreference {
	providerId?: string;
	modelId?: string;
	reasonLevel?: ReasonLevel;
}

export interface SessionOptions {
	act?: ModeModelPreference;
	plan?: ModeModelPreference;
	/** Replaces Cline's default system prompt when set (new sessions only). */
	systemPrompt?: string;
	/** Iteration cap for new sessions; absent means Cline's default. */
	maxIterations?: number;
}

export const SESSION_OPTIONS_STORAGE_PREFIX = "cline-remote:session-options:";

const REASON_LEVELS: readonly ReasonLevel[] = ["none", "low", "medium", "high", "xhigh", "max"];

function isReasonLevel(value: unknown): value is ReasonLevel {
	return typeof value === "string" && (REASON_LEVELS as readonly string[]).includes(value);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function sanitizePreference(value: unknown): ModeModelPreference | undefined {
	const record = asRecord(value);
	if (record === undefined) return undefined;
	const preference: ModeModelPreference = {};
	const providerId = nonEmptyString(record.providerId);
	const modelId = nonEmptyString(record.modelId);
	if (providerId !== undefined) preference.providerId = providerId;
	if (modelId !== undefined) preference.modelId = modelId;
	if (isReasonLevel(record.reasonLevel)) preference.reasonLevel = record.reasonLevel;
	return Object.keys(preference).length > 0 ? preference : undefined;
}

function sanitizeOptions(value: unknown): SessionOptions {
	const record = asRecord(value);
	if (record === undefined) return {};
	const options: SessionOptions = {};
	const act = sanitizePreference(record.act);
	const plan = sanitizePreference(record.plan);
	if (act !== undefined) options.act = act;
	if (plan !== undefined) options.plan = plan;
	const systemPrompt = nonEmptyString(record.systemPrompt);
	if (systemPrompt !== undefined) options.systemPrompt = systemPrompt;
	const maxIterations = record.maxIterations;
	if (typeof maxIterations === "number" && Number.isInteger(maxIterations) && maxIterations >= 1) {
		options.maxIterations = maxIterations;
	}
	return options;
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
 * Reads the persisted options for a machine. Missing/corrupt/unavailable storage yields `{}`
 * (all Cline defaults) and never throws.
 */
export function loadSessionOptions(machineId: string | undefined): SessionOptions {
	if (machineId === undefined) return {};
	const storage = browserStorage();
	if (storage === undefined) return {};
	let raw: string | null;
	try {
		raw = storage.getItem(`${SESSION_OPTIONS_STORAGE_PREFIX}${machineId}`);
	} catch {
		return {};
	}
	if (raw === null) return {};
	try {
		return sanitizeOptions(JSON.parse(raw));
	} catch {
		return {};
	}
}

/** Persists the options for a machine; invalid fields are dropped. Never throws. */
export function saveSessionOptions(machineId: string, options: SessionOptions): void {
	const storage = browserStorage();
	if (storage === undefined) return;
	try {
		storage.setItem(
			`${SESSION_OPTIONS_STORAGE_PREFIX}${machineId}`,
			JSON.stringify(sanitizeOptions(options)),
		);
	} catch {
		// Storage unavailable (private mode / quota): preferences still apply for this page.
	}
}

/** The stored provider/model/reasoning preference for one mode, or undefined when none is set. */
export function preferenceForMode(
	options: SessionOptions,
	mode: SessionMode,
): ModeModelPreference | undefined {
	return sanitizePreference(options[mode]);
}
