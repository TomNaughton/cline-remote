import type { Usage } from "@cline-remote/protocol";
import { formatCost, formatTokens } from "../lib/format";

/** Token / cost summary shown after a completed turn (`turn.done` usage). */
export function UsageBadge({ usage }: { usage: Usage }) {
	const tokens: string[] = [];
	if (usage.inputTokens !== undefined) tokens.push(`${formatTokens(usage.inputTokens)} in`);
	if (usage.outputTokens !== undefined) tokens.push(`${formatTokens(usage.outputTokens)} out`);
	const cost = formatCost(usage.totalCost);
	if (tokens.length === 0 && cost === "") return null;

	return (
		<div className="flex items-center gap-2 text-[11px] text-slate-500 pointer-coarse:text-xs">
			{tokens.length > 0 && <span>{tokens.join(" / ")} tokens</span>}
			{cost !== "" && (
				<span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-400">{cost}</span>
			)}
		</div>
	);
}
