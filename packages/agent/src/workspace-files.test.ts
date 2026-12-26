import { describe, expect, it } from "vitest";
import { filterWorkspaceFiles } from "./workspace-files.js";

const files = [
	"README.md",
	"src/app.ts",
	"src/app.test.ts",
	"src/components/App.tsx",
	"docs/guide.md",
	"my notes/todo.txt",
];

describe("filterWorkspaceFiles", () => {
	it("ranks basename matches first and breaks ties alphabetically", () => {
		expect(filterWorkspaceFiles(files, "app")).toEqual([
			"src/app.test.ts",
			"src/app.ts",
			"src/components/App.tsx",
		]);
		expect(filterWorkspaceFiles(files, "GUIDE")).toEqual(["docs/guide.md"]);
		expect(filterWorkspaceFiles(files, "readme")).toEqual(["README.md"]);
	});

	it("excludes paths containing whitespace (unresolvable mentions)", () => {
		expect(filterWorkspaceFiles(files, "todo")).toEqual([]);
		expect(filterWorkspaceFiles(files, "")).not.toContain("my notes/todo.txt");
	});

	it("lists the shallowest paths first for an empty query", () => {
		expect(filterWorkspaceFiles(files, "")).toEqual([
			"README.md",
			"docs/guide.md",
			"src/app.test.ts",
			"src/app.ts",
			"src/components/App.tsx",
		]);
	});

	it("returns nothing for a non-matching query and honors the limit", () => {
		expect(filterWorkspaceFiles(files, "zzz")).toEqual([]);
		expect(filterWorkspaceFiles(files, "", 2)).toEqual(["README.md", "docs/guide.md"]);
		expect(filterWorkspaceFiles(files, "app", 1)).toEqual(["src/app.test.ts"]);
	});
});
