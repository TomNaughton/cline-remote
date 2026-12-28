import type { ChatMessage } from "@cline-remote/protocol";
import { useState } from "react";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { copyWithFeedback } from "../lib/clipboard";
import { type ContextMenuItem, openContextMenuFromEvent } from "../lib/context-menu";
import { useAppStore } from "../lib/store";
import { groupToolEventsByAgent, type ToolAgentGroup } from "../lib/team-subagents";
import { DialogFrame } from "./AddMachineDialog";
import { ReasoningBlock } from "./ReasoningBlock";
import { ToolCallCard } from "./ToolCallCard";

const MARKDOWN_COMPONENTS: Components = {
	a: ({ href, title, children }) => (
		<a href={href} title={title} target="_blank" rel="noreferrer">
			{children}
		</a>
	),
};

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeHighlight];

function StreamingCaret() {
	return (
		<span
			aria-hidden="true"
			className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-slate-300"
		/>
	);
}

function AssistantBody({ text }: { text: string }) {
	return (
		<div className="markdown text-slate-100">
			<ReactMarkdown
				remarkPlugins={REMARK_PLUGINS}
				rehypePlugins={REHYPE_PLUGINS}
				components={MARKDOWN_COMPONENTS}
			>
				{text}
			</ReactMarkdown>
		</div>
	);
}

/** Thumbnails for a message's image attachments; clicking one opens a lightbox dialog. */
function MessageImages({ images }: { images: string[] }) {
	const [activeIndex, setActiveIndex] = useState<number | undefined>(undefined);
	const active = activeIndex !== undefined ? images[activeIndex] : undefined;
	return (
		<>
			<div className="flex max-w-[85%] flex-wrap justify-end gap-2">
				{images.map((src, index) => (
					<button
						// biome-ignore lint/suspicious/noArrayIndexKey: identical images share a data URL; the index disambiguates them.
						key={`${index}:${src.length}:${src.slice(-16)}`}
						type="button"
						onClick={() => setActiveIndex(index)}
						aria-label={`Open image ${index + 1}`}
						className="overflow-hidden rounded-lg border border-mint-900/70 focus:outline-none focus:ring-2 focus:ring-mint-500/50"
					>
						<img
							src={src}
							alt={`Attachment ${index + 1}`}
							className="h-24 w-24 object-cover sm:h-28 sm:w-28"
						/>
					</button>
				))}
			</div>
			{active !== undefined && (
				<DialogFrame
					title={`Image ${(activeIndex ?? 0) + 1} of ${images.length}`}
					onClose={() => setActiveIndex(undefined)}
				>
					<img
						src={active}
						alt="Attachment preview"
						className="mx-auto max-h-[75vh] w-auto max-w-full rounded-lg object-contain"
					/>
				</DialogFrame>
			)}
		</>
	);
}

/** Collapsible section grouping the tool cards of one subagent/teammate. */
function AgentToolGroup({ group }: { group: ToolAgentGroup }) {
	const [open, setOpen] = useState(true);
	const label = group.role === "teammate" ? "Teammate" : "Subagent";
	return (
		<div className="mb-2 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/40">
			<button
				type="button"
				onClick={() => setOpen((value) => !value)}
				aria-expanded={open}
				className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs pointer-coarse:min-h-11"
			>
				<svg
					viewBox="0 0 24 24"
					width="10"
					height="10"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					aria-hidden="true"
					className={`shrink-0 text-slate-500 transition-transform ${open ? "rotate-90" : ""}`}
				>
					<path d="M9 6l6 6-6 6" />
				</svg>
				<span className="shrink-0 text-slate-400">
					{label}{" "}
					<span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
						{group.name}
					</span>
				</span>
				<span className="min-w-0 flex-1 truncate text-[11px] text-slate-500">
					{group.tools.length} {group.tools.length === 1 ? "tool call" : "tool calls"}
				</span>
			</button>
			{open && (
				<div className="border-t border-slate-800 px-2 pt-2">
					{group.tools.map((tool) => (
						<ToolCallCard key={tool.toolCallId ?? tool.id} tool={tool} />
					))}
				</div>
			)}
		</div>
	);
}

export interface MessageItemProps {
	message: ChatMessage;
	/** True for the trailing assistant message while a turn is streaming. */
	showCaret: boolean;
	/**
	 * When provided, offers "Fork from here" in the assistant-message context menu (the fork is
	 * anchored at this message). Omitted for the last message, where fork-all covers it.
	 */
	onForkFromHere?: () => void;
	/** Team progress summary used to label teammate groups when available. */
	teamSummary?: unknown;
}

/** One transcript entry: user bubble, assistant block (reasoning + tools + markdown), or meta line. */
export function MessageItem({ message, showCaret, onForkFromHere, teamSummary }: MessageItemProps) {
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const copyItem = (
		id: string,
		label: string,
		toastLabel: string,
		text: string,
	): ContextMenuItem => ({
		type: "item",
		id,
		label,
		onSelect: () => copyWithFeedback(text, toastLabel, pushToast),
	});

	if (message.role === "user") {
		const images = message.images ?? [];
		return (
			<div className="flex flex-col items-end gap-1.5">
				{message.text.length > 0 && (
					// biome-ignore lint/a11y/noStaticElementInteractions: right-click copy enhancement; text selection uses the native menu.
					<div
						className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm border border-mint-900/70 bg-mint-950/50 px-3.5 py-2 text-sm text-slate-100"
						onContextMenu={(event) =>
							openContextMenuFromEvent(
								event,
								[copyItem("copy-text", "Copy text", "message", message.text)],
								{ ariaLabel: "Message actions" },
							)
						}
					>
						{message.text}
					</div>
				)}
				{images.length > 0 && <MessageImages images={images} />}
			</div>
		);
	}

	if (message.role === "meta") {
		return <div className="px-1 text-xs italic text-slate-500">{message.text}</div>;
	}

	if (message.role === "error") {
		return (
			// biome-ignore lint/a11y/noStaticElementInteractions: right-click copy enhancement; text selection uses the native menu.
			<div
				className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300"
				onContextMenu={(event) =>
					openContextMenuFromEvent(
						event,
						[copyItem("copy-error", "Copy error", "error", message.text)],
						{ ariaLabel: "Error actions" },
					)
				}
			>
				{message.text}
			</div>
		);
	}

	const hasText = message.text.length > 0;
	const toolEvents = message.toolEvents ?? [];
	const assistantItems = (): ContextMenuItem[] => {
		const items: ContextMenuItem[] = [];
		if (hasText) items.push(copyItem("copy-message", "Copy message", "message", message.text));
		if (message.reasoning !== undefined && message.reasoning.length > 0) {
			items.push(copyItem("copy-thinking", "Copy thinking", "thinking", message.reasoning));
		}
		if (onForkFromHere !== undefined) {
			items.push({
				type: "item",
				id: "fork-from-here",
				label: "Fork from here",
				onSelect: onForkFromHere,
			});
		}
		return items;
	};
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: right-click copy enhancement; text selection uses the native menu.
		<div
			className="min-w-0"
			onContextMenu={(event) =>
				openContextMenuFromEvent(event, assistantItems(), { ariaLabel: "Message actions" })
			}
		>
			{message.reasoning !== undefined && message.reasoning.length > 0 && (
				<ReasoningBlock text={message.reasoning} hasBody={hasText} />
			)}
			{toolEvents.length > 0 && (
				<div className="mb-2">
					{(() => {
						const { root, groups } = groupToolEventsByAgent(toolEvents, teamSummary);
						return (
							<>
								{root.map((tool) => (
									<ToolCallCard key={tool.toolCallId ?? tool.id} tool={tool} />
								))}
								{groups.map((group) => (
									<AgentToolGroup key={group.key} group={group} />
								))}
							</>
						);
					})()}
				</div>
			)}
			{hasText && <AssistantBody text={message.text} />}
			{showCaret && <StreamingCaret />}
		</div>
	);
}
