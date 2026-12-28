import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProtocolError } from "@cline-remote/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createSettingEntry,
	MAX_SKILL_DESCRIPTION_LENGTH,
	settingEntryContent,
	settingEntryPath,
	slugifySettingName,
} from "./settings-authoring.js";

function errorFrom(fn: () => unknown): ProtocolError {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected ProtocolError");
}

async function asyncErrorFrom(fn: () => Promise<unknown>): Promise<ProtocolError> {
	try {
		await fn();
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected ProtocolError");
}

describe("settings authoring", () => {
	let workspaceRoot: string;

	beforeEach(() => {
		workspaceRoot = mkdtempSync(join(tmpdir(), "cr-settings-"));
	});

	afterEach(() => {
		rmSync(workspaceRoot, { recursive: true, force: true });
	});

	it("slugifies valid names and preserves safe characters", () => {
		expect(slugifySettingName("Style guide")).toBe("style-guide");
		expect(slugifySettingName("  Release notes v1.2 ")).toBe("release-notes-v1-2");
		expect(slugifySettingName("my_rule-2")).toBe("my-rule-2");
	});

	it("rejects invalid names and path traversal", () => {
		const bad = [
			"",
			"   ",
			"../escape",
			"a/b",
			"a\\b",
			"..",
			"..hidden",
			".hidden",
			"-leading",
			"bad:name",
			"x".repeat(65),
		];
		for (const name of bad) {
			const error = errorFrom(() => slugifySettingName(name));
			expect(error.code, name).toBe("invalid_params");
		}
	});

	it("derives rule and skill paths inside the workspace", () => {
		expect(settingEntryPath(workspaceRoot, "rule", "style-guide")).toBe(
			join(workspaceRoot, ".clinerules", "style-guide.md"),
		);
		expect(settingEntryPath(workspaceRoot, "skill", "unity-pipeline")).toBe(
			join(workspaceRoot, ".cline", "skills", "unity-pipeline", "SKILL.md"),
		);
	});

	it("builds rule content with an H1 template unless a body is provided", () => {
		expect(
			settingEntryContent({ type: "rule", displayName: "Style guide", slug: "style-guide" }),
		).toBe("# Style guide\n");
		expect(
			settingEntryContent({
				type: "rule",
				displayName: "Style guide",
				slug: "style-guide",
				content: "Always test.\n",
			}),
		).toBe("Always test.\n");
	});

	it("builds skill frontmatter with name and quoted description", () => {
		const skill = settingEntryContent({
			type: "skill",
			displayName: "Release Notes",
			slug: "release-notes",
			description: "Draft release notes: concise?",
			content: "## Steps\n\nRun checks.\n",
		});
		expect(skill.startsWith("---\n")).toBe(true);
		expect(skill).toContain("name: release-notes");
		expect(skill).toContain('description: "Draft release notes: concise?"');
		expect(skill.endsWith("Run checks.\n")).toBe(true);
		expect(skill.match(/^---$/gm)).toHaveLength(2);
	});

	it("requires a skill description within the length budget", () => {
		const missing = errorFrom(() =>
			settingEntryContent({
				type: "skill",
				displayName: "Skill",
				slug: "skill",
				description: "   ",
			}),
		);
		expect(missing.code).toBe("invalid_params");
		const tooLong = errorFrom(() =>
			settingEntryContent({
				type: "skill",
				displayName: "Skill",
				slug: "skill",
				description: "x".repeat(MAX_SKILL_DESCRIPTION_LENGTH + 1),
			}),
		);
		expect(tooLong.code).toBe("invalid_params");
	});

	it("creates a rule file, creating .clinerules as needed", async () => {
		const result = await createSettingEntry({
			workspaceRoot,
			type: "rule",
			name: "Style guide",
		});
		expect(result.path).toBe(join(workspaceRoot, ".clinerules", "style-guide.md"));
		expect(readFileSync(result.path, "utf8")).toBe("# Style guide\n");
	});

	it("creates a skill folder with SKILL.md frontmatter", async () => {
		const result = await createSettingEntry({
			workspaceRoot,
			type: "skill",
			name: "Unity Pipeline",
			description: "Drive Unity from the CLI",
			content: "Run the pipeline.",
		});
		expect(result.path).toBe(join(workspaceRoot, ".cline", "skills", "unity-pipeline", "SKILL.md"));
		const contents = readFileSync(result.path, "utf8");
		expect(contents).toContain("name: unity-pipeline");
		expect(contents).toContain('description: "Drive Unity from the CLI"');
		expect(contents).toContain("Run the pipeline.");
	});

	it("refuses to overwrite existing rule or skill files", async () => {
		const existingRule = join(workspaceRoot, ".clinerules", "style-guide.md");
		mkdirSync(join(workspaceRoot, ".clinerules"), { recursive: true });
		writeFileSync(existingRule, "keep me", "utf8");
		const ruleError = await asyncErrorFrom(() =>
			createSettingEntry({ workspaceRoot, type: "rule", name: "Style guide" }),
		);
		expect(ruleError.code).toBe("already_exists");
		expect(readFileSync(existingRule, "utf8")).toBe("keep me");

		const existingSkill = join(workspaceRoot, ".cline", "skills", "unity-pipeline", "SKILL.md");
		mkdirSync(join(workspaceRoot, ".cline", "skills", "unity-pipeline"), { recursive: true });
		writeFileSync(existingSkill, "keep skill", "utf8");
		const skillError = await asyncErrorFrom(() =>
			createSettingEntry({
				workspaceRoot,
				type: "skill",
				name: "Unity Pipeline",
				description: "Drive Unity",
			}),
		);
		expect(skillError.code).toBe("already_exists");
		expect(readFileSync(existingSkill, "utf8")).toBe("keep skill");
	});

	it("does not create a rule when the name is invalid", async () => {
		const error = await asyncErrorFrom(() =>
			createSettingEntry({ workspaceRoot, type: "rule", name: "../escape" }),
		);
		expect(error.code).toBe("invalid_params");
		expect(existsSync(join(workspaceRoot, ".clinerules"))).toBe(false);
	});
});
