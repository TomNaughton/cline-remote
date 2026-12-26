/** Built-in web composer slash commands, interpreted by the agent before the turn is sent. */
export type BuiltinSlashCommand = "act" | "plan" | "deep-planning";

/** Names of the built-ins, in palette order (the web composer keeps its own copy for display). */
export const BUILTIN_SLASH_COMMANDS: readonly BuiltinSlashCommand[] = [
	"deep-planning",
	"plan",
	"act",
];

/**
 * Planning preamble for `/deep-planning`: mirrors the VS Code extension's deep planning flow
 * (silent investigation → clarifying questions → `implementation_plan.md` → ordered steps).
 */
export const DEEP_PLANNING_PREAMBLE = `Deep planning mode. Before writing any code or editing files:

1. Investigate the codebase thoroughly: read the relevant files, trace the data flow, and identify existing patterns and constraints.
2. If requirements are ambiguous, ask targeted clarifying questions instead of guessing.
3. Produce a comprehensive implementation plan and write it to \`implementation_plan.md\` in the workspace root (goals, affected files, step-by-step changes, risks, verification steps).
4. Break the work into a trackable, ordered task list.

Do not start implementing until the plan is approved.`;

export interface SlashCommandInput {
	prompt: string;
	mode: "act" | "plan";
}

export interface SlashCommandResult {
	/** Rewritten prompt (the command token removed / preamble prepended). */
	prompt: string;
	/** Effective mode for the turn. */
	mode: "act" | "plan";
	/** Set when a built-in command was consumed. */
	command?: BuiltinSlashCommand;
}

/**
 * Resolves a leading built-in slash command in a composer prompt:
 *
 * - `/plan <text>` → Plan mode with the text as prompt;
 * - `/act <text>` → Act mode with the text as prompt;
 * - `/deep-planning <text>` → Plan mode with {@link DEEP_PLANNING_PREAMBLE} prepended.
 *
 * A bare built-in without a message resolves to an empty prompt (callers reject it with a
 * user-facing error). Unknown `/name` tokens (workspace skills and workflows) and prompts without
 * a leading `/` are returned unchanged so Cline's own runtime command handling applies.
 */
export function resolveSlashCommand(input: SlashCommandInput): SlashCommandResult {
	const leading = input.prompt.trimStart();
	if (!leading.startsWith("/")) return { prompt: input.prompt, mode: input.mode };
	const match = /^\/([A-Za-z0-9:_-]+)(?:\s+([\s\S]*))?$/.exec(leading);
	if (!match) return { prompt: input.prompt, mode: input.mode };
	const name = (match[1] ?? "").toLowerCase();
	const args = (match[2] ?? "").trim();
	if (name !== "plan" && name !== "act" && name !== "deep-planning") {
		return { prompt: input.prompt, mode: input.mode };
	}
	const command = name as BuiltinSlashCommand;
	if (args.length === 0) {
		return { prompt: "", mode: command === "act" ? "act" : "plan", command };
	}
	if (command === "plan") return { prompt: args, mode: "plan", command };
	if (command === "act") return { prompt: args, mode: "act", command };
	return {
		prompt: `${DEEP_PLANNING_PREAMBLE}\n\n${args}`,
		mode: "plan",
		command,
	};
}

/** User-facing error for a built-in slash command that was sent without a message. */
export function emptySlashCommandMessage(command: BuiltinSlashCommand): string {
	return `Add a message after /${command}, e.g. /${command} summarize this repository.`;
}
