import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listDirectories, MAX_DIRECTORY_ENTRIES } from "./directory-browse.js";

describe("listDirectories", () => {
	const tempDirs: string[] = [];

	function makeTree(): string {
		const root = mkdtempSync(path.join(tmpdir(), "cr-browse-"));
		tempDirs.push(root);
		mkdirSync(path.join(root, "beta"));
		mkdirSync(path.join(root, "Alpha"));
		writeFileSync(path.join(root, "file.txt"), "x");
		return root;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("lists only subdirectories sorted case-insensitively with a parent", async () => {
		const root = makeTree();
		const result = await listDirectories(root, { homeDir: root, workspaces: [root] });
		expect(result.path).toBe(root);
		expect(result.parent).toBe(path.dirname(root));
		expect(result.entries).toEqual([
			{ name: "Alpha", path: path.join(root, "Alpha") },
			{ name: "beta", path: path.join(root, "beta") },
		]);
		expect(result.shortcuts?.[0]).toEqual({ label: "Home", path: root });
		expect(result.truncated).toBeUndefined();
	});

	it("defaults to the home directory and expands ~", async () => {
		const home = makeTree();
		const defaulted = await listDirectories(undefined, { homeDir: home });
		expect(defaulted.path).toBe(home);
		const expanded = await listDirectories("~/Alpha", { homeDir: home });
		expect(expanded.path).toBe(path.join(home, "Alpha"));
		expect(expanded.entries).toEqual([]);
	});

	it("omits the parent at the filesystem root", async () => {
		const root = path.parse(path.resolve(".")).root;
		const result = await listDirectories(root, { homeDir: root });
		expect(result.path).toBe(root);
		expect(result.parent).toBeUndefined();
	});

	it("rejects files and missing paths with invalid_params", async () => {
		const root = makeTree();
		await expect(listDirectories(path.join(root, "file.txt"), { homeDir: root })).rejects.toThrow(
			/Not a directory/,
		);
		await expect(listDirectories(path.join(root, "nope"), { homeDir: root })).rejects.toThrow(
			/does not exist on this machine/,
		);
	});

	it("caps listings and flags truncation", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "cr-browse-big-"));
		tempDirs.push(root);
		for (let index = 0; index < MAX_DIRECTORY_ENTRIES + 5; index += 1) {
			mkdirSync(path.join(root, `d${String(index).padStart(4, "0")}`));
		}
		const result = await listDirectories(root, { homeDir: root });
		expect(result.entries).toHaveLength(MAX_DIRECTORY_ENTRIES);
		expect(result.truncated).toBe(true);
	});
});
