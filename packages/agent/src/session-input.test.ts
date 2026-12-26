import type { StartSessionParams } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { buildSessionStartInput } from "./session-input.js";

function params(overrides: Partial<StartSessionParams> = {}): StartSessionParams {
	return {
		prompt: "Fix the bug",
		mode: "act",
		providerId: "anthropic",
		modelId: "claude-sonnet-4",
		...overrides,
	};
}

describe("buildSessionStartInput", () => {
	it("builds the default start input", () => {
		const input = buildSessionStartInput(params(), { workspaceRoot: "/repo" });
		expect(input.source).toBe("web");
		expect(input.interactive).toBe(true);
		expect(input.config).toEqual({
			workspaceRoot: "/repo",
			cwd: "/repo",
			providerId: "anthropic",
			modelId: "claude-sonnet-4",
			mode: "act",
			systemPrompt: "",
			enableTools: true,
			enableSpawnAgent: true,
			enableAgentTeams: false,
			teamName: "cline-remote",
			missionLogIntervalSteps: 3,
			missionLogIntervalMs: 120_000,
			checkpoint: { enabled: true },
		});
		expect(input.sessionMetadata).toEqual({
			source: "web",
			mode: "act",
			systemPrompt: "",
			maxIterations: undefined,
			reasonLevel: undefined,
			autoApproveTools: false,
		});
		// Regression: @cline/core defaults autoApproveTools to true; remote sessions must ask.
		expect(input.toolPolicies).toEqual({ "*": { autoApprove: false } });
		// The prompt is dispatched via `sendMessage` right after the session starts.
		expect((input as { prompt?: string }).prompt).toBeUndefined();
	});

	it("uses params.workspaceRoot as the session workspace and cwd, with opts.cwd as fallback", () => {
		const withParam = buildSessionStartInput(params({ workspaceRoot: "/other" }), {
			workspaceRoot: "/repo",
			cwd: "/start",
		});
		expect(withParam.config.workspaceRoot).toBe("/other");
		expect(withParam.config.cwd).toBe("/other");

		const withOptsCwd = buildSessionStartInput(params(), {
			workspaceRoot: "/repo",
			cwd: "/start",
		});
		expect(withOptsCwd.config.workspaceRoot).toBe("/repo");
		expect(withOptsCwd.config.cwd).toBe("/start");
	});

	it("passes systemPrompt, maxIterations, mode and teamName through", () => {
		const input = buildSessionStartInput(
			params({ mode: "plan", systemPrompt: "Be brief", maxIterations: 7 }),
			{ workspaceRoot: "/repo", teamName: "custom-team" },
		);
		expect(input.config.mode).toBe("plan");
		expect(input.config.systemPrompt).toBe("Be brief");
		expect(input.config.maxIterations).toBe(7);
		expect(input.config.teamName).toBe("custom-team");
		expect(input.sessionMetadata).toEqual({
			source: "web",
			mode: "plan",
			systemPrompt: "Be brief",
			maxIterations: 7,
			reasonLevel: undefined,
			autoApproveTools: false,
		});
	});

	it("maps reasonLevel to thinking/reasoningEffort", () => {
		const none = buildSessionStartInput(params({ reasonLevel: "none" }), {
			workspaceRoot: "/repo",
		});
		expect(none.config.thinking).toBe(false);
		expect(none.config.reasoningEffort).toBeUndefined();

		for (const level of ["low", "medium", "high", "xhigh", "max"] as const) {
			const input = buildSessionStartInput(params({ reasonLevel: level }), {
				workspaceRoot: "/repo",
			});
			expect(input.config.thinking).toBe(true);
			expect(input.config.reasoningEffort).toBe(level);
			expect(input.sessionMetadata?.reasonLevel).toBe(level);
		}

		const unset = buildSessionStartInput(params(), { workspaceRoot: "/repo" });
		expect(unset.config.thinking).toBeUndefined();
		expect(unset.config.reasoningEffort).toBeUndefined();
	});

	it("requires approval by default and only auto-approves when explicitly requested", () => {
		const denied = buildSessionStartInput(params({ autoApproveTools: false }), {
			workspaceRoot: "/repo",
		});
		expect(denied.toolPolicies).toEqual({ "*": { autoApprove: false } });
		expect(denied.sessionMetadata?.autoApproveTools).toBe(false);

		const auto = buildSessionStartInput(params({ autoApproveTools: true }), {
			workspaceRoot: "/repo",
		});
		expect(auto.toolPolicies).toEqual({ "*": { autoApprove: true } });
		expect(auto.sessionMetadata?.autoApproveTools).toBe(true);

		const unspecified = buildSessionStartInput(params(), { workspaceRoot: "/repo" });
		expect(unspecified.toolPolicies).toEqual({ "*": { autoApprove: false } });
		expect(unspecified.sessionMetadata?.autoApproveTools).toBe(false);
	});
});
