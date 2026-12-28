import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ProtocolError } from "@cline-remote/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
	createWorktree,
	defaultWorktreeName,
	removeWorktree,
	slugifyWorktreeName,
	WORKTREE_NAME_MAX_LENGTH,
	worktreesRoot,
} from "./worktrees.js";

function git(cwd: string, args: string[]): string {
	return execFileSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function initRepo(dir: string): string {
	git(dir, ["init"]);
	git(dir, ["config", "user.email", "test@example.com"]);
	git(dir, ["config", "user.name", "Test User"]);
	writeFileSync(path.join(dir, "README.md"), "hello\n");
	git(dir, ["add", "."]);
	git(dir, ["commit", "-m", "initial commit"]);
	return git(dir, ["rev-parse", "HEAD"]);
}

async function errorFrom(promise: Promise<unknown>): Promise<ProtocolError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected the call to reject with ProtocolError");
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("slugifyWorktreeName", () => {
	it("keeps safe names and normalizes unsafe input", () => {
		expect(slugifyWorktreeName("fix-login")).toBe("fix-login");
		expect(slugifyWorktreeName("  Fix Login / #42  ")).toBe("Fix-Login-42");
		expect(slugifyWorktreeName("a..b")).toBe("a..b");
		expect(slugifyWorktreeName("--edge--")).toBe("edge");
	});

	it("caps the slug at the maximum length and strips trailing separators", () => {
		const slug = slugifyWorktreeName(`${"a".repeat(60)}`);
		expect(slug.length).toBeLessThanOrEqual(WORKTREE_NAME_MAX_LENGTH);
		expect(slug).toMatch(/^[A-Za-z0-9._-]{1,48}$/);
		expect(slugifyWorktreeName(`${"a".repeat(47)}-b`)).toHaveLength(47);
	});

	it("rejects names that slugify to nothing", () => {
		for (const bad of ["", "   ", "..", "///", "-.-"]) {
			let caught: unknown;
			try {
				slugifyWorktreeName(bad);
			} catch (error) {
				caught = error;
			}
			expect(caught, bad).toBeInstanceOf(ProtocolError);
			expect((caught as ProtocolError).code, bad).toBe("invalid_name");
		}
	});

	it("builds a timestamp default name", () => {
		const name = defaultWorktreeName(new Date(2026, 11, 27, 9, 3, 4));
		expect(name).toBe("wt-20261227-090304");
		expect(name).toMatch(/^[A-Za-z0-9._-]{1,48}$/);
	});
});

describe("worktreesRoot", () => {
	it("resolves <dataDir>/../worktrees", () => {
		expect(worktreesRoot("/home/dev/.cline/data")).toBe(path.resolve("/home/dev/.cline/worktrees"));
	});

	it("falls back to CLINE_DATA_DIR and then the default data dir", () => {
		expect(worktreesRoot(undefined, { CLINE_DATA_DIR: "/custom/cline/data" })).toBe(
			path.resolve("/custom/cline/worktrees"),
		);
		expect(worktreesRoot(undefined, {})).toMatch(/\.cline[/\\]worktrees$/);
	});
});

describe("createWorktree", () => {
	it("creates a detached worktree under the worktrees root and returns its base commit", async () => {
		const repo = makeTempDir("cr-repo-");
		const root = makeTempDir("cr-worktrees-");
		const baseCommit = initRepo(repo);

		const created = await createWorktree(repo, "Fix Login!", { worktreesRoot: root });
		expect(created.path).toBe(path.join(root, "Fix-Login"));
		expect(existsSync(created.path)).toBe(true);
		expect(created.baseCommit).toBe(baseCommit);
		// Detached HEAD: `rev-parse --abbrev-ref HEAD` prints "HEAD" for a detached checkout.
		expect(git(created.path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("HEAD");
		expect(git(created.path, ["rev-parse", "HEAD"])).toBe(baseCommit);
		// The main checkout is untouched.
		expect(git(repo, ["status", "--porcelain"])).toBe("");
	});

	it("adds a numeric suffix when the worktree name collides", async () => {
		const repo = makeTempDir("cr-repo-");
		const root = makeTempDir("cr-worktrees-");
		initRepo(repo);

		const first = await createWorktree(repo, "task", { worktreesRoot: root });
		const second = await createWorktree(repo, "task", { worktreesRoot: root });
		const third = await createWorktree(repo, "task", { worktreesRoot: root });
		expect(first.path).toBe(path.join(root, "task"));
		expect(second.path).toBe(path.join(root, "task-2"));
		expect(third.path).toBe(path.join(root, "task-3"));
		expect(existsSync(second.path)).toBe(true);
		expect(existsSync(third.path)).toBe(true);
	});

	it("rejects non-git directories and invalid names", async () => {
		const plain = makeTempDir("cr-plain-");
		const root = makeTempDir("cr-worktrees-");
		const notRepo = await errorFrom(createWorktree(plain, "task", { worktreesRoot: root }));
		expect(notRepo.code).toBe("not_a_git_repo");

		const repo = makeTempDir("cr-repo-");
		initRepo(repo);
		const invalid = await errorFrom(createWorktree(repo, "..", { worktreesRoot: root }));
		expect(invalid.code).toBe("invalid_name");
	});
});

describe("removeWorktree", () => {
	it("removes a clean worktree and prunes its metadata", async () => {
		const repo = makeTempDir("cr-repo-");
		const root = makeTempDir("cr-worktrees-");
		initRepo(repo);
		const created = await createWorktree(repo, "clean", { worktreesRoot: root });

		await removeWorktree(repo, created.path, false, { worktreesRoot: root });
		expect(existsSync(created.path)).toBe(false);
		expect(git(repo, ["worktree", "list"])).not.toContain(created.path);
	});

	it("refuses a dirty worktree unless forced", async () => {
		const repo = makeTempDir("cr-repo-");
		const root = makeTempDir("cr-worktrees-");
		initRepo(repo);
		const created = await createWorktree(repo, "dirty", { worktreesRoot: root });
		writeFileSync(path.join(created.path, "untracked.txt"), "changes\n");

		const refused = await errorFrom(
			removeWorktree(repo, created.path, false, { worktreesRoot: root }),
		);
		expect(refused.code).toBe("git_failed");
		expect(refused.message).toMatch(/uncommitted changes/i);
		expect(existsSync(created.path)).toBe(true);

		await removeWorktree(repo, created.path, true, { worktreesRoot: root });
		expect(existsSync(created.path)).toBe(false);
	});

	it("rejects paths outside the worktrees root", async () => {
		const repo = makeTempDir("cr-repo-");
		const root = makeTempDir("cr-worktrees-");
		const elsewhere = makeTempDir("cr-elsewhere-");
		initRepo(repo);
		mkdirSync(elsewhere, { recursive: true });

		const outside = await errorFrom(
			removeWorktree(repo, elsewhere, false, { worktreesRoot: root }),
		);
		expect(outside.code).toBe("invalid_params");
		expect(outside.message).toMatch(/outside the worktrees directory/i);

		const rootItself = await errorFrom(removeWorktree(repo, root, false, { worktreesRoot: root }));
		expect(rootItself.code).toBe("invalid_params");

		const traversal = await errorFrom(
			removeWorktree(repo, path.join(root, "..", "escape"), false, { worktreesRoot: root }),
		);
		expect(traversal.code).toBe("invalid_params");
	});
});
