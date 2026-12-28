import type { SessionSummary } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { type SessionMenuContext, sessionMenuAvailability } from "./session-menu";

const base: SessionSummary = { sessionId: "s_1", title: "Session", source: "web", status: "idle" };

function availability(
	session: Partial<SessionSummary> = {},
	context: Partial<SessionMenuContext> = {},
) {
	return sessionMenuAvailability(
		{ ...base, ...session },
		{ online: true, activeSessionId: undefined, streaming: false, ...context },
	);
}

describe("sessionMenuAvailability", () => {
	it("offers rename/delete but no turn actions for an idle web session", () => {
		const result = availability();
		expect(result.canRename).toBe(true);
		expect(result.canEdit).toBe(true);
		expect(result.canFork).toBe(true);
		expect(result.canExport).toBe(true);
		expect(result.canAbort).toBe(false);
		expect(result.canStop).toBe(false);
		expect(result.canTakeOver).toBe(false);
		expect(result.canDelete).toBe(true);
		expect(result.turnReason).toBe("No running turn");
	});

	it("disables everything when the machine is offline", () => {
		const result = availability({ status: "running" }, { online: false });
		expect(result.canRename).toBe(false);
		expect(result.canEdit).toBe(false);
		expect(result.canFork).toBe(false);
		expect(result.canExport).toBe(false);
		expect(result.canAbort).toBe(false);
		expect(result.canStop).toBe(false);
		expect(result.canTakeOver).toBe(false);
		expect(result.canDelete).toBe(false);
		expect(result.offlineReason).toBe("Machine is offline");
		expect(result.deleteDisabledReason).toBe("Machine is offline");
	});

	it("allows abort/stop for a running session that is not the active one", () => {
		const result = availability({ status: "running" }, { activeSessionId: "other" });
		expect(result.canAbort).toBe(true);
		expect(result.canStop).toBe(true);
		expect(result.canDelete).toBe(true);
		expect(result.turnReason).toBeUndefined();
	});

	it("allows taking over an idle session created by another client", () => {
		const result = availability({ source: "vscode" });
		expect(result.canTakeOver).toBe(true);
	});

	it("refuses takeover while that session is running", () => {
		const result = availability({ source: "vscode", status: "running" });
		expect(result.canTakeOver).toBe(false);
		expect(result.takeOverReason).toBe("Session is busy");
	});

	it("blocks deleting the active streaming session and allows aborting it", () => {
		const result = availability({ status: "running" }, { activeSessionId: "s_1", streaming: true });
		expect(result.canDelete).toBe(false);
		expect(result.deleteDisabledReason).toBe("Stop the running turn before deleting");
		expect(result.canAbort).toBe(true);
		expect(result.canStop).toBe(true);
		expect(result.canTakeOver).toBe(false);
	});

	it("allows removing the worktree of an idle, non-active worktree session", () => {
		const result = availability(
			{
				workspaceRoot: "/home/dev/.cline/worktrees/fix-login",
				worktreeOf: "/home/dev/repo",
			},
			{ activeSessionId: "other" },
		);
		expect(result.canRemoveWorktree).toBe(true);
		expect(result.removeWorktreeReason).toBeUndefined();
	});

	it("refuses removing the active session's worktree or a running session's worktree", () => {
		const active = availability(
			{ workspaceRoot: "/home/dev/.cline/worktrees/fix-login", worktreeOf: "/home/dev/repo" },
			{ activeSessionId: "s_1" },
		);
		expect(active.canRemoveWorktree).toBe(false);
		expect(active.removeWorktreeReason).toBe("Switch away from this session first");

		const running = availability(
			{
				status: "running",
				workspaceRoot: "/home/dev/.cline/worktrees/fix-login",
				worktreeOf: "/home/dev/repo",
			},
			{ activeSessionId: "other" },
		);
		expect(running.canRemoveWorktree).toBe(false);
		expect(running.removeWorktreeReason).toBe("Session is busy");
	});

	it("refuses removing a worktree path outside ~/.cline/worktrees", () => {
		const result = availability(
			{ workspaceRoot: "/home/dev/repo", worktreeOf: "/home/dev/repo" },
			{ activeSessionId: "other" },
		);
		expect(result.canRemoveWorktree).toBe(false);
		expect(result.removeWorktreeReason).toBe("Not a worktree under ~/.cline/worktrees");
	});
});
