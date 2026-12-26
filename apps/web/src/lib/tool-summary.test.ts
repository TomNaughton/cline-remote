import { describe, expect, it } from "vitest";
import { describeToolCall, shortenPath } from "./tool-summary";

describe("shortenPath", () => {
	it("keeps short paths and shortens deep ones to the last two segments", () => {
		expect(shortenPath("README.md")).toBe("README.md");
		expect(shortenPath("src/App.tsx")).toBe("src/App.tsx");
		expect(shortenPath("/repo/apps/web/src/App.tsx")).toBe("…/src/App.tsx");
		expect(shortenPath("C:\\repo\\apps\\web\\App.tsx")).toBe("…/web/App.tsx");
	});
});

describe("describeToolCall — editor", () => {
	it("describes edits, creates and inserts", () => {
		expect(
			describeToolCall({
				name: "editor",
				input: { path: "/repo/apps/web/src/App.tsx", old_text: "a", new_text: "b" },
			}),
		).toBe("Edit …/src/App.tsx");
		expect(
			describeToolCall({
				name: "editor",
				input: { path: "/repo/apps/web/src/New.tsx", new_text: "hello" },
			}),
		).toBe("Create …/src/New.tsx");
		expect(
			describeToolCall({
				name: "editor",
				input: { path: "/repo/apps/web/src/App.tsx", new_text: "x", insert_line: 12 },
			}),
		).toBe("Insert into …/src/App.tsx at line 12");
	});

	it("falls back to a generic label without an input path", () => {
		expect(describeToolCall({ name: "editor" })).toBe("Edit a file");
	});
});

describe("describeToolCall — run_commands", () => {
	it("shows the first command and counts the rest", () => {
		expect(describeToolCall({ name: "run_commands", input: { commands: ["npm test"] } })).toBe(
			"Run npm test",
		);
		expect(
			describeToolCall({
				name: "run_commands",
				input: { commands: ["npm test", "npm run lint", "git status"] },
			}),
		).toBe("Run npm test (+2 more)");
	});

	it("accepts the single-command shapes and argv objects", () => {
		expect(
			describeToolCall({ name: "run_commands", input: { command: "git", args: ["status"] } }),
		).toBe("Run git status");
		expect(
			describeToolCall({
				name: "run_commands",
				input: { commands: [{ command: "npm", args: ["ci"] }] },
			}),
		).toBe("Run npm ci");
		expect(describeToolCall({ name: "run_commands", input: { cmd: "ls -la" } })).toBe("Run ls -la");
		expect(describeToolCall({ name: "run_commands", input: "echo hi" })).toBe("Run echo hi");
		expect(describeToolCall({ name: "run_commands", input: ["echo a", "echo b"] })).toBe(
			"Run echo a (+1 more)",
		);
	});

	it("collapses multi-line commands, clips long ones and falls back without input", () => {
		expect(
			describeToolCall({ name: "run_commands", input: { commands: ["echo  a\n\n  b"] } }),
		).toBe("Run echo a b");
		expect(describeToolCall({ name: "run_commands", input: { commands: ["x".repeat(200)] } })).toBe(
			`Run ${"x".repeat(79)}…`,
		);
		expect(describeToolCall({ name: "run_commands" })).toBe("Run a command");
	});
});

describe("describeToolCall — read_files", () => {
	it("shows the first file with an optional line range and counts the rest", () => {
		expect(
			describeToolCall({
				name: "read_files",
				input: { files: [{ path: "/repo/src/a.ts" }, { path: "/repo/src/b.ts" }] },
			}),
		).toBe("Read …/src/a.ts (+1 more)");
		expect(
			describeToolCall({
				name: "read_files",
				input: { files: [{ path: "/repo/src/a.ts", start_line: 10, end_line: 20 }] },
			}),
		).toBe("Read …/src/a.ts:10-20");
		expect(describeToolCall({ name: "read_files", input: { path: "README.md" } })).toBe(
			"Read README.md",
		);
		expect(describeToolCall({ name: "read_files", input: ["a.ts", "b.ts"] })).toBe(
			"Read a.ts (+1 more)",
		);
		expect(describeToolCall({ name: "read_files", input: { file_paths: ["a.ts"] } })).toBe(
			"Read a.ts",
		);
		expect(describeToolCall({ name: "read_files" })).toBe("Read files");
	});
});

describe("describeToolCall — search_codebase", () => {
	it("quotes the first query and counts the rest", () => {
		expect(
			describeToolCall({
				name: "search_codebase",
				input: { queries: ["useAppStore", "createRoot"] },
			}),
		).toBe('Search "useAppStore" (+1 more)');
		expect(describeToolCall({ name: "search_codebase", input: { queries: ["foo"] } })).toBe(
			'Search "foo"',
		);
		expect(describeToolCall({ name: "search_codebase", input: "bar" })).toBe('Search "bar"');
		expect(describeToolCall({ name: "search_codebase" })).toBe("Search the codebase");
	});
});

describe("describeToolCall — fetch_web_content", () => {
	it("shows the first URL and counts the rest", () => {
		expect(
			describeToolCall({
				name: "fetch_web_content",
				input: {
					requests: [
						{ url: "https://example.com/a", prompt: "docs" },
						{ url: "https://example.com/b", prompt: "api" },
					],
				},
			}),
		).toBe("Fetch https://example.com/a (+1 more)");
		expect(
			describeToolCall({ name: "fetch_web_content", input: { url: "https://example.com" } }),
		).toBe("Fetch https://example.com");
		expect(describeToolCall({ name: "fetch_web_content" })).toBe("Fetch web content");
	});
});

describe("describeToolCall — apply_patch", () => {
	it("summarises the first file operation and counts the rest", () => {
		const patch = [
			"*** Begin Patch",
			"*** Update File: /repo/src/a.ts",
			"@@",
			"-old",
			"+new",
			"*** Add File: /repo/src/b.ts",
			"+hello",
			"*** End Patch",
		].join("\n");
		expect(describeToolCall({ name: "apply_patch", input: { input: patch } })).toBe(
			"Update …/src/a.ts (+1 more)",
		);
	});

	it("supports add/delete/move headers and raw string input", () => {
		expect(
			describeToolCall({
				name: "apply_patch",
				input: "*** Begin Patch\n*** Add File: notes.md\n+hi\n*** End Patch",
			}),
		).toBe("Add notes.md");
		expect(
			describeToolCall({ name: "apply_patch", input: "*** Delete File: /repo/src/old.ts\n" }),
		).toBe("Delete …/src/old.ts");
		expect(
			describeToolCall({
				name: "apply_patch",
				input: "*** Update File: /repo/src/a.ts\n*** Move to: /repo/src/b.ts\n@@\n",
			}),
		).toBe("Move …/src/a.ts → …/src/b.ts");
	});

	it("falls back when the patch has no file headers", () => {
		expect(describeToolCall({ name: "apply_patch", input: "not a patch" })).toBe("Apply patch");
	});
});

describe("describeToolCall — skills, ask_question, submit_and_exit", () => {
	it("describes skills with optional args", () => {
		expect(
			describeToolCall({ name: "skills", input: { skill: "commit", args: '-m "Fix bug"' } }),
		).toBe('Run skill commit -m "Fix bug"');
		expect(describeToolCall({ name: "skills", input: { skill: "ms-office-suite:pdf" } })).toBe(
			"Run skill ms-office-suite:pdf",
		);
		expect(describeToolCall({ name: "skills" })).toBe("Run a skill");
	});

	it("quotes the question and the submission summary", () => {
		expect(
			describeToolCall({
				name: "ask_question",
				input: { question: "Which DB?", options: ["a", "b"] },
			}),
		).toBe('Ask "Which DB?"');
		expect(
			describeToolCall({ name: "submit_and_exit", input: { summary: "Fixed the login bug" } }),
		).toBe('Submit "Fixed the login bug"');
		expect(describeToolCall({ name: "ask_question" })).toBe("Ask the user a question");
		expect(describeToolCall({ name: "submit_and_exit" })).toBe("Submit final answer");
	});
});

describe("describeToolCall — fallbacks", () => {
	it("summarises unknown tools from their most salient input value", () => {
		expect(describeToolCall({ name: "read_file", input: { path: "/repo/src/README.md" } })).toBe(
			"…/src/README.md",
		);
		expect(describeToolCall({ name: "shell", input: { command: "npm test" } })).toBe("npm test");
		expect(describeToolCall({ name: "grep", input: { pattern: "TODO" } })).toBe('"TODO"');
		expect(describeToolCall({ name: "fetch", input: { url: "https://example.com" } })).toBe(
			"https://example.com",
		);
		expect(describeToolCall({ name: "mystery", input: { count: 3 } })).toBe("3");
		expect(describeToolCall({ name: "mystery", input: {} })).toBe("");
		expect(describeToolCall({ name: "mystery" })).toBe("");
	});

	it("appends the error reason only for failed calls", () => {
		expect(
			describeToolCall({
				name: "run_commands",
				input: { commands: ["npm test"] },
				state: "output-error",
				error: "Rejected by user.",
			}),
		).toBe("Run npm test — Rejected by user.");
		expect(describeToolCall({ name: "mystery", state: "output-error", error: "boom" })).toBe(
			"Failed: boom",
		);
		expect(
			describeToolCall({
				name: "run_commands",
				input: { commands: ["npm test"] },
				state: "output-available",
				error: "Rejected by user.",
			}),
		).toBe("Run npm test");
		expect(
			describeToolCall({
				name: "run_commands",
				input: { commands: ["npm test"] },
				state: "output-error",
				error: "  \n ",
			}),
		).toBe("Run npm test");
	});
});
