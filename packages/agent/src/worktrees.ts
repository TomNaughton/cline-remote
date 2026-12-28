import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { ProtocolError } from "@cline-remote/protocol";
import { defaultClineDataDir } from "./provider-defaults.js";

const execFileAsync = promisify(execFile);

/** Maximum length of a worktree directory name (matches the CLI's slug budget). */
export const WORKTREE_NAME_MAX_LENGTH = 48;
const WORKTREE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,48}$/;

/**
 * Normalizes a user-supplied worktree name into a safe directory name matching
 * `^[A-Za-z0-9._-]{1,48}$`: invalid runs become `-`, repeated dashes collapse, leading/trailing
 * dashes and dots are trimmed and the result is cut to 48 characters. Throws
 * `ProtocolError("invalid_name")` when nothing usable remains (e.g. `""`, `".."`, `"///"`).
 */
export function slugifyWorktreeName(name: string): string {
	const slug = name
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-.]+/, "")
		.slice(0, WORKTREE_NAME_MAX_LENGTH)
		.replace(/[-.]+$/, "");
	if (slug.length === 0 || !WORKTREE_NAME_PATTERN.test(slug)) {
		throw new ProtocolError("invalid_name", `Invalid worktree name: ${name}`);
	}
	return slug;
}

/** Default worktree name when the caller did not supply one: `wt-YYYYMMDD-HHMMSS`. */
export function defaultWorktreeName(now: Date = new Date()): string {
	const pad = (value: number): string => String(value).padStart(2, "0");
	const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
	const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `wt-${date}-${time}`;
}

/**
 * The directory worktrees are created in: `<CLINE_DATA_DIR>/../worktrees`, i.e.
 * `~/.cline/worktrees` for Cline's default data dir `~/.cline/data` (matching the CLI's
 * `--worktree` convention).
 */
export function worktreesRoot(dataDir?: string, env: NodeJS.ProcessEnv = process.env): string {
	const base = dataDir?.trim() || defaultClineDataDir(env);
	return path.join(path.dirname(path.resolve(base)), "worktrees");
}

export interface WorktreeOptions {
	/** Cline data dir (defaults to `CLINE_DATA_DIR` / `~/.cline/data`). */
	dataDir?: string;
	/** Overrides the computed worktrees root (tests). */
	worktreesRoot?: string;
	/** Environment used to resolve the default data dir (tests). */
	env?: NodeJS.ProcessEnv;
}

function resolveWorktreesRoot(options: WorktreeOptions): string {
	return path.resolve(options.worktreesRoot ?? worktreesRoot(options.dataDir, options.env));
}

/** True when `target` is strictly inside `root` (not equal to it). */
function isWithinDirectory(root: string, target: string): boolean {
	const relative = path.relative(root, target);
	return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

interface GitResult {
	ok: boolean;
	stdout: string;
	stderr: string;
}

async function runGit(args: string[]): Promise<GitResult> {
	try {
		const { stdout, stderr } = await execFileAsync("git", args, {
			windowsHide: true,
			maxBuffer: 4 * 1024 * 1024,
		});
		return { ok: true, stdout: String(stdout).trim(), stderr: String(stderr).trim() };
	} catch (error) {
		const candidate = error as { code?: unknown; stdout?: unknown; stderr?: unknown };
		if (candidate.code === "ENOENT") {
			throw new ProtocolError(
				"git_failed",
				"git is not available on this machine (install git and make sure it is on PATH).",
			);
		}
		return {
			ok: false,
			stdout: typeof candidate.stdout === "string" ? candidate.stdout.trim() : "",
			stderr: typeof candidate.stderr === "string" ? candidate.stderr.trim() : "",
		};
	}
}

/** Resolves the repository top-level directory for `repoRoot`, rejecting non-repos. */
async function resolveRepoRoot(repoRoot: string): Promise<string> {
	const candidate = path.resolve(repoRoot);
	const result = await runGit(["-C", candidate, "rev-parse", "--show-toplevel"]);
	const topLevel = result.stdout.split(/\r?\n/)[0]?.trim() ?? "";
	if (!result.ok || topLevel.length === 0) {
		throw new ProtocolError("not_a_git_repo", `Not a git repository: ${candidate}`);
	}
	return path.resolve(topLevel);
}

/** First free path under `root` for `slug` (`slug`, `slug-2`, `slug-3`, …). */
function uniqueWorktreePath(root: string, slug: string): string {
	let candidate = path.join(root, slug);
	let attempt = 1;
	while (existsSync(candidate)) {
		attempt += 1;
		const suffix = `-${attempt}`;
		const base = slug
			.slice(0, Math.max(1, WORKTREE_NAME_MAX_LENGTH - suffix.length))
			.replace(/[-.]+$/, "");
		candidate = path.join(root, `${base}${suffix}`);
	}
	return candidate;
}

export interface CreateWorktreeResult {
	/** Absolute path of the created worktree under the worktrees root. */
	path: string;
	/** Commit the worktree's detached HEAD points at. */
	baseCommit?: string;
}

/**
 * Creates a detached git worktree of the repository at `repoRoot` under the worktrees root
 * (`~/.cline/worktrees/<slug>`). The worktree name is slugified; collisions get a numeric
 * suffix. Returns the absolute worktree path and the base commit.
 */
export async function createWorktree(
	repoRoot: string,
	name?: string,
	options: WorktreeOptions = {},
): Promise<CreateWorktreeResult> {
	const root = resolveWorktreesRoot(options);
	const repo = await resolveRepoRoot(repoRoot);
	const slug =
		name !== undefined && name.trim().length > 0
			? slugifyWorktreeName(name)
			: defaultWorktreeName();
	const target = uniqueWorktreePath(root, slug);

	const head = await runGit(["-C", repo, "rev-parse", "HEAD"]);
	const baseCommit = head.stdout.split(/\r?\n/)[0]?.trim() ?? "";
	if (!head.ok || baseCommit.length === 0) {
		throw new ProtocolError(
			"git_failed",
			`Repository has no commits to create a worktree from: ${repo}`,
		);
	}

	await mkdir(root, { recursive: true });
	const added = await runGit(["-C", repo, "worktree", "add", "--detach", target, "HEAD"]);
	if (!added.ok) {
		const detail = added.stderr || added.stdout || "git worktree add failed";
		if (/already exists/i.test(detail)) {
			throw new ProtocolError("already_exists", `Worktree path already exists: ${target}`);
		}
		throw new ProtocolError("git_failed", `Failed to create worktree at ${target}: ${detail}`);
	}
	return { path: target, baseCommit };
}

/**
 * Removes a worktree created under the worktrees root (`git worktree remove` + `git worktree
 * prune`). Refuses paths outside the worktrees root and refuses worktrees with uncommitted
 * changes unless `force` is true.
 */
export async function removeWorktree(
	repoRoot: string,
	worktreePath: string,
	force = false,
	options: WorktreeOptions = {},
): Promise<void> {
	const root = resolveWorktreesRoot(options);
	const target = path.resolve(worktreePath);
	if (!isWithinDirectory(root, target)) {
		throw new ProtocolError(
			"invalid_params",
			`Refusing to remove a path outside the worktrees directory (${root}): ${target}`,
		);
	}
	const repo = await resolveRepoRoot(repoRoot);
	const args = ["-C", repo, "worktree", "remove"];
	if (force) args.push("--force");
	args.push(target);
	const removed = await runGit(args);
	if (!removed.ok) {
		const detail = removed.stderr || removed.stdout || "git worktree remove failed";
		if (/modified or untracked|use --force/i.test(detail)) {
			throw new ProtocolError(
				"git_failed",
				`Worktree has uncommitted changes: ${target} (pass force to discard them).`,
			);
		}
		throw new ProtocolError("git_failed", `Failed to remove worktree ${target}: ${detail}`);
	}
	await runGit(["-C", repo, "worktree", "prune"]);
}
