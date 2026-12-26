import { stat } from "node:fs/promises";
import path from "node:path";
import { ProtocolError } from "@cline-remote/protocol";

/** Normalizes a path for membership comparison (case-insensitive on Windows). */
export function normalizeWorkspaceKey(target: string): string {
	const resolved = path.resolve(target);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export interface WorkspaceResolverOptions {
	/** Workspaces configured on the agent (`--workspace` flags); the first is the default. */
	configured: readonly string[];
	/** Directory probe (tests inject a stub); defaults to a real `stat` check. */
	isDirectory?: (target: string) => Promise<boolean>;
}

async function defaultIsDirectory(target: string): Promise<boolean> {
	try {
		return (await stat(target)).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Resolves the workspace requested for a session (or file/command listing):
 *
 * - blank → the primary configured workspace;
 * - matching a configured workspace → that workspace (no filesystem probe needed);
 * - otherwise a **custom workspace**: it must be an absolute path to an existing directory on
 *   this machine (hybrid picker: configured list plus custom paths).
 *
 * Throws `ProtocolError("invalid_params")` with a user-facing message when the path is invalid.
 */
export async function resolveWorkspaceRoot(
	requested: string | undefined,
	opts: WorkspaceResolverOptions,
): Promise<string> {
	const isDirectory = opts.isDirectory ?? defaultIsDirectory;
	const trimmed = requested?.trim() ?? "";
	if (trimmed.length === 0) {
		const primary = opts.configured[0];
		if (primary === undefined) {
			throw new ProtocolError("invalid_params", "No workspace is configured on this agent.");
		}
		return primary;
	}
	const resolved = path.resolve(trimmed);
	const key = normalizeWorkspaceKey(resolved);
	for (const candidate of opts.configured) {
		if (normalizeWorkspaceKey(candidate) === key) return candidate;
	}
	if (!path.isAbsolute(trimmed)) {
		throw new ProtocolError("invalid_params", `Workspace path must be absolute: ${requested}`);
	}
	if (!(await isDirectory(resolved))) {
		throw new ProtocolError(
			"invalid_params",
			`Workspace directory does not exist on this machine: ${resolved}`,
		);
	}
	return resolved;
}
