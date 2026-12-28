/** Pure formatting helpers shared by the web UI. No React or DOM specifics beyond Web APIs. */

/** Formats a timestamp as a compact relative string ("just now", "5s ago", "3m ago", ...). */
export function formatRelativeTime(ts: number | undefined, now: number = Date.now()): string {
	if (ts === undefined || !Number.isFinite(ts)) return "";
	const seconds = Math.max(0, Math.floor((now - ts) / 1000));
	if (seconds < 5) return "just now";
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 7) return `${days}d ago`;
	return new Date(ts).toLocaleDateString();
}

/** Formats a dollar amount: 4 decimals below one cent, otherwise 2 (`$0.0023`, `$1.50`). */
export function formatCost(n: number | undefined): string {
	if (n === undefined || !Number.isFinite(n)) return "";
	if (n === 0) return "$0.00";
	if (Math.abs(n) < 0.01) return `$${n.toFixed(4)}`;
	return `$${n.toFixed(2)}`;
}

/** Formats a token count compactly (`999`, `1.2k`, `2M`). */
export function formatTokens(n: number | undefined): string {
	if (n === undefined || !Number.isFinite(n)) return "";
	const abs = Math.abs(n);
	const compact = (value: number, suffix: string): string =>
		`${value.toFixed(1).replace(/\.0$/, "")}${suffix}`;
	if (abs < 1_000) return String(Math.round(n));
	if (abs < 1_000_000) return compact(n / 1_000, "k");
	if (abs < 1_000_000_000) return compact(n / 1_000_000, "M");
	return compact(n / 1_000_000_000, "B");
}

/** Fallback input budget used by the context meter when the model reports no context window. */
export const DEFAULT_MAX_INPUT_TOKENS = 128_000;

/**
 * Formats a context-usage summary (`"12.4k / 200k · 6 %"`). Returns `""` when the used count is
 * unknown or the max is missing/invalid, so callers can hide the meter.
 */
export function formatContextUsage(used: number | undefined, max: number | undefined): string {
	if (used === undefined || !Number.isFinite(used) || used < 0) return "";
	if (max === undefined || !Number.isFinite(max) || max <= 0) return "";
	const percent = Math.max(0, Math.round((used / max) * 100));
	return `${formatTokens(used)} / ${formatTokens(max)} · ${percent} %`;
}

/** Truncates `s` to at most `n` characters, ending with `…` when shortened. */
export function truncate(s: string, n: number): string {
	if (n <= 0) return "";
	if (s.length <= n) return s;
	if (n === 1) return "…";
	return `${s.slice(0, n - 1)}…`;
}

/** Shortens an id for display (first 8 characters). */
export function shortId(id: string): string {
	return id.length <= 8 ? id : id.slice(0, 8);
}

function serializeJson(value: unknown): string {
	if (value === undefined) return "";
	try {
		const json = JSON.stringify(value, null, 2);
		if (json !== undefined) return json;
	} catch {
		// Circular structures / BigInt: fall through to String().
	}
	try {
		return String(value);
	} catch {
		return "";
	}
}

/**
 * Pretty-prints a value as indented JSON. Returns `""` for `undefined` and falls back to
 * `String(value)` for non-serializable values. When `maxBytes` is given the result is cut to at
 * most that many UTF-8 bytes (the UI appends its own "show all" affordance).
 */
export function prettyJson(value: unknown, maxBytes?: number): string {
	const text = serializeJson(value);
	if (maxBytes === undefined || maxBytes < 0) return text;
	if (text.length <= maxBytes) return text;
	if (typeof TextEncoder === "undefined" || typeof TextDecoder === "undefined") {
		return text.slice(0, maxBytes);
	}
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= maxBytes) return text;
	// Drop any replacement character produced by cutting a multi-byte sequence in half.
	return new TextDecoder("utf-8").decode(bytes.slice(0, maxBytes)).replace(/\uFFFD+$/, "");
}
