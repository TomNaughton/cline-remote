import type { ClineCoreStartInput } from "@cline/core";
import type { StartSessionParams } from "@cline-remote/protocol";

export interface SessionInputOptions {
	workspaceRoot: string;
	cwd?: string;
	teamName?: string;
	/** Origin workspace when the session runs in a worktree (`metadata.worktreeOf`). */
	worktreeOf?: string;
}

type StartConfig = ClineCoreStartInput["config"];

const DEFAULT_TEAM_NAME = "cline-remote";
export const MISSION_LOG_INTERVAL_STEPS = 3;
export const MISSION_LOG_INTERVAL_MS = 120_000;

/**
 * Maps a protocol `reasonLevel` onto Cline's `thinking` / `reasoningEffort` config fields:
 * `"none"` disables reasoning, every other level enables it with that effort
 * (`low|medium|high|xhigh|max` — all accepted by `ClineCoreStartInput.config.reasoningEffort`).
 */
export function reasoningConfigFor(
	reasonLevel: StartSessionParams["reasonLevel"],
): Partial<Pick<StartConfig, "thinking" | "reasoningEffort">> {
	if (reasonLevel === undefined) return {};
	if (reasonLevel === "none") return { thinking: false };
	return { thinking: true, reasoningEffort: reasonLevel };
}

/**
 * Builds the `ClineCoreStartInput` for a session created from the web UI, mirroring
 * `apps/cline-hub/src/server/sessions.ts#buildSessionStartInput`. The prompt itself is not part
 * of the start input — it is dispatched right after via `sendMessage`.
 *
 * The session is marked `interactive: true` (required for approval capability routing) and
 * always installs an explicit wildcard tool policy: `autoApproveTools` defaults to `true` (tools
 * run without browser approval, matching `@cline/core`'s own default), and the caller can pass
 * `autoApproveTools: false` to route every tool through our `requestToolApproval` capability.
 * Subagents are opt-in (`enableSubagents: true`) and agent teams default to off.
 */
export function buildSessionStartInput(
	params: StartSessionParams,
	opts: SessionInputOptions,
): ClineCoreStartInput {
	const systemPrompt = params.systemPrompt ?? "";
	const autoApproveTools = params.autoApproveTools !== false;
	const workspaceRoot = params.workspaceRoot ?? opts.workspaceRoot;
	const config: StartConfig = {
		workspaceRoot,
		cwd: params.workspaceRoot ?? opts.cwd ?? opts.workspaceRoot,
		providerId: params.providerId,
		modelId: params.modelId,
		mode: params.mode,
		systemPrompt,
		...reasoningConfigFor(params.reasonLevel),
		enableTools: true,
		enableSpawnAgent: params.enableSubagents === true,
		enableAgentTeams: params.enableTeams === true,
		teamName: opts.teamName ?? DEFAULT_TEAM_NAME,
		missionLogIntervalSteps: MISSION_LOG_INTERVAL_STEPS,
		missionLogIntervalMs: MISSION_LOG_INTERVAL_MS,
		checkpoint: { enabled: true },
	};
	if (params.maxIterations !== undefined) config.maxIterations = params.maxIterations;
	// Compaction defaults are left untouched (absent) unless the caller configures them; the
	// settings are persisted in metadata so the rebuild sync can re-apply them on later turns.
	if (params.compaction !== undefined) config.compaction = { ...params.compaction };

	const input: ClineCoreStartInput = {
		// `SessionSource.WEB` — kept as a literal so this module only type-imports `@cline/core`.
		source: "web",
		interactive: true,
		config,
		toolPolicies: { "*": { autoApprove: autoApproveTools } },
		sessionMetadata: {
			source: "web",
			mode: params.mode,
			systemPrompt,
			maxIterations: params.maxIterations,
			reasonLevel: params.reasonLevel,
			autoApproveTools,
			enableTeams: params.enableTeams === true,
			enableSubagents: params.enableSubagents === true,
			...(params.compaction !== undefined ? { compaction: { ...params.compaction } } : {}),
			...(opts.worktreeOf !== undefined ? { worktreeOf: opts.worktreeOf } : {}),
		},
	};
	if (params.userImages !== undefined && params.userImages.length > 0) {
		input.userImages = params.userImages;
	}
	return input;
}
