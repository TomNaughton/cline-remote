import { describe, expect, it } from "vitest";
import {
	DEEP_PLANNING_PREAMBLE,
	emptySlashCommandMessage,
	resolveSlashCommand,
} from "./slash-commands.js";

describe("resolveSlashCommand", () => {
	it("leaves ordinary prompts and unknown commands untouched", () => {
		expect(resolveSlashCommand({ prompt: "hello", mode: "act" })).toEqual({
			prompt: "hello",
			mode: "act",
		});
		expect(resolveSlashCommand({ prompt: "/release-notes v1", mode: "act" })).toEqual({
			prompt: "/release-notes v1",
			mode: "act",
		});
		// A slash mid-message is not a command.
		expect(resolveSlashCommand({ prompt: "run /plan now", mode: "act" })).toEqual({
			prompt: "run /plan now",
			mode: "act",
		});
	});

	it("switches mode for /plan and /act", () => {
		expect(resolveSlashCommand({ prompt: "/plan fix the build", mode: "act" })).toEqual({
			prompt: "fix the build",
			mode: "plan",
			command: "plan",
		});
		expect(resolveSlashCommand({ prompt: "  /ACT ship it", mode: "plan" })).toEqual({
			prompt: "ship it",
			mode: "act",
			command: "act",
		});
	});

	it("expands /deep-planning into plan mode with the planning preamble", () => {
		const result = resolveSlashCommand({
			prompt: "/deep-planning migrate the settings page",
			mode: "act",
		});
		expect(result.mode).toBe("plan");
		expect(result.command).toBe("deep-planning");
		expect(result.prompt).toBe(`${DEEP_PLANNING_PREAMBLE}\n\nmigrate the settings page`);
		expect(result.prompt).toContain("implementation_plan.md");
	});

	it("keeps multi-line arguments", () => {
		const result = resolveSlashCommand({ prompt: "/plan line one\nline two", mode: "act" });
		expect(result.prompt).toBe("line one\nline two");
		expect(result.mode).toBe("plan");
	});

	it("returns an empty prompt for bare built-ins (rejected by callers)", () => {
		expect(resolveSlashCommand({ prompt: "/plan", mode: "act" })).toEqual({
			prompt: "",
			mode: "plan",
			command: "plan",
		});
		expect(emptySlashCommandMessage("plan")).toContain("Add a message after /plan");
	});
});
