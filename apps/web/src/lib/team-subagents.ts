import type { ToolEventView } from "@cline-remote/protocol";

function recordOf(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function numberAt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export interface TeamBannerSource {
	teamName?: string;
	summary?: unknown;
}

/**
 * One-line team banner text derived from a `team.progress` summary:
 * `Team <name>: N teammates · M tasks` (parts with unavailable counts are omitted).
 */
export function teamBannerText(team: TeamBannerSource | undefined): string | undefined {
	if (team === undefined) return undefined;
	const summary = recordOf(team.summary);
	const rawName =
		team.teamName ?? (typeof summary?.teamName === "string" ? summary.teamName : undefined);
	const name = rawName?.trim();
	const members = recordOf(summary?.members);
	const tasks = recordOf(summary?.tasks);
	const teammates = numberAt(members?.teammateCount) ?? numberAt(members?.total);
	const taskCount = numberAt(tasks?.total);
	const parts: string[] = [];
	if (teammates !== undefined) {
		parts.push(`${teammates} ${teammates === 1 ? "teammate" : "teammates"}`);
	}
	if (taskCount !== undefined) {
		parts.push(`${taskCount} ${taskCount === 1 ? "task" : "tasks"}`);
	}
	const label = name !== undefined && name.length > 0 ? `Team ${name}` : "Team";
	return parts.length > 0 ? `${label}: ${parts.join(" · ")}` : label;
}

/**
 * Resolves a display name for an agent id, preferring a member name carried by the team summary
 * (when it lists members) and falling back to the last segment of the id.
 */
export function resolveAgentName(agentId: string | undefined, summary: unknown): string {
	if (agentId === undefined || agentId.length === 0) return "Subagent";
	const summaryRecord = recordOf(summary);
	for (const key of ["members", "agents", "teammates"]) {
		const list = summaryRecord?.[key];
		if (!Array.isArray(list)) continue;
		for (const entry of list) {
			const record = recordOf(entry);
			if (record === undefined) continue;
			const id =
				typeof record.agentId === "string"
					? record.agentId
					: typeof record.id === "string"
						? record.id
						: undefined;
			if (id !== agentId) continue;
			const label =
				typeof record.name === "string"
					? record.name
					: typeof record.label === "string"
						? record.label
						: undefined;
			if (label !== undefined && label.trim().length > 0) return label.trim();
		}
	}
	const suffix = agentId
		.split(/[:\-_/.]/)
		.filter((part) => part.length > 0)
		.pop();
	return suffix ?? agentId;
}

export interface ToolAgentGroup {
	/** Stable key for React lists (agent id, or a role fallback). */
	key: string;
	agentId?: string;
	role: "teammate" | "subagent";
	name: string;
	tools: ToolEventView[];
}

export interface GroupedToolEvents {
	/** Lead/root cards rendered as today. */
	root: ToolEventView[];
	/** Subagent/teammate cards grouped per agent (in first-seen order). */
	groups: ToolAgentGroup[];
}

/**
 * Partitions a message's tool events by issuing agent: cards without attribution (or carrying the
 * root agent id) stay in `root`; cards with `teamRole === "teammate"` or an `agentId` different
 * from the root agent are grouped per agent.
 */
export function groupToolEventsByAgent(
	tools: readonly ToolEventView[],
	summary?: unknown,
): GroupedToolEvents {
	const rootAgentId =
		tools.find((tool) => tool.teamRole === "lead" && tool.agentId !== undefined)?.agentId ??
		tools.find((tool) => tool.teamRole !== "teammate" && tool.agentId !== undefined)?.agentId;
	const root: ToolEventView[] = [];
	const groups = new Map<string, ToolAgentGroup>();
	for (const tool of tools) {
		const isSubagent =
			tool.teamRole === "teammate" || (tool.agentId !== undefined && tool.agentId !== rootAgentId);
		if (!isSubagent) {
			root.push(tool);
			continue;
		}
		const role: ToolAgentGroup["role"] = tool.teamRole === "teammate" ? "teammate" : "subagent";
		const key = tool.agentId ?? `${role}:unnamed`;
		const existing = groups.get(key);
		if (existing !== undefined) {
			existing.tools.push(tool);
			if (role === "teammate") existing.role = "teammate";
			continue;
		}
		groups.set(key, {
			key,
			...(tool.agentId !== undefined ? { agentId: tool.agentId } : {}),
			role,
			name: resolveAgentName(tool.agentId, summary),
			tools: [tool],
		});
	}
	return { root, groups: [...groups.values()] };
}
