import type { SessionSummary } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import {
	groupSessionsByWorkspace,
	NO_WORKSPACE_GROUP_KEY,
	NO_WORKSPACE_LABEL,
	workspaceGroupKey,
	workspaceLabels,
	workspacePickerOptions,
} from "./session-groups";

function session(sessionId: string, workspaceRoot?: string): SessionSummary {
	return workspaceRoot === undefined ? { sessionId } : { sessionId, workspaceRoot };
}

describe("workspaceGroupKey", () => {
	it("compares Windows paths case-insensitively and normalizes separators", () => {
		expect(workspaceGroupKey("C:\\Users\\tomna\\Projects\\MyApp")).toBe(
			"c:\\users\\tomna\\projects\\myapp",
		);
		expect(workspaceGroupKey("c:/Users/tomna/Projects/MyApp/")).toBe(
			"c:\\users\\tomna\\projects\\myapp",
		);
	});

	it("keeps POSIX paths case-sensitive", () => {
		expect(workspaceGroupKey("/srv/Repo")).toBe("/srv/Repo");
		expect(workspaceGroupKey("/srv/Repo")).not.toBe(workspaceGroupKey("/srv/repo"));
		expect(workspaceGroupKey("/srv/repo/")).toBe("/srv/repo");
	});

	it("uses a dedicated key for blank or missing workspaces", () => {
		expect(workspaceGroupKey(undefined)).toBe(NO_WORKSPACE_GROUP_KEY);
		expect(workspaceGroupKey("")).toBe(NO_WORKSPACE_GROUP_KEY);
		expect(workspaceGroupKey("   ")).toBe(NO_WORKSPACE_GROUP_KEY);
	});
});

describe("groupSessionsByWorkspace", () => {
	it("groups sessions by workspace and preserves first-appearance order", () => {
		const groups = groupSessionsByWorkspace([
			session("a1", "C:\\repo\\alpha"),
			session("b1", "C:\\repo\\beta"),
			session("a2", "C:\\repo\\alpha"),
			session("b2", "C:\\repo\\beta"),
		]);
		expect(groups.map((group) => group.label)).toEqual(["alpha", "beta"]);
		expect(groups.map((group) => group.sessions.map((item) => item.sessionId))).toEqual([
			["a1", "a2"],
			["b1", "b2"],
		]);
		expect(groups[0]?.workspaceRoot).toBe("C:\\repo\\alpha");
	});

	it("merges Windows casing variants of the same workspace into one group", () => {
		const groups = groupSessionsByWorkspace([
			session("a", "c:\\Users\\tomna\\Documents\\Projects\\Cline-Remote"),
			session("b", "C:\\Users\\tomna\\Downloads\\cline-remote\\cline-remote"),
			session("c", "C:\\Users\\tomna\\Documents\\Projects\\Cline-Remote"),
		]);
		expect(groups).toHaveLength(2);
		expect(groups[0]?.sessions.map((item) => item.sessionId)).toEqual(["a", "c"]);
		// The first-seen path (most recent session) is the group's display path.
		expect(groups[0]?.workspaceRoot).toBe("c:\\Users\\tomna\\Documents\\Projects\\Cline-Remote");
	});

	it("disambiguates duplicate folder names with the parent folder", () => {
		const groups = groupSessionsByWorkspace([
			session("a", "C:\\Users\\tomna\\Downloads\\cline-remote\\cline-remote"),
			session("b", "C:\\Users\\tomna\\Documents\\Projects\\Cline-Remote"),
		]);
		expect(groups.map((group) => group.label)).toEqual([
			"cline-remote/cline-remote",
			"Projects/Cline-Remote",
		]);
	});

	it("puts sessions without a workspace into their own group", () => {
		const groups = groupSessionsByWorkspace([
			session("a", "C:\\repo\\alpha"),
			session("b"),
			session("c", "C:\\repo\\alpha"),
			session("d", "   "),
		]);
		expect(groups.map((group) => group.label)).toEqual(["alpha", NO_WORKSPACE_LABEL]);
		expect(groups[1]?.key).toBe(NO_WORKSPACE_GROUP_KEY);
		expect(groups[1]?.workspaceRoot).toBeUndefined();
		expect(groups[1]?.sessions.map((item) => item.sessionId)).toEqual(["b", "d"]);
	});
});

describe("workspaceLabels", () => {
	it("uses folder names and qualifies only colliding ones", () => {
		expect(
			workspaceLabels([
				"/srv/apps/api",
				"/srv/apps/web",
				"C:\\Users\\me\\Downloads\\cline-remote\\cline-remote",
				"C:\\Users\\me\\Documents\\Projects\\Cline-Remote",
			]),
		).toEqual(["api", "web", "cline-remote/cline-remote", "Projects/Cline-Remote"]);
	});

	it("labels a missing workspace root", () => {
		expect(workspaceLabels([undefined, "  "])).toEqual([NO_WORKSPACE_LABEL, NO_WORKSPACE_LABEL]);
	});
});

describe("workspacePickerOptions", () => {
	it("lists configured workspaces first, then session workspaces without duplicates", () => {
		expect(
			workspacePickerOptions(
				["C:\\repo\\alpha"],
				[
					session("a", "c:/repo/alpha/"),
					session("b", "C:\\repo\\beta"),
					session("c", "c:\\repo\\beta"),
					session("d"),
				],
			),
		).toEqual(["C:\\repo\\alpha", "C:\\repo\\beta"]);
	});
});
