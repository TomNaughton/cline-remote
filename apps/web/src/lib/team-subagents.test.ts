import type { ToolEventView } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { groupToolEventsByAgent, resolveAgentName, teamBannerText } from "./team-subagents";

function tool(overrides: Partial<ToolEventView> & { id: string }): ToolEventView {
	const base: ToolEventView = {
		id: overrides.id,
		toolCallId: overrides.id,
		name: "read_file",
		state: "output-available",
	};
	return { ...base, ...overrides };
}

describe("teamBannerText", () => {
	it("formats the team name, teammate count and task count", () => {
		expect(
			teamBannerText({
				teamName: "cline-remote",
				summary: {
					members: { total: 3, leadCount: 1, teammateCount: 2 },
					tasks: { total: 4 },
				},
			}),
		).toBe("Team cline-remote: 2 teammates · 4 tasks");
	});

	it("omits counts that are unavailable and returns undefined without a team", () => {
		expect(teamBannerText(undefined)).toBeUndefined();
		expect(teamBannerText({ teamName: "alpha" })).toBe("Team alpha");
		expect(teamBannerText({ summary: { teamName: "beta", tasks: { total: 1 } } })).toBe(
			"Team beta: 1 task",
		);
	});
});

describe("resolveAgentName", () => {
	it("prefers a member name from the summary and falls back to the agent id suffix", () => {
		const summary = {
			members: [{ agentId: "agent:researcher", name: "Researcher" }],
		};
		expect(resolveAgentName("agent:researcher", summary)).toBe("Researcher");
		expect(resolveAgentName("team:writer", summary)).toBe("writer");
		expect(resolveAgentName(undefined, summary)).toBe("Subagent");
	});
});

describe("groupToolEventsByAgent", () => {
	it("keeps lead cards in root and groups teammate/subagent cards per agent", () => {
		const tools = [
			tool({ id: "lead-1", agentId: "coordinator", teamRole: "lead" }),
			tool({ id: "spawn", name: "spawn_agent", agentId: "coordinator", teamRole: "lead" }),
			tool({ id: "sub-1", agentId: "researcher", teamRole: "teammate" }),
			tool({ id: "sub-2", agentId: "researcher", teamRole: "teammate" }),
			tool({ id: "nest-1", agentId: "researcher:helper" }),
			tool({ id: "plain" }),
		];
		const grouped = groupToolEventsByAgent(tools, {
			members: [{ agentId: "researcher", name: "Researcher" }],
		});
		expect(grouped.root.map((item) => item.id)).toEqual(["lead-1", "spawn", "plain"]);
		expect(
			grouped.groups.map((group) => ({ key: group.key, name: group.name, role: group.role })),
		).toEqual([
			{ key: "researcher", name: "Researcher", role: "teammate" },
			{ key: "researcher:helper", name: "helper", role: "subagent" },
		]);
		expect(grouped.groups[0]?.tools.map((item) => item.id)).toEqual(["sub-1", "sub-2"]);
	});
});
