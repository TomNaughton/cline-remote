import type { SessionSummary } from "@cline-remote/protocol";
import { pathBasename } from "./workspace-browse";

/** Group key for sessions whose record has no workspace root. */
export const NO_WORKSPACE_GROUP_KEY = "\u0000no-workspace";

/** Display label for the group (and picker option) of a missing workspace root. */
export const NO_WORKSPACE_LABEL = "No workspace";

/** Sessions sharing one workspace, in the order they appear in the session list. */
export interface SessionGroup {
	/** Stable key for collapse state; case-insensitive for Windows paths. */
	key: string;
	/** Full workspace path as recorded on the first session of the group. */
	workspaceRoot?: string;
	/** Short display label (folder name, disambiguated when folder names collide). */
	label: string;
	sessions: SessionSummary[];
}

function isWindowsPath(target: string): boolean {
	return /^[A-Za-z]:/.test(target) || target.includes("\\");
}

/** Trims a workspace root and normalizes separators/trailing slashes; `undefined` when blank. */
function normalizeWorkspacePath(workspaceRoot: string | undefined): string | undefined {
	const trimmed = workspaceRoot?.trim() ?? "";
	if (trimmed.length === 0) return undefined;
	const windows = isWindowsPath(trimmed);
	const unified = windows ? trimmed.replace(/\//g, "\\") : trimmed;
	const stripped = unified.replace(/[\\/]+$/, "");
	return stripped.length > 0 ? stripped : unified;
}

function pathSegments(target: string): string[] {
	return target.split(/[\\/]/).filter((segment) => segment.length > 0);
}

function shortWorkspaceLabel(workspaceRoot: string | undefined): string {
	const trimmed = workspaceRoot?.trim() ?? "";
	if (trimmed.length === 0) return NO_WORKSPACE_LABEL;
	return pathBasename(trimmed) || trimmed;
}

/**
 * Normalizes a workspace root into a grouping key. Windows paths are compared case-insensitively
 * (Cline records the same Windows folder with different drive-letter casing), POSIX paths stay
 * case-sensitive. Missing/blank roots share {@link NO_WORKSPACE_GROUP_KEY}.
 */
export function workspaceGroupKey(workspaceRoot: string | undefined): string {
	const normalized = normalizeWorkspacePath(workspaceRoot);
	if (normalized === undefined) return NO_WORKSPACE_GROUP_KEY;
	return isWindowsPath(normalized) ? normalized.toLowerCase() : normalized;
}

/**
 * Short display labels for workspace roots: the folder name, or `parent/folder` when two or more
 * roots share the same folder name (case-insensitive), so `…/Downloads/repo` and
 * `…/Projects/Repo` stay distinguishable in a narrow sidebar.
 */
export function workspaceLabels(workspaceRoots: readonly (string | undefined)[]): string[] {
	const labels = workspaceRoots.map((workspaceRoot) => shortWorkspaceLabel(workspaceRoot));
	const counts = new Map<string, number>();
	for (const label of labels) {
		const key = label.toLowerCase();
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return labels.map((label, index) => {
		const root = workspaceRoots[index]?.trim() ?? "";
		if (root.length === 0) return label;
		if ((counts.get(label.toLowerCase()) ?? 0) <= 1) return label;
		const segments = pathSegments(root);
		const parent = segments[segments.length - 2];
		const name = segments[segments.length - 1];
		return parent !== undefined && name !== undefined ? `${parent}/${name}` : label;
	});
}

/**
 * Groups sessions by their recorded workspace root, preserving the session list order: groups
 * appear in the order their workspace is first seen, and sessions keep their relative order
 * inside a group. Sessions without a workspace land in a trailing shared group.
 */
export function groupSessionsByWorkspace(sessions: readonly SessionSummary[]): SessionGroup[] {
	const byKey = new Map<string, SessionGroup>();
	for (const session of sessions) {
		const key = workspaceGroupKey(session.workspaceRoot);
		const existing = byKey.get(key);
		if (existing !== undefined) {
			existing.sessions.push(session);
			continue;
		}
		const workspaceRoot = session.workspaceRoot?.trim();
		const group: SessionGroup = {
			key,
			label: shortWorkspaceLabel(workspaceRoot),
			sessions: [session],
		};
		if (workspaceRoot !== undefined && workspaceRoot.length > 0)
			group.workspaceRoot = workspaceRoot;
		byKey.set(key, group);
	}
	const groups = [...byKey.values()];
	const labels = workspaceLabels(groups.map((group) => group.workspaceRoot));
	return groups.map((group, index) => ({
		...group,
		label: labels[index] ?? group.label,
	}));
}

/**
 * Workspace picker options for a new session: the agent's configured workspaces first, then every
 * workspace already used by a session on this machine (deduplicated case-insensitively on
 * Windows), so any workspace the PC has worked in can be picked without retyping a path.
 */
export function workspacePickerOptions(
	configured: readonly string[],
	sessions: readonly SessionSummary[],
): string[] {
	const options: string[] = [];
	const seen = new Set<string>();
	const add = (workspaceRoot: string | undefined): void => {
		const trimmed = workspaceRoot?.trim() ?? "";
		if (trimmed.length === 0) return;
		const key = workspaceGroupKey(trimmed);
		if (seen.has(key)) return;
		seen.add(key);
		options.push(trimmed);
	};
	for (const workspaceRoot of configured) add(workspaceRoot);
	for (const session of sessions) add(session.workspaceRoot);
	return options;
}
