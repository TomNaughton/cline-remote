import type { SessionSearchHit, SessionSummary } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import {
	filterSessionsLocal,
	highlightSegments,
	isSearchUnavailableError,
	mergeSearchHits,
	SEARCH_UNAVAILABLE_TOAST,
} from "./session-search";

function session(overrides: Partial<SessionSummary> & { sessionId: string }): SessionSummary {
	return overrides;
}

function hit(overrides: Partial<SessionSearchHit> & { sessionId: string }): SessionSearchHit {
	return {
		snippet: "snippet",
		role: "assistant",
		ordinal: 0,
		score: 1,
		...overrides,
	};
}

describe("filterSessionsLocal", () => {
	const sessions = [
		session({
			sessionId: "s1",
			title: "Fix the failing test",
			workspaceRoot: "C:\\Users\\me\\Projects\\Alpha",
			providerId: "anthropic",
			modelId: "claude-sonnet-4-5",
			status: "running",
		}),
		session({
			sessionId: "s2",
			title: "Draft release notes",
			workspaceRoot: "/srv/repo/beta",
			providerId: "openai",
			modelId: "gpt-5",
			status: "idle",
		}),
		session({ sessionId: "s3" }),
	];

	it("returns every session in order for a blank query", () => {
		expect(filterSessionsLocal(sessions, "   ").map((item) => item.sessionId)).toEqual([
			"s1",
			"s2",
			"s3",
		]);
	});

	it("matches titles case-insensitively", () => {
		expect(filterSessionsLocal(sessions, "FAILING").map((item) => item.sessionId)).toEqual(["s1"]);
	});

	it("requires every whitespace-separated token to match", () => {
		expect(filterSessionsLocal(sessions, "fix test").map((item) => item.sessionId)).toEqual(["s1"]);
		expect(filterSessionsLocal(sessions, "fix notes")).toEqual([]);
	});

	it("matches workspace basename, provider/model, status and session id", () => {
		expect(filterSessionsLocal(sessions, "beta").map((item) => item.sessionId)).toEqual(["s2"]);
		expect(filterSessionsLocal(sessions, "anthropic").map((item) => item.sessionId)).toEqual([
			"s1",
		]);
		expect(filterSessionsLocal(sessions, "gpt-5").map((item) => item.sessionId)).toEqual(["s2"]);
		expect(filterSessionsLocal(sessions, "running").map((item) => item.sessionId)).toEqual(["s1"]);
		// Sessions without a title fall back to their id in the sidebar, so ids stay searchable.
		expect(filterSessionsLocal(sessions, "s3").map((item) => item.sessionId)).toEqual(["s3"]);
	});
});

describe("mergeSearchHits", () => {
	const sessions = [
		session({ sessionId: "newest", title: "Newest session" }),
		session({ sessionId: "middle", title: "Middle session" }),
		session({ sessionId: "oldest", title: "Oldest session" }),
	];

	it("returns loaded sessions without hits for a blank query", () => {
		const rows = mergeSearchHits(sessions, [hit({ sessionId: "newest" })], "  ");
		expect(rows.map((row) => row.session.sessionId)).toEqual(["newest", "middle", "oldest"]);
		expect(rows.every((row) => row.hit === undefined)).toBe(true);
	});

	it("keeps sidebar order and includes hit-only loaded sessions", () => {
		const rows = mergeSearchHits(
			sessions,
			[hit({ sessionId: "oldest", snippet: "found in transcript" })],
			"middle",
		);
		expect(rows.map((row) => row.session.sessionId)).toEqual(["middle", "oldest"]);
		expect(rows[0]?.hit).toBeUndefined();
		expect(rows[1]?.hit?.snippet).toBe("found in transcript");
	});

	it("collapses multiple hits per session to the best score (earlier ordinal on ties)", () => {
		const rows = mergeSearchHits(
			sessions,
			[
				hit({ sessionId: "newest", snippet: "low", score: 0.2, ordinal: 1 }),
				hit({ sessionId: "newest", snippet: "best", score: 0.9, ordinal: 5 }),
				hit({ sessionId: "newest", snippet: "tie-later", score: 0.9, ordinal: 7 }),
				hit({ sessionId: "newest", snippet: "tie-earlier", score: 0.9, ordinal: 3 }),
			],
			"nothing matches locally",
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.hit?.snippet).toBe("tie-earlier");
	});

	it("synthesizes minimal rows for hits outside the loaded list, newest first", () => {
		const rows = mergeSearchHits(
			sessions,
			[
				hit({
					sessionId: "missing-old",
					startedAt: "2024-01-01T00:00:00.000Z",
					workspaceRoot: "/srv/repo",
					title: "Old session",
					snippet: "old hit",
				}),
				hit({
					sessionId: "missing-new",
					startedAt: "2024-06-01T00:00:00.000Z",
					workspaceRoot: "/srv/other",
					snippet: "new hit",
				}),
			],
			"query with no local match",
		);
		expect(rows.map((row) => row.session.sessionId)).toEqual(["missing-new", "missing-old"]);
		expect(rows[0]?.session).toEqual({
			sessionId: "missing-new",
			workspaceRoot: "/srv/other",
			createdAt: Date.parse("2024-06-01T00:00:00.000Z"),
		});
		expect(rows[0]?.hit?.snippet).toBe("new hit");
		expect(rows[1]?.session).toEqual({
			sessionId: "missing-old",
			title: "Old session",
			workspaceRoot: "/srv/repo",
			createdAt: Date.parse("2024-01-01T00:00:00.000Z"),
		});
	});
});

describe("highlightSegments", () => {
	it("returns nothing for empty text and plain text for a blank query", () => {
		expect(highlightSegments("", "test")).toEqual([]);
		expect(highlightSegments("Hello world", "  ")).toEqual([
			{ text: "Hello world", highlight: false },
		]);
	});

	it("highlights case-insensitive matches while preserving the original text", () => {
		expect(highlightSegments("Fix the Failing Test", "failing")).toEqual([
			{ text: "Fix the ", highlight: false },
			{ text: "Failing", highlight: true },
			{ text: " Test", highlight: false },
		]);
	});

	it("highlights every query token and merges overlapping or adjacent matches", () => {
		expect(highlightSegments("the failing test", "fail test")).toEqual([
			{ text: "the ", highlight: false },
			{ text: "fail", highlight: true },
			{ text: "ing ", highlight: false },
			{ text: "test", highlight: true },
		]);
		expect(highlightSegments("foobar", "foo oob")).toEqual([
			{ text: "foob", highlight: true },
			{ text: "ar", highlight: false },
		]);
		expect(highlightSegments("foobar", "foo bar")).toEqual([{ text: "foobar", highlight: true }]);
	});

	it("treats regex metacharacters literally", () => {
		expect(highlightSegments("cost is $1.5 (approx)", "$1.5")).toEqual([
			{ text: "cost is ", highlight: false },
			{ text: "$1.5", highlight: true },
			{ text: " (approx)", highlight: false },
		]);
		expect(highlightSegments("a(b", "(")).toEqual([
			{ text: "a", highlight: false },
			{ text: "(", highlight: true },
			{ text: "b", highlight: false },
		]);
	});
});

describe("isSearchUnavailableError", () => {
	it("recognises the hub's search-unavailable message", () => {
		expect(isSearchUnavailableError(new Error("Session search unavailable on this hub."))).toBe(
			true,
		);
		expect(isSearchUnavailableError("SEARCH UNAVAILABLE")).toBe(true);
	});

	it("ignores unrelated failures", () => {
		expect(isSearchUnavailableError(new Error("Machine is offline"))).toBe(false);
	});

	it("keeps the toast copy stable", () => {
		expect(SEARCH_UNAVAILABLE_TOAST).toBe("Content search is unavailable on this hub.");
	});
});
