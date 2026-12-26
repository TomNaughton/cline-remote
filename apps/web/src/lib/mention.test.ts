import { describe, expect, it } from "vitest";
import {
	applyCompletion,
	BUILTIN_SLASH_COMPLETIONS,
	filterSlashCompletions,
	findMentionQuery,
	findSlashQuery,
} from "./mention";

describe("composer completions", () => {
	it("finds an active @ mention at the start or after whitespace", () => {
		expect(findMentionQuery("@", 1)).toEqual({ start: 0, end: 1, query: "" });
		expect(findMentionQuery("read @src/ap", 12)).toEqual({ start: 5, end: 12, query: "src/ap" });
		expect(findMentionQuery("a @b c", 4)).toEqual({ start: 2, end: 4, query: "b" });
	});

	it("does not treat emails or mid-word @ as mentions", () => {
		expect(findMentionQuery("user@example.com", 5)).toBeUndefined();
		expect(findMentionQuery("user@example.com", 16)).toBeUndefined();
		expect(findMentionQuery("@src/app.ts ", 13)).toBeUndefined();
	});

	it("finds a leading / command token only in the first word", () => {
		expect(findSlashQuery("/", 1)).toEqual({ start: 0, end: 1, query: "" });
		expect(findSlashQuery("/deep", 5)).toEqual({ start: 0, end: 5, query: "deep" });
		expect(findSlashQuery("  /plan", 7)).toEqual({ start: 2, end: 7, query: "plan" });
		expect(findSlashQuery("hello /plan", 11)).toBeUndefined();
		expect(findSlashQuery("/plan ", 6)).toBeUndefined();
	});

	it("applies completions and reports the new caret", () => {
		const token = { start: 5, end: 12, query: "src/ap" };
		const result = applyCompletion("read @src/ap please", token, "@src/app.ts");
		expect(result.text).toBe("read @src/app.ts please");
		expect(result.caret).toBe("read @src/app.ts".length);
		// The existing space after the token is not doubled.
		expect(result.text.charAt(result.caret)).toBe(" ");
	});

	it("appends a space when completing at the end of the text", () => {
		const result = applyCompletion("/de", { start: 0, end: 3, query: "de" }, "/deep-planning");
		expect(result.text).toBe("/deep-planning ");
		expect(result.caret).toBe("/deep-planning ".length);
	});

	it("filters the slash palette case-insensitively", () => {
		expect(filterSlashCompletions("", BUILTIN_SLASH_COMPLETIONS)).toHaveLength(3);
		expect(
			filterSlashCompletions("PLAN", BUILTIN_SLASH_COMPLETIONS).map((item) => item.name),
		).toEqual(["deep-planning", "plan"]);
	});
});
