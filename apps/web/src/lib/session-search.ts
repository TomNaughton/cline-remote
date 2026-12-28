import type { SessionSearchHit, SessionSummary } from "@cline-remote/protocol";
import { pathBasename } from "./workspace-browse";

/** Toast shown (once per machine) when the hub has no content-search index. */
export const SEARCH_UNAVAILABLE_TOAST = "Content search is unavailable on this hub.";

const SEARCH_UNAVAILABLE_PATTERN = /search unavailable/i;

/** True when a search failure means the hub cannot answer content search (use the local filter). */
export function isSearchUnavailableError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return SEARCH_UNAVAILABLE_PATTERN.test(message);
}

/** Lowercased, de-duplicated whitespace tokens of a search query. */
function searchTokens(query: string): string[] {
	const seen = new Set<string>();
	const tokens: string[] = [];
	for (const part of query.trim().toLowerCase().split(/\s+/)) {
		if (part.length === 0 || seen.has(part)) continue;
		seen.add(part);
		tokens.push(part);
	}
	return tokens;
}

/** Everything the sidebar shows for a session, joined for case-insensitive matching. */
function sessionSearchHaystack(session: SessionSummary): string {
	const workspaceRoot = session.workspaceRoot?.trim() ?? "";
	return [
		session.title ?? "",
		session.sessionId,
		workspaceRoot.length > 0 ? pathBasename(workspaceRoot) : "",
		session.providerId ?? "",
		session.modelId ?? "",
		session.status ?? "",
	]
		.join(" ")
		.toLowerCase();
}

function matchesSession(session: SessionSummary, tokens: readonly string[]): boolean {
	const haystack = sessionSearchHaystack(session);
	return tokens.every((token) => haystack.includes(token));
}

/**
 * Instant sidebar filter: case-insensitive match on what each row shows (title, session id,
 * workspace folder name, provider/model, status). Every whitespace-separated query token must
 * match. A blank query returns the sessions unchanged (in sidebar order).
 */
export function filterSessionsLocal(
	sessions: readonly SessionSummary[],
	query: string,
): SessionSummary[] {
	const tokens = searchTokens(query);
	if (tokens.length === 0) return [...sessions];
	return sessions.filter((session) => matchesSession(session, tokens));
}

/** A sidebar row for a search query: a session summary plus its best hub content hit, if any. */
export interface SessionSearchRow {
	session: SessionSummary;
	/** Best-scoring hub content hit for this session (absent for local-only matches). */
	hit?: SessionSearchHit;
}

function betterHit(candidate: SessionSearchHit, current: SessionSearchHit | undefined): boolean {
	if (current === undefined) return true;
	if (candidate.score !== current.score) return candidate.score > current.score;
	return candidate.ordinal < current.ordinal;
}

function startedAtMs(startedAt: string | undefined): number {
	if (startedAt === undefined) return 0;
	const parsed = Date.parse(startedAt);
	return Number.isFinite(parsed) ? parsed : 0;
}

/** Minimal row for a session outside the loaded list (e.g. an older session found by content). */
function minimalSessionFromHit(hit: SessionSearchHit): SessionSummary {
	const session: SessionSummary = { sessionId: hit.sessionId };
	const title = hit.title?.trim() ?? "";
	if (title.length > 0) session.title = title;
	const workspaceRoot = hit.workspaceRoot?.trim() ?? "";
	if (workspaceRoot.length > 0) session.workspaceRoot = workspaceRoot;
	const startedAt = startedAtMs(hit.startedAt);
	if (startedAt > 0) session.createdAt = startedAt;
	return session;
}

/**
 * Merges the local sidebar filter with ranked hub content hits:
 * - loaded sessions keep sidebar order (newest first) — a session matches when its visible
 *   fields match the query or the hub found its transcript content;
 * - multiple hits for one session collapse to the best score (ties prefer the earlier message);
 * - hits for sessions outside the loaded list become minimal rows appended newest-first.
 */
export function mergeSearchHits(
	sessions: readonly SessionSummary[],
	hits: readonly SessionSearchHit[],
	query: string,
): SessionSearchRow[] {
	const tokens = searchTokens(query);
	if (tokens.length === 0) return sessions.map((session) => ({ session }));

	const bestHitBySession = new Map<string, SessionSearchHit>();
	for (const hit of hits) {
		if (betterHit(hit, bestHitBySession.get(hit.sessionId))) {
			bestHitBySession.set(hit.sessionId, hit);
		}
	}

	const loadedIds = new Set<string>();
	const rows: SessionSearchRow[] = [];
	for (const session of sessions) {
		loadedIds.add(session.sessionId);
		const hit = bestHitBySession.get(session.sessionId);
		if (!matchesSession(session, tokens) && hit === undefined) continue;
		rows.push(hit !== undefined ? { session, hit } : { session });
	}

	const missingRows: SessionSearchRow[] = [];
	for (const [sessionId, hit] of bestHitBySession) {
		if (loadedIds.has(sessionId)) continue;
		missingRows.push({ session: minimalSessionFromHit(hit), hit });
	}
	missingRows.sort((a, b) => startedAtMs(b.hit?.startedAt) - startedAtMs(a.hit?.startedAt));
	rows.push(...missingRows);
	return rows;
}

/** A run of text that either matches the query (rendered with `<mark>`) or not. */
export interface HighlightSegment {
	text: string;
	highlight: boolean;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Splits `text` into plain and highlighted segments for `<mark>` rendering. Every
 * whitespace-separated query token is matched case-insensitively; overlapping or adjacent
 * matches merge into one highlighted segment, and the original casing is preserved. A blank
 * query returns the whole text as a single plain segment.
 */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
	if (text.length === 0) return [];
	const tokens = searchTokens(query);
	if (tokens.length === 0) return [{ text, highlight: false }];
	const ranges: Array<{ start: number; end: number }> = [];
	// Scan each token on its own so overlapping tokens (e.g. "foo" and "oob") are both found.
	for (const token of tokens) {
		const pattern = new RegExp(escapeRegExp(token), "gi");
		for (const match of text.matchAll(pattern)) {
			const start = match.index ?? 0;
			if (match[0].length > 0) ranges.push({ start, end: start + match[0].length });
		}
	}
	if (ranges.length === 0) return [{ text, highlight: false }];
	ranges.sort((a, b) => a.start - b.start || a.end - b.end);

	const merged: Array<{ start: number; end: number }> = [];
	for (const range of ranges) {
		const last = merged[merged.length - 1];
		if (last !== undefined && range.start <= last.end) {
			last.end = Math.max(last.end, range.end);
		} else {
			merged.push({ ...range });
		}
	}

	const segments: HighlightSegment[] = [];
	let cursor = 0;
	for (const range of merged) {
		if (range.start > cursor) {
			segments.push({ text: text.slice(cursor, range.start), highlight: false });
		}
		segments.push({ text: text.slice(range.start, range.end), highlight: true });
		cursor = range.end;
	}
	if (cursor < text.length) segments.push({ text: text.slice(cursor), highlight: false });
	return segments;
}
