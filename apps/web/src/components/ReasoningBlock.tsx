import { useEffect, useState } from "react";
import { copyWithFeedback } from "../lib/clipboard";
import { openContextMenuFromEvent } from "../lib/context-menu";
import { truncate } from "../lib/format";
import { useAppStore } from "../lib/store";

export interface ReasoningBlockProps {
	text: string;
	/** Whether the assistant message has visible body text (reasoning starts collapsed then). */
	hasBody: boolean;
}

/** Collapsible "Thinking" block rendered above the assistant answer. */
export function ReasoningBlock({ text, hasBody }: ReasoningBlockProps) {
	const [open, setOpen] = useState(!hasBody);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	useEffect(() => {
		if (hasBody) setOpen(false);
	}, [hasBody]);

	const preview = truncate(text.replace(/\s+/g, " ").trim(), 80);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: right-click enhancement; text selection uses the native menu.
		<div
			className="mb-2 rounded-lg border border-slate-800 bg-slate-900/50"
			onContextMenu={(event) =>
				openContextMenuFromEvent(
					event,
					[
						{
							type: "item",
							id: "copy-thinking",
							label: "Copy thinking",
							onSelect: () => copyWithFeedback(text, "thinking", pushToast),
						},
					],
					{ ariaLabel: "Thinking actions" },
				)
			}
		>
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				aria-expanded={open}
				className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-slate-400 hover:text-slate-200 pointer-coarse:min-h-11"
			>
				<svg
					viewBox="0 0 24 24"
					width="12"
					height="12"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					aria-hidden="true"
					className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
				>
					<path d="M9 6l6 6-6 6" />
				</svg>
				<span className="shrink-0">Thinking</span>
				{!open && preview.length > 0 && (
					<span className="min-w-0 flex-1 truncate font-normal text-slate-500">{preview}</span>
				)}
			</button>
			{open && (
				<div className="whitespace-pre-wrap break-words border-t border-slate-800 px-3 py-2 text-xs leading-relaxed text-slate-400">
					{text}
				</div>
			)}
		</div>
	);
}
