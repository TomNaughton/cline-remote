import type { ClineCoreStartInput } from "@cline/core";
import type { StartSessionParams } from "@cline-remote/protocol";

export interface SessionInputOptions {
	workspaceRoot: string;
	cwd?: string;
	teamName?: string;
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
 * always installs an explicit wildcard tool policy: `@cline/core` defaults `autoApproveTools` to
 * `true`, which would execute every tool without ever calling our `requestToolApproval`
 * capability. Remote sessions therefore require browser approval unless the caller explicitly
 * sets `autoApproveTools: true`.
 */
export function buildSessionStartInput(
	params: StartSessionParams,
	opts: SessionInputOptions,
): ClineCoreStartInput {
	const systemPrompt = params.systemPrompt ?? "";
	const autoApproveTools = params.autoApproveTools === true;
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
		enableSpawnAgent: true,
		enableAgentTeams: false,
		teamName: opts.teamName ?? DEFAULT_TEAM_NAME,
		missionLogIntervalSteps: MISSION_LOG_INTERVAL_STEPS,
		missionLogIntervalMs: MISSION_LOG_INTERVAL_MS,
		checkpoint: { enabled: true },
	};
	if (params.maxIterations !== undefined) config.maxIterations = params.maxIterations;

	return {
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
		},
	};
}
