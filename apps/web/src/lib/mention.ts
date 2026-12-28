/** A completion token in the composer (`@file` mention or leading `/command`). */
export interface CompletionToken {
	/** Index of the trigger character (`@` or `/`). */
	start: number;
	/** End index (exclusive) of the token text after the trigger. */
	end: number;
	/** Text typed after the trigger (may be empty). */
	query: string;
}

/**
 * Finds an active `@` mention token ending at the caret. Mirrors Cline core's mention parser:
 * the `@` must start the message or follow whitespace, so `user@example.com` does not trigger,
 * and the query stops at whitespace or another `@`.
 */
export function findMentionQuery(text: string, caret: number): CompletionToken | undefined {
	if (caret < 0 || caret > text.length) return undefined;
	const before = text.slice(0, caret);
	const match = /(^|\s)@([^\s@]*)$/.exec(before);
	if (!match) return undefined;
	const query = match[2] ?? "";
	const start = caret - query.length - 1;
	return { start, end: caret, query };
}

/**
 * Finds a leading `/command` token when the caret is still inside the first word of the message
 * (slash commands only apply at the start of a message).
 */
export function findSlashQuery(text: string, caret: number): CompletionToken | undefined {
	if (caret < 0 || caret > text.length) return undefined;
	const before = text.slice(0, caret);
	const match = /^(\s*)\/([^\s/]*)$/.exec(before);
	if (!match) return undefined;
	const leading = match[1] ?? "";
	const query = match[2] ?? "";
	return { start: leading.length, end: caret, query };
}

export interface CompletionResult {
	text: string;
	caret: number;
}

/**
 * Replaces `[token.start, token.end)` with `insertion`, appending a space unless the text already
 * continues with whitespace, and returns the caret position right after the inserted text.
 */
export function applyCompletion(
	text: string,
	token: CompletionToken,
	insertion: string,
): CompletionResult {
	const needsSpace = !/\s/.test(text.charAt(token.end));
	const suffix = needsSpace ? " " : "";
	const next = `${text.slice(0, token.start)}${insertion}${suffix}${text.slice(token.end)}`;
	return { text: next, caret: token.start + insertion.length + suffix.length };
}

export type SlashCompletionKind = "builtin" | "skill" | "workflow" | "plugin";

export interface SlashCompletion {
	name: string;
	kind: SlashCompletionKind;
	description?: string;
}

/** Minimal workspace command shape needed to merge it into the palette. */
export interface WorkspaceSlashCommandLike {
	name: string;
	kind: "skill" | "workflow";
	description?: string;
}

/** Minimal plugin command shape needed to merge it into the palette. */
export interface PluginSlashCommandLike {
	name: string;
	description?: string;
}

/** Built-in composer commands (interpreted by the agent before the turn is sent). */
export const BUILTIN_SLASH_COMPLETIONS: readonly SlashCompletion[] = [
	{
		name: "deep-planning",
		kind: "builtin",
		description: "Plan mode: investigate, clarify, write implementation_plan.md, then implement",
	},
	{ name: "plan", kind: "builtin", description: "Send this message in Plan mode" },
	{ name: "act", kind: "builtin", description: "Send this message in Act mode" },
];

/**
 * Builds the `/` palette in order: built-ins, then workspace skills/workflows, then plugin
 * commands (kind `plugin`).
 */
export function mergeSlashCompletions(
	workspaceCommands: readonly WorkspaceSlashCommandLike[],
	pluginCommands: readonly PluginSlashCommandLike[],
): SlashCompletion[] {
	return [
		...BUILTIN_SLASH_COMPLETIONS,
		...workspaceCommands.map((command) => ({
			name: command.name,
			kind: command.kind,
			...(command.description !== undefined ? { description: command.description } : {}),
		})),
		...pluginCommands.map((command) => ({
			name: command.name,
			kind: "plugin" as const,
			...(command.description !== undefined ? { description: command.description } : {}),
		})),
	];
}

/** Case-insensitive substring filter over the command palette entries. */
export function filterSlashCompletions(
	query: string,
	completions: readonly SlashCompletion[],
): SlashCompletion[] {
	const needle = query.trim().toLowerCase();
	if (needle.length === 0) return [...completions];
	return completions.filter((completion) => completion.name.toLowerCase().includes(needle));
}
