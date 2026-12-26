import type { ChatMessage } from "@cline-remote/protocol";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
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

export interface MessageItemProps {
	message: ChatMessage;
	/** True for the trailing assistant message while a turn is streaming. */
	showCaret: boolean;
}

/** One transcript entry: user bubble, assistant block (reasoning + tools + markdown), or meta line. */
export function MessageItem({ message, showCaret }: MessageItemProps) {
	if (message.role === "user") {
		return (
			<div className="flex justify-end">
				<div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm border border-sky-900/70 bg-sky-950/50 px-3.5 py-2 text-sm text-slate-100">
					{message.text}
				</div>
			</div>
		);
	}

	if (message.role === "meta") {
		return <div className="px-1 text-xs italic text-slate-500">{message.text}</div>;
	}

	if (message.role === "error") {
		return (
			<div className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">
				{message.text}
			</div>
		);
	}

	const hasText = message.text.length > 0;
	const toolEvents = message.toolEvents ?? [];
	return (
		<div className="min-w-0">
			{message.reasoning !== undefined && message.reasoning.length > 0 && (
				<ReasoningBlock text={message.reasoning} hasBody={hasText} />
			)}
			{toolEvents.length > 0 && (
				<div className="mb-2">
					{toolEvents.map((tool) => (
						<ToolCallCard key={tool.toolCallId ?? tool.id} tool={tool} />
					))}
				</div>
			)}
			{hasText && <AssistantBody text={message.text} />}
			{showCaret && <StreamingCaret />}
		</div>
	);
}
