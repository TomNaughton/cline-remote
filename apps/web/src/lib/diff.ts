/** Line-based diff helpers for the checkpoint diff dialog (no external dependency). */

export type DiffLineType = "same" | "add" | "remove";

export interface DiffLine {
	type: DiffLineType;
	text: string;
}

export interface DiffSummary {
	added: number;
	removed: number;
}

/** Max LCS table cells (1 byte each) before falling back to a replace-all block. */
const MAX_LCS_CELLS = 16_000_000;

function splitLines(text: string): string[] {
	if (text.length === 0) return [];
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	// A trailing newline does not create a real extra line.
	if (lines[lines.length - 1] === "") lines.pop();
	return lines;
}

/**
 * Computes a unified, line-based diff with an LCS over the middle section (identical prefix and
 * suffix lines are trimmed first so long shared regions cost nothing). Empty sides return only
 * the other side's lines (all `add` or all `remove`).
 */
export function diffLines(left: string, right: string): DiffLine[] {
	const a = splitLines(left);
	const b = splitLines(right);

	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA -= 1;
		endB -= 1;
	}

	const lines: DiffLine[] = [];
	for (let i = 0; i < start; i += 1) {
		lines.push({ type: "same", text: a[i] ?? "" });
	}

	const midA = a.slice(start, endA);
	const midB = b.slice(start, endB);
	const n = midA.length;
	const m = midB.length;

	if (n > 0 && m > 0 && (n + 1) * (m + 1) <= MAX_LCS_CELLS) {
		// 1 = take from A (remove), 2 = take from B (add), 3 = match (same).
		const width = m + 1;
		const dir = new Uint8Array((n + 1) * width);
		let prev = new Uint32Array(width);
		let curr = new Uint32Array(width);
		for (let i = 1; i <= n; i += 1) {
			curr[0] = 0;
			const lineA = midA[i - 1] ?? "";
			for (let j = 1; j <= m; j += 1) {
				const up = prev[j] ?? 0;
				const leftValue = curr[j - 1] ?? 0;
				if (lineA === (midB[j - 1] ?? "")) {
					curr[j] = (prev[j - 1] ?? 0) + 1;
					dir[i * width + j] = 3;
				} else if (up > leftValue) {
					curr[j] = up;
					dir[i * width + j] = 1;
				} else {
					curr[j] = leftValue;
					dir[i * width + j] = 2;
				}
			}
			const swap = prev;
			prev = curr;
			curr = swap;
		}
		const middle: DiffLine[] = [];
		let i = n;
		let j = m;
		while (i > 0 && j > 0) {
			const direction = dir[i * width + j];
			if (direction === 3) {
				middle.push({ type: "same", text: midA[i - 1] ?? "" });
				i -= 1;
				j -= 1;
			} else if (direction === 1) {
				middle.push({ type: "remove", text: midA[i - 1] ?? "" });
				i -= 1;
			} else {
				middle.push({ type: "add", text: midB[j - 1] ?? "" });
				j -= 1;
			}
		}
		while (i > 0) {
			middle.push({ type: "remove", text: midA[i - 1] ?? "" });
			i -= 1;
		}
		while (j > 0) {
			middle.push({ type: "add", text: midB[j - 1] ?? "" });
			j -= 1;
		}
		middle.reverse();
		lines.push(...middle);
	} else {
		// One side is empty, or the changed region is too large for a full LCS table.
		for (const line of midA) lines.push({ type: "remove", text: line });
		for (const line of midB) lines.push({ type: "add", text: line });
	}

	for (let i = endA; i < a.length; i += 1) {
		lines.push({ type: "same", text: a[i] ?? "" });
	}

	return lines;
}

/** Counts added and removed lines in a diff. */
export function summarizeDiff(lines: readonly DiffLine[]): DiffSummary {
	let added = 0;
	let removed = 0;
	for (const line of lines) {
		if (line.type === "add") added += 1;
		else if (line.type === "remove") removed += 1;
	}
	return { added, removed };
}
