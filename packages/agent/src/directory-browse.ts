import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
	ProtocolError,
	type WorkspaceDirEntry,
	type WorkspaceDirShortcut,
	type WorkspaceDirsResult,
} from "@cline-remote/protocol";

/** Entry cap per directory listing (extra subdirectories set `truncated`). */
export const MAX_DIRECTORY_ENTRIES = 1000;

export interface DirectoryBrowseOptions {
	/** Directory used when no path is requested. Defaults to the user's home directory. */
	homeDir?: string;
	/** Configured workspaces surfaced as shortcuts. */
	workspaces?: readonly string[];
	/** Platform override (tests); Windows adds drive-root shortcuts. */
	platform?: NodeJS.Platform;
}

function expandHome(raw: string, homeDir: string): string {
	if (raw === "~") return homeDir;
	if (raw.startsWith("~/") || raw.startsWith("~\\")) return path.join(homeDir, raw.slice(2));
	return raw;
}

async function isDirectory(target: string): Promise<boolean> {
	try {
		return (await stat(target)).isDirectory();
	} catch {
		return false;
	}
}

/** Existing Windows drive roots (`C:\`, `D:\`, …). */
async function listDriveRoots(): Promise<string[]> {
	const roots: string[] = [];
	const probes = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`);
	for (const root of probes) {
		if (await isDirectory(root)) roots.push(root);
	}
	return roots;
}

/**
 * Lists the subdirectories of `requested` on the agent machine for the web folder picker.
 * Directories only (no file names or contents). Symlinked directories are followed; entries are
 * sorted case-insensitively and capped at {@link MAX_DIRECTORY_ENTRIES}. Invalid or unreadable
 * paths raise `ProtocolError("invalid_params")` with a user-facing message.
 */
export async function listDirectories(
	requested: string | undefined,
	opts: DirectoryBrowseOptions = {},
): Promise<WorkspaceDirsResult> {
	const homeDir = path.resolve(opts.homeDir ?? homedir());
	const platform = opts.platform ?? process.platform;

	const shortcuts: WorkspaceDirShortcut[] = [];
	const seenShortcuts = new Set<string>();
	const addShortcut = (label: string, target: string): void => {
		const resolved = path.resolve(target);
		if (seenShortcuts.has(resolved)) return;
		seenShortcuts.add(resolved);
		shortcuts.push({ label, path: resolved });
	};
	addShortcut("Home", homeDir);
	for (const workspace of opts.workspaces ?? []) {
		addShortcut(path.basename(workspace) || workspace, workspace);
	}
	if (platform === "win32") {
		for (const root of await listDriveRoots()) addShortcut(root, root);
	}

	const raw = requested?.trim() ?? "";
	const target = path.resolve(raw.length > 0 ? expandHome(raw, homeDir) : homeDir);

	let stats: Awaited<ReturnType<typeof stat>>;
	try {
		stats = await stat(target);
	} catch {
		throw new ProtocolError(
			"invalid_params",
			`Directory does not exist on this machine: ${target}`,
		);
	}
	if (!stats.isDirectory()) {
		throw new ProtocolError("invalid_params", `Not a directory: ${target}`);
	}

	let dirents: Dirent[];
	try {
		dirents = await readdir(target, { withFileTypes: true });
	} catch (error) {
		throw new ProtocolError(
			"invalid_params",
			`Cannot read directory ${target}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const entries: WorkspaceDirEntry[] = [];
	for (const dirent of dirents) {
		const entryPath = path.join(target, String(dirent.name));
		let directory = dirent.isDirectory();
		if (!directory && dirent.isSymbolicLink()) {
			directory = await isDirectory(entryPath);
		}
		if (!directory) continue;
		entries.push({ name: String(dirent.name), path: entryPath });
	}
	entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

	const truncated = entries.length > MAX_DIRECTORY_ENTRIES;
	const result: WorkspaceDirsResult = {
		path: target,
		entries: truncated ? entries.slice(0, MAX_DIRECTORY_ENTRIES) : entries,
		shortcuts,
	};
	const parent = path.dirname(target);
	if (parent !== target) result.parent = parent;
	if (truncated) result.truncated = true;
	return result;
}
