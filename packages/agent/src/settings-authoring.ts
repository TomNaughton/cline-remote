import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ProtocolError } from "@cline-remote/protocol";

/** Maximum accepted display name length (matches the protocol `settings.create` schema). */
export const MAX_SETTING_NAME_LENGTH = 64;
/** Maximum skill description length (Cline's SKILL.md frontmatter budget). */
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export type SettingAuthoringType = "rule" | "skill";

export interface CreateSettingAuthoringInput {
	/** Workspace directory the new rule/skill is created in. */
	workspaceRoot: string;
	type: SettingAuthoringType;
	/** Display name typed by the user (validated, then slugged for the file/folder name). */
	name: string;
	/** Required for skills (max 1024 chars); ignored for rules. */
	description?: string;
	/** Optional markdown body; rules default to an H1 with the name. */
	content?: string;
}

function errorCodeOf(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : undefined;
}

/**
 * Validates a customisation entry name and returns the filesystem slug.
 *
 * Names start with an alphanumeric and may contain letters, digits, spaces, `.`, `_`, `-` (max
 * 64 chars). Path separators and `..` are rejected so the slug can never escape the target
 * directory.
 */
export function slugifySettingName(name: string): string {
	const trimmed = name.trim();
	if (
		trimmed.length === 0 ||
		trimmed.length > MAX_SETTING_NAME_LENGTH ||
		!NAME_PATTERN.test(trimmed) ||
		trimmed.includes("..")
	) {
		throw new ProtocolError(
			"invalid_params",
			"Name must start with a letter or digit, contain only letters, digits, spaces, '.', '_' or '-', have no '..' or path separators, and be at most 64 characters long.",
		);
	}
	const slug = trimmed
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	if (slug.length === 0) {
		throw new ProtocolError("invalid_params", "Name must include at least one letter or digit.");
	}
	return slug;
}

/** Relative/absolute path for a new rule or skill entry inside `workspaceRoot`. */
export function settingEntryPath(
	workspaceRoot: string,
	type: SettingAuthoringType,
	slug: string,
): string {
	return type === "rule"
		? path.join(workspaceRoot, ".clinerules", `${slug}.md`)
		: path.join(workspaceRoot, ".cline", "skills", slug, "SKILL.md");
}

/** Builds the markdown file contents for a new rule or skill. */
export function settingEntryContent(input: {
	type: SettingAuthoringType;
	displayName: string;
	slug: string;
	description?: string;
	content?: string;
}): string {
	const body = input.content;
	if (input.type === "rule") {
		return body !== undefined && body.trim().length > 0 ? body : `# ${input.displayName.trim()}\n`;
	}
	const description = input.description?.trim() ?? "";
	if (description.length === 0) {
		throw new ProtocolError("invalid_params", "A skill description is required.");
	}
	if (description.length > MAX_SKILL_DESCRIPTION_LENGTH) {
		throw new ProtocolError(
			"invalid_params",
			`A skill description must be at most ${MAX_SKILL_DESCRIPTION_LENGTH} characters.`,
		);
	}
	const header = [
		"---",
		`name: ${input.slug}`,
		`description: ${JSON.stringify(description)}`,
		"---",
		"",
	].join("\n");
	if (body === undefined || body.trim().length === 0) return header;
	const normalized = body.replace(/\r\n/g, "\n").trimEnd();
	return `${header}\n${normalized}\n`;
}

/**
 * Creates a single workspace rule (`<root>/.clinerules/<slug>.md`) or skill
 * (`<root>/.cline/skills/<slug>/SKILL.md`). Refuses to overwrite an existing file with
 * `ProtocolError("already_exists")`.
 */
export async function createSettingEntry(
	input: CreateSettingAuthoringInput,
): Promise<{ path: string }> {
	const displayName = input.name.trim();
	const slug = slugifySettingName(displayName);
	const targetPath = settingEntryPath(input.workspaceRoot, input.type, slug);
	const contents = settingEntryContent({
		type: input.type,
		displayName,
		slug,
		...(input.description !== undefined ? { description: input.description } : {}),
		...(input.content !== undefined ? { content: input.content } : {}),
	});
	await mkdir(path.dirname(targetPath), { recursive: true });
	try {
		await writeFile(targetPath, contents, { encoding: "utf8", flag: "wx" });
	} catch (error) {
		if (errorCodeOf(error) === "EEXIST") {
			throw new ProtocolError("already_exists", `A file already exists at ${targetPath}.`);
		}
		throw new ProtocolError(
			"rpc_failed",
			`Failed to create ${input.type} at ${targetPath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return { path: targetPath };
}
