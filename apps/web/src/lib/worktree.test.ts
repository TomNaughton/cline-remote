import { describe, expect, it } from "vitest";
import { isUnderClineWorktrees, worktreeBadgeTitle } from "./worktree";

describe("isUnderClineWorktrees", () => {
	it("matches POSIX and Windows worktree paths under .cline/worktrees", () => {
		expect(isUnderClineWorktrees("/home/dev/.cline/worktrees/fix-login")).toBe(true);
		expect(isUnderClineWorktrees("C:\\Users\\dev\\.cline\\worktrees\\fix-login")).toBe(true);
		expect(isUnderClineWorktrees("/home/dev/.cline/worktrees/fix-login/")).toBe(true);
	});

	it("rejects the worktrees root itself, nested paths and other directories", () => {
		expect(isUnderClineWorktrees("/home/dev/.cline/worktrees")).toBe(false);
		expect(isUnderClineWorktrees("/home/dev/.cline/worktrees/a/b")).toBe(false);
		expect(isUnderClineWorktrees("/home/dev/repo")).toBe(false);
		expect(isUnderClineWorktrees(undefined)).toBe(false);
		expect(isUnderClineWorktrees("  ")).toBe(false);
	});
});

describe("worktreeBadgeTitle", () => {
	it("includes the full worktree path and the origin workspace", () => {
		expect(worktreeBadgeTitle("/home/dev/.cline/worktrees/fix", "/home/dev/repo")).toBe(
			"Worktree: /home/dev/.cline/worktrees/fix (from /home/dev/repo)",
		);
		expect(worktreeBadgeTitle("/home/dev/.cline/worktrees/fix", undefined)).toBe(
			"Worktree: /home/dev/.cline/worktrees/fix",
		);
		expect(worktreeBadgeTitle(undefined, undefined)).toBe("Worktree session");
	});
});
