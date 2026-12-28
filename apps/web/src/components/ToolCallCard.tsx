import type { ToolEventView } from "@cline-remote/protocol";
import { useState } from "react";
import { copyWithFeedback } from "../lib/clipboard";
import { type ContextMenuItem, openContextMenuFromEvent } from "../lib/context-menu";
import { prettyJson } from "../lib/format";
import { useAppStore } from "../lib/store";
import { describeToolCall } from "../lib/tool-summary";

const MAX_JSON_BYTES = 20_000;

type ToolState = ToolEventView["state"];

const STATE_BADGE: Record<ToolState, { label: string; className: string }> = {
	"input-available": { label: "running", className: "text-mint-300" },
	"output-available": { label: "completed", className: "text-emerald-400" },
	"output-error": { label: "failed", className: "text-red-400" },
};

function SpinnerIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			aria-hidden="true"
			className="animate-spin"
		>
			<path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round" />
		</svg>
	);
}

function CheckIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			aria-hidden="true"
		>
			<path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	);
}

function CrossIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="12"
			height="12"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			aria-hidden="true"
		>
			<path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
		</svg>
	);
}

function StateIcon({ state }: { state: ToolState }) {
	if (state === "input-available") return <SpinnerIcon />;
	if (state === "output-available") return <CheckIcon />;
	return <CrossIcon />;
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
	const [showAll, setShowAll] = useState(false);
	const full = prettyJson(value);
	if (full.length === 0) return null;
	const shown = showAll ? full : prettyJson(value, MAX_JSON_BYTES);
	const truncated = !showAll && shown !== full;
	return (
		<div className="min-w-0">
			<div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
				{label}
			</div>
			<pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-xs text-slate-300">
				{shown}
			</pre>
			{truncated && (
				<button
					type="button"
					onClick={() => setShowAll(true)}
					className="mt-1 text-xs font-medium text-mint-400 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
				>
					Show all ({Math.round(new TextEncoder().encode(full).length / 1024)} kB)
				</button>
			)}
		</div>
	);
}

/**
 * Collapsible card for one tool call: compact header with the tool name, a short description of
 * what it is doing and the state badge; expanding reveals pretty JSON input/output/error.
 */
export function ToolCallCard({ tool }: { tool: ToolEventView }) {
	const [open, setOpen] = useState(false);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const badge = STATE_BADGE[tool.state];
	const description = describeToolCall(tool);
	const hasDetails =
		tool.input !== undefined || tool.output !== undefined || tool.error !== undefined;
	const menuItems = (): ContextMenuItem[] => {
		const items: ContextMenuItem[] = [];
		if (tool.input !== undefined) {
			items.push({
				type: "item",
				id: "copy-input",
				label: "Copy input",
				onSelect: () => copyWithFeedback(prettyJson(tool.input), "tool input", pushToast),
			});
		}
		if (tool.output !== undefined) {
			items.push({
				type: "item",
				id: "copy-output",
				label: "Copy output",
				onSelect: () => copyWithFeedback(prettyJson(tool.output), "tool output", pushToast),
			});
		}
		if (tool.error !== undefined) {
			items.push({
				type: "item",
				id: "copy-error",
				label: "Copy error",
				onSelect: () => copyWithFeedback(tool.error ?? "", "tool error", pushToast),
			});
		}
		return items;
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: right-click enhancement; text selection uses the native menu.
		<div
			className="mb-2 overflow-hidden rounded-lg border border-slate-800 bg-slate-900/70"
			onContextMenu={(event) =>
				openContextMenuFromEvent(event, menuItems(), {
					ariaLabel: `Tool call ${tool.name} actions`,
				})
			}
		>
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				aria-expanded={open}
				className="flex w-full items-center gap-2 px-3 py-2 text-left pointer-coarse:min-h-11"
			>
				<svg
					viewBox="0 0 24 24"
					width="12"
					height="12"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					aria-hidden="true"
					className={`shrink-0 text-slate-500 transition-transform ${open ? "rotate-90" : ""}`}
				>
					<path d="M9 6l6 6-6 6" />
				</svg>
				<svg
					viewBox="0 0 24 24"
					width="14"
					height="14"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					aria-hidden="true"
					className="shrink-0 text-slate-400"
				>
					<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-2.4 2.6-2.6z" />
				</svg>
				<span className="max-w-[45%] shrink-0 truncate font-mono text-xs text-slate-200">
					{tool.name}
				</span>
				<span className="min-w-0 flex-1 truncate text-xs text-slate-400">{description}</span>
				<span
					className={`flex shrink-0 items-center gap-1 text-[11px] font-medium pointer-coarse:text-xs ${badge.className}`}
				>
					<StateIcon state={tool.state} />
					{badge.label}
				</span>
			</button>
			{open && hasDetails && (
				<div className="space-y-2 border-t border-slate-800 px-3 py-2">
					<JsonBlock label="Input" value={tool.input} />
					<JsonBlock label="Output" value={tool.output} />
					{tool.error !== undefined && (
						<div className="min-w-0">
							<div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
								Error
							</div>
							<pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-red-900/60 bg-red-950/40 p-2 font-mono text-xs text-red-300">
								{tool.error}
							</pre>
						</div>
					)}
				</div>
			)}
		</div>
	);
}
