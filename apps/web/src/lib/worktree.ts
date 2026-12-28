/**
 * Helpers for worktree sessions in the web UI. The browser does not know the machine's Cline
 * data dir, so the "inside `~/.cline/worktrees`" check is a path heuristic here; the agent
 * enforces the authoritative guard in `workspace.removeWorktree`.
 */

/** True when `target` looks like a worktree directory under `~/.cline/worktrees/`. */
export function isUnderClineWorktrees(target: string | undefined): boolean {
	const value = (target ?? "").trim();
	if (value.length === 0) return false;
	const normalized = value.replace(/\\/g, "/").replace(/\/+$/, "");
	return /\/\.cline\/worktrees\/[^/]+$/i.test(normalized);
}

/** Tooltip for a session's worktree badge: full worktree path plus its origin workspace. */
export function worktreeBadgeTitle(
	workspaceRoot: string | undefined,
	worktreeOf: string | undefined,
): string {
	const path = (workspaceRoot ?? "").trim();
	const from = (worktreeOf ?? "").trim();
	if (path.length > 0 && from.length > 0) return `Worktree: ${path} (from ${from})`;
	if (path.length > 0) return `Worktree: ${path}`;
	return "Worktree session";
}
