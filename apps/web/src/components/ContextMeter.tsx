import type { SessionContext } from "@cline-remote/protocol";
import {
	DEFAULT_MAX_INPUT_TOKENS,
	formatContextUsage,
	formatCost,
	formatTokens,
} from "../lib/format";

/**
 * Slim context-window meter shown in the composer footer: bar + `12.4k / 200k · 6 %`.
 * Colors: neutral below 70 %, amber at 70 %+, red at 90 %+. The tooltip spells out the token
 * counts, cache tokens and the session's aggregate cost. Hidden until a request reports usage;
 * falls back to a 128k "estimated" budget when the model metadata has no context window.
 */
export function ContextMeter({ context }: { context: SessionContext | undefined }) {
	const used = context?.usedTokens;
	if (used === undefined || !Number.isFinite(used) || used < 0) return null;
	const reportedMax = context?.maxInputTokens;
	const estimated = reportedMax === undefined;
	const max = reportedMax ?? DEFAULT_MAX_INPUT_TOKENS;
	const label = formatContextUsage(used, max);
	if (label.length === 0) return null;

	const percent = Math.max(0, Math.round((used / max) * 100));
	const tone = percent >= 90 ? "red" : percent >= 70 ? "amber" : "neutral";
	const barClass =
		tone === "red" ? "bg-red-500" : tone === "amber" ? "bg-amber-400" : "bg-mint-500/80";
	const textClass =
		tone === "red" ? "text-red-300" : tone === "amber" ? "text-amber-300" : "text-slate-400";

	const usage = context?.aggregateUsage;
	const tooltip: string[] = [
		`Context: ${formatTokens(used)} / ${formatTokens(max)} tokens (${percent} %)${
			estimated ? " — estimated budget" : ""
		}`,
	];
	if (usage?.cacheReadTokens !== undefined || usage?.cacheWriteTokens !== undefined) {
		tooltip.push(
			`Cache: ${formatTokens(usage.cacheReadTokens ?? 0)} read · ${formatTokens(usage.cacheWriteTokens ?? 0)} write`,
		);
	}
	const cost = formatCost(usage?.totalCost);
	if (cost !== "") tooltip.push(`Session cost: ${cost}`);
	if (context?.compaction?.updatedAt !== undefined) {
		const updated = new Date(context.compaction.updatedAt);
		if (!Number.isNaN(updated.getTime())) {
			tooltip.push(`Last compacted: ${updated.toLocaleString()}`);
		}
	}

	return (
		<div
			title={tooltip.join("\n")}
			className="flex min-w-0 items-center gap-2 text-[11px] text-slate-500 pointer-coarse:text-xs"
		>
			<span
				aria-hidden="true"
				className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-slate-800"
			>
				<span
					className={`block h-full rounded-full ${barClass}`}
					style={{ width: `${Math.min(100, Math.max(2, percent))}%` }}
				/>
			</span>
			<span className={`truncate font-mono ${textClass}`}>
				{label}
				{estimated ? " · estimated" : ""}
			</span>
		</div>
	);
}
