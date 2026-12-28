import { describe, expect, it } from "vitest";
import { diffLines, summarizeDiff } from "./diff";

describe("diffLines", () => {
	it("returns no lines for an empty diff and marks identical lines as same", () => {
		expect(diffLines("", "")).toEqual([]);
		expect(diffLines("a\nb\n", "a\nb\n")).toEqual([
			{ type: "same", text: "a" },
			{ type: "same", text: "b" },
		]);
	});

	it("handles an empty side as all additions or all removals", () => {
		expect(diffLines("", "a\nb")).toEqual([
			{ type: "add", text: "a" },
			{ type: "add", text: "b" },
		]);
		expect(diffLines("a\nb", "")).toEqual([
			{ type: "remove", text: "a" },
			{ type: "remove", text: "b" },
		]);
	});

	it("marks pure insertions and deletions", () => {
		expect(diffLines("a\nc\n", "a\nb\nc\n")).toEqual([
			{ type: "same", text: "a" },
			{ type: "add", text: "b" },
			{ type: "same", text: "c" },
		]);
		expect(diffLines("a\nb\nc\n", "a\nc\n")).toEqual([
			{ type: "same", text: "a" },
			{ type: "remove", text: "b" },
			{ type: "same", text: "c" },
		]);
	});

	it("marks replacements as remove followed by add", () => {
		expect(diffLines("one\ntwo\nthree\n", "one\nTWO\nthree\n")).toEqual([
			{ type: "same", text: "one" },
			{ type: "remove", text: "two" },
			{ type: "add", text: "TWO" },
			{ type: "same", text: "three" },
		]);
	});

	it("keeps a long common prefix/suffix intact around a small change", () => {
		const prefix = Array.from({ length: 500 }, (_, index) => `line ${index}`);
		const left = [...prefix, "old value", ...prefix];
		const right = [...prefix, "new value", ...prefix];
		const lines = diffLines(left.join("\n"), right.join("\n"));
		expect(lines.filter((line) => line.type === "same")).toHaveLength(1000);
		expect(lines.filter((line) => line.type === "remove")).toEqual([
			{ type: "remove", text: "old value" },
		]);
		expect(lines.filter((line) => line.type === "add")).toEqual([
			{ type: "add", text: "new value" },
		]);
		expect(lines[500]).toEqual({ type: "remove", text: "old value" });
		expect(lines[501]).toEqual({ type: "add", text: "new value" });
	});

	it("normalizes CRLF and ignores a trailing newline difference", () => {
		expect(diffLines("a\r\nb\r\n", "a\nb")).toEqual([
			{ type: "same", text: "a" },
			{ type: "same", text: "b" },
		]);
	});
});

describe("summarizeDiff", () => {
	it("counts added and removed lines", () => {
		expect(summarizeDiff(diffLines("a\nb\nc", "a\nB\nc\nd"))).toEqual({ added: 2, removed: 1 });
		expect(summarizeDiff([])).toEqual({ added: 0, removed: 0 });
	});
});
