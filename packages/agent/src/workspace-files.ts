const DEFAULT_LIMIT = 50;

function scoreFile(file: string, needle: string): number | undefined {
	const lower = file.toLowerCase();
	const slash = lower.lastIndexOf("/");
	const base = slash >= 0 ? lower.slice(slash + 1) : lower;
	if (base === needle) return 0;
	if (base.startsWith(needle)) return 1;
	if (base.includes(needle)) return 2;
	if (lower.includes(needle)) return 3;
	return undefined;
}

/**
 * Ranks and filters workspace files (POSIX-separated, workspace-relative) for `@` mention
 * autocomplete: basename match ranks before path-only matches, ties break alphabetically.
 * With an empty query the shallowest paths come first. Files whose path contains whitespace are
 * excluded — `@cline/core` parses mentions as `@\S+`, so they could never resolve.
 */
export function filterWorkspaceFiles(
	files: Iterable<string>,
	query: string | undefined,
	limit: number = DEFAULT_LIMIT,
): string[] {
	const needle = (query ?? "").trim().toLowerCase();
	const candidates: Array<{ file: string; score: number }> = [];
	for (const file of files) {
		if (file.length === 0 || /\s/.test(file)) continue;
		const score = needle.length === 0 ? file.split("/").length : scoreFile(file, needle);
		if (score === undefined) continue;
		candidates.push({ file, score });
	}
	candidates.sort((a, b) => a.score - b.score || a.file.localeCompare(b.file));
	return candidates.slice(0, limit).map((candidate) => candidate.file);
}
