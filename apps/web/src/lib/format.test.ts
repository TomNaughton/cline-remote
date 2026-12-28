import { describe, expect, it } from "vitest";
import {
	formatContextUsage,
	formatCost,
	formatRelativeTime,
	formatTokens,
	prettyJson,
	shortId,
	truncate,
} from "./format";

describe("formatRelativeTime", () => {
	const now = 1_700_000_000_000;

	it("formats recent and older timestamps relative to now", () => {
		expect(formatRelativeTime(undefined, now)).toBe("");
		expect(formatRelativeTime(now, now)).toBe("just now");
		expect(formatRelativeTime(now - 3_000, now)).toBe("just now");
		expect(formatRelativeTime(now - 12_000, now)).toBe("12s ago");
		expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5m ago");
		expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe("3h ago");
		expect(formatRelativeTime(now - 2 * 86_400_000, now)).toBe("2d ago");
	});

	it("treats future timestamps (clock skew) as just now", () => {
		expect(formatRelativeTime(now + 10_000, now)).toBe("just now");
	});
});

describe("formatCost", () => {
	it("formats cost amounts", () => {
		expect(formatCost(undefined)).toBe("");
		expect(formatCost(Number.NaN)).toBe("");
		expect(formatCost(0)).toBe("$0.00");
		expect(formatCost(0.002)).toBe("$0.0020");
		expect(formatCost(0.0023)).toBe("$0.0023");
		expect(formatCost(0.05)).toBe("$0.05");
		expect(formatCost(1.5)).toBe("$1.50");
	});
});

describe("formatTokens", () => {
	it("formats token counts compactly", () => {
		expect(formatTokens(undefined)).toBe("");
		expect(formatTokens(0)).toBe("0");
		expect(formatTokens(999)).toBe("999");
		expect(formatTokens(1_000)).toBe("1k");
		expect(formatTokens(1_200)).toBe("1.2k");
		expect(formatTokens(2_000_000)).toBe("2M");
		expect(formatTokens(3_450_000_000)).toBe("3.5B");
	});
});

describe("formatContextUsage", () => {
	it("formats used/max with a rounded percentage", () => {
		expect(formatContextUsage(12_400, 200_000)).toBe("12.4k / 200k · 6 %");
		expect(formatContextUsage(150_000, 200_000)).toBe("150k / 200k · 75 %");
		expect(formatContextUsage(125_000, 200_000)).toBe("125k / 200k · 63 %");
	});

	it("formats sub-1k token counts as plain numbers", () => {
		expect(formatContextUsage(512, 128_000)).toBe("512 / 128k · 0 %");
		expect(formatContextUsage(0, 128_000)).toBe("0 / 128k · 0 %");
	});

	it("returns an empty string when the max is unknown or the input is invalid", () => {
		expect(formatContextUsage(12_400, undefined)).toBe("");
		expect(formatContextUsage(12_400, 0)).toBe("");
		expect(formatContextUsage(12_400, Number.NaN)).toBe("");
		expect(formatContextUsage(undefined, 200_000)).toBe("");
		expect(formatContextUsage(Number.NaN, 200_000)).toBe("");
		expect(formatContextUsage(-5, 200_000)).toBe("");
	});
});

describe("truncate", () => {
	it("shortens long strings with an ellipsis and leaves short ones intact", () => {
		expect(truncate("hello", 10)).toBe("hello");
		expect(truncate("hello world", 5)).toBe("hell…");
		expect(truncate("hello", 1)).toBe("…");
		expect(truncate("hello", 0)).toBe("");
		expect(truncate("hello", -3)).toBe("");
	});
});

describe("shortId", () => {
	it("keeps short ids and cuts long ones to 8 characters", () => {
		expect(shortId("abc")).toBe("abc");
		expect(shortId("12345678")).toBe("12345678");
		expect(shortId("1234567890abcdef")).toBe("12345678");
	});
});

describe("prettyJson", () => {
	it("pretty-prints JSON values and handles undefined", () => {
		expect(prettyJson({ a: 1, b: [1, 2] })).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
		expect(prettyJson("hello")).toBe('"hello"');
		expect(prettyJson(undefined)).toBe("");
		expect(prettyJson(null)).toBe("null");
	});

	it("falls back to String() for non-serializable values", () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		expect(prettyJson(circular)).toBe("[object Object]");
	});

	it("cuts output to at most maxBytes UTF-8 bytes", () => {
		const long = "x".repeat(100);
		const full = prettyJson({ text: long });
		const cut = prettyJson({ text: long }, 20);
		expect(cut.length).toBeLessThan(full.length);
		expect(new TextEncoder().encode(cut).length).toBeLessThanOrEqual(20);
		expect(full.startsWith(cut)).toBe(true);

		// Multi-byte characters are not split into a replacement character.
		const unicode = prettyJson({ text: "é".repeat(50) }, 10);
		expect(unicode.includes("\uFFFD")).toBe(false);
		expect(new TextEncoder().encode(unicode).length).toBeLessThanOrEqual(10);

		expect(prettyJson({ a: 1 }, 1_000)).toBe(prettyJson({ a: 1 }));
	});
});
