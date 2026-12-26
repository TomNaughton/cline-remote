import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../lib/store";
import { MessageItem } from "./MessageItem";
import { UsageBadge } from "./UsageBadge";

const PIN_THRESHOLD_PX = 48;

/** Transcript pane: streaming markdown, tool cards, reasoning, stick-to-bottom auto-scroll. */
export function ChatView() {
	const chat = useAppStore((state) => state.chat);
	const activeSessionId = useAppStore((state) => state.activeSessionId);
	const scrollRef = useRef<HTMLDivElement>(null);
	const [pinned, setPinned] = useState(true);

	const scrollToBottom = useCallback(() => {
		const node = scrollRef.current;
		if (node) node.scrollTop = node.scrollHeight;
	}, []);

	const onScroll = useCallback(() => {
		const node = scrollRef.current;
		if (!node) return;
		const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
		setPinned(distance <= PIN_THRESHOLD_PX);
	}, []);

	// Follow new content only while the user is pinned to the bottom.
	const lastMessage = chat.messages[chat.messages.length - 1];
	const followKey = `${chat.messages.length}:${lastMessage?.text.length ?? 0}:${lastMessage?.reasoning?.length ?? 0}:${lastMessage?.toolEvents?.length ?? 0}`;
	// A turn is running but no stream content has arrived yet (model "thinking" gap — for mirrored
	// VS Code sessions this is the whole model round-trip, since transcripts are persisted whole).
	const thinking = chat.streaming && chat.streamingContent !== true;
	// biome-ignore lint/correctness/useExhaustiveDependencies: followKey triggers the scroll as streamed content grows.
	useEffect(() => {
		if (!pinned) return;
		const node = scrollRef.current;
		if (!node) return;
		node.scrollTop = node.scrollHeight;
	}, [pinned, followKey]);

	if (activeSessionId === undefined) {
		return (
			<div className="flex flex-1 items-center justify-center p-6 text-center">
				<div>
					<p className="text-base font-medium text-slate-300">Select a session</p>
					<p className="mt-1 text-sm text-slate-500">
						Pick a session from the sidebar or type a message below to start a new one.
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4 sm:px-5">
					{chat.messages.length === 0 && !chat.streaming && (
						<p className="py-8 text-center text-sm text-slate-500">
							No messages yet. Send a prompt to get started.
						</p>
					)}
					{chat.messages.map((message, index) => (
						<MessageItem
							key={message.id}
							message={message}
							showCaret={
								chat.streaming && message.role === "assistant" && index === chat.messages.length - 1
							}
						/>
					))}
					{!chat.streaming && chat.lastUsage !== undefined && (
						<div className="pl-1">
							<UsageBadge usage={chat.lastUsage} />
						</div>
					)}
					{thinking && (
						<div className="flex items-center gap-2 pl-1 text-xs text-slate-400" aria-live="polite">
							<svg
								viewBox="0 0 24 24"
								width="12"
								height="12"
								fill="none"
								stroke="currentColor"
								strokeWidth="3"
								aria-hidden="true"
								className="h-3 w-3 animate-spin text-sky-400"
							>
								<path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round" />
							</svg>
							<span className="animate-pulse">Cline is thinking…</span>
						</div>
					)}
					{chat.statusLine !== undefined &&
						chat.statusLine.length > 0 &&
						!(thinking && chat.statusLine === "running") && (
							<p className="text-xs text-slate-500">{chat.statusLine}</p>
						)}
				</div>
			</div>

			{!pinned && (
				<button
					type="button"
					onClick={() => {
						setPinned(true);
						scrollToBottom();
					}}
					className="absolute bottom-22 left-1/2 -translate-x-1/2 rounded-full border border-slate-700 bg-slate-900/95 px-3 py-1 text-xs font-medium text-slate-200 shadow-lg hover:bg-slate-800 pointer-coarse:min-h-11"
				>
					Jump to latest
				</button>
			)}
		</div>
	);
}
