import {
	Fragment,
	type MouseEvent as ReactMouseEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { copyWithFeedback } from "../lib/clipboard";
import {
	type ContextMenuItem,
	openContextMenuAtRect,
	openContextMenuFromEvent,
} from "../lib/context-menu";
import { useAppStore } from "../lib/store";
import { teamBannerText } from "../lib/team-subagents";
import { transcriptToMarkdown } from "../lib/transcript";
import { CheckpointDiffDialog } from "./CheckpointDiffDialog";
import { CheckpointRestoreDialog } from "./CheckpointRestoreDialog";
import { MessageItem } from "./MessageItem";
import { UsageBadge } from "./UsageBadge";

const PIN_THRESHOLD_PX = 48;

interface CheckpointTarget {
	sessionId: string;
	runCount: number;
}

function formatClockTime(ts: number): string {
	return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Subtle transcript divider marking the message a checkpoint anchors, with a Compare/Restore menu. */
function CheckpointMarker({
	runCount,
	createdAt,
	onCompare,
	onRestore,
}: {
	runCount: number;
	createdAt?: number;
	onCompare: () => void;
	onRestore: () => void;
}) {
	const items: ContextMenuItem[] = [
		{ type: "item", id: "compare-checkpoint", label: "Compare", onSelect: onCompare },
		{
			type: "item",
			id: "restore-checkpoint",
			label: "Restore…",
			danger: true,
			onSelect: onRestore,
		},
	];
	const openMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
		event.preventDefault();
		openContextMenuAtRect(event.currentTarget.getBoundingClientRect(), items, {
			ariaLabel: `Checkpoint ${runCount} actions`,
		});
	};
	return (
		<div className="flex items-center gap-2 pt-1 text-[11px] text-slate-500">
			<span aria-hidden="true" className="h-px flex-1 bg-slate-800" />
			<button
				type="button"
				aria-haspopup="menu"
				title="Checkpoint actions"
				onClick={openMenu}
				onContextMenu={openMenu}
				className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900/80 px-2 py-0.5 text-[11px] font-medium text-slate-400 hover:border-slate-700 hover:text-slate-200 pointer-coarse:min-h-11 pointer-coarse:px-3"
			>
				Checkpoint #{runCount}
				{createdAt !== undefined ? ` · ${formatClockTime(createdAt)}` : ""}
			</button>
			<span aria-hidden="true" className="h-px flex-1 bg-slate-800" />
		</div>
	);
}

/** Distinct system divider marking a compaction summary in the transcript. */
function CompactionMarker({ text }: { text: string }) {
	return (
		<div className="flex items-center gap-2 pt-1 text-[11px] text-slate-500">
			<span aria-hidden="true" className="h-px flex-1 bg-slate-800" />
			<span className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900/80 px-2 py-0.5 text-[11px] font-medium text-slate-400">
				{text}
			</span>
			<span aria-hidden="true" className="h-px flex-1 bg-slate-800" />
		</div>
	);
}

/** Transcript pane: streaming markdown, tool cards, reasoning, stick-to-bottom auto-scroll. */
export function ChatView() {
	const chat = useAppStore((state) => state.chat);
	const activeSessionId = useAppStore((state) => state.activeSessionId);
	const pushToast = useAppStore((state) => state.actions.pushToast);
	const forkSession = useAppStore((state) => state.actions.forkSession);
	const activeSessionTitle = useAppStore((state) => {
		if (state.selectedMachineId === undefined || state.activeSessionId === undefined) {
			return undefined;
		}
		const session = state.sessionsByMachine[state.selectedMachineId]?.find(
			(item) => item.sessionId === state.activeSessionId,
		);
		const title = session?.title?.trim();
		return title !== undefined && title.length > 0 ? title : undefined;
	});
	const activeSessionCheckpoints = useAppStore((state) => {
		if (state.selectedMachineId === undefined || state.activeSessionId === undefined) {
			return undefined;
		}
		return state.sessionsByMachine[state.selectedMachineId]?.find(
			(item) => item.sessionId === state.activeSessionId,
		)?.checkpoints;
	});
	const scrollRef = useRef<HTMLDivElement>(null);
	const [pinned, setPinned] = useState(true);
	const [compareTarget, setCompareTarget] = useState<CheckpointTarget | undefined>(undefined);
	const [restoreTarget, setRestoreTarget] = useState<CheckpointTarget | undefined>(undefined);

	// Close any open checkpoint dialog when switching sessions.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only respond to the active session id.
	useEffect(() => {
		setCompareTarget(undefined);
		setRestoreTarget(undefined);
	}, [activeSessionId]);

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

	const handleForkFromHere = (messageId: string) => {
		if (activeSessionId === undefined) return;
		void forkSession(activeSessionId, messageId).catch((error) => {
			pushToast("error", error instanceof Error ? error.message : "Unable to fork the session.");
		});
	};

	const openTranscriptMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
		if (event.defaultPrevented) return;
		const hasMessages = chat.messages.length > 0;
		const items: ContextMenuItem[] = [
			{
				type: "item",
				id: "copy-transcript",
				label: "Copy conversation as Markdown",
				disabled: !hasMessages,
				...(hasMessages ? {} : { reason: "No messages yet" }),
				onSelect: () =>
					copyWithFeedback(
						transcriptToMarkdown(chat.messages, activeSessionTitle),
						"conversation",
						pushToast,
					),
			},
		];
		if (!pinned) {
			items.push({
				type: "item",
				id: "jump-latest",
				label: "Jump to latest",
				onSelect: () => {
					setPinned(true);
					scrollToBottom();
				},
			});
		}
		openContextMenuFromEvent(event, items, { ariaLabel: "Conversation actions" });
	};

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

	const teamBanner = teamBannerText(chat.team);

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			{teamBanner !== undefined && (
				<div
					role="status"
					aria-live="polite"
					className="shrink-0 truncate border-b border-slate-800 bg-slate-950/70 px-3 py-1 text-center text-[11px] font-medium text-mint-300 sm:px-5"
				>
					{teamBanner}
				</div>
			)}
			<section
				ref={scrollRef}
				aria-label="Conversation"
				onScroll={onScroll}
				onContextMenu={openTranscriptMenu}
				className="min-h-0 flex-1 overflow-y-auto"
			>
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4 sm:px-5">
					{chat.messages.length === 0 && !chat.streaming && (
						<p className="py-8 text-center text-sm text-slate-500">
							No messages yet. Send a prompt to get started.
						</p>
					)}
					{chat.messages.map((message, index) => {
						const runCount = message.checkpointRunCount;
						const checkpointEntry =
							runCount !== undefined && activeSessionCheckpoints !== undefined
								? activeSessionCheckpoints.history.find((entry) => entry.runCount === runCount)
								: undefined;
						const markerCreatedAt = checkpointEntry?.createdAt ?? message.createdAt;
						return (
							<Fragment key={message.id}>
								{runCount !== undefined && activeSessionCheckpoints !== undefined && (
									<CheckpointMarker
										runCount={runCount}
										createdAt={markerCreatedAt}
										onCompare={() => setCompareTarget({ sessionId: activeSessionId, runCount })}
										onRestore={() => setRestoreTarget({ sessionId: activeSessionId, runCount })}
									/>
								)}
								{message.kind === "compaction_summary" ? (
									<CompactionMarker text={message.text} />
								) : (
									<MessageItem
										message={message}
										showCaret={
											chat.streaming &&
											message.role === "assistant" &&
											index === chat.messages.length - 1
										}
										teamSummary={chat.team?.summary}
										onForkFromHere={
											message.role === "assistant" && index < chat.messages.length - 1
												? () => handleForkFromHere(message.id)
												: undefined
										}
									/>
								)}
							</Fragment>
						);
					})}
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
								className="h-3 w-3 animate-spin text-mint-400"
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
			</section>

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

			{compareTarget !== undefined && (
				<CheckpointDiffDialog
					sessionId={compareTarget.sessionId}
					runCount={compareTarget.runCount}
					onClose={() => setCompareTarget(undefined)}
				/>
			)}
			{restoreTarget !== undefined && (
				<CheckpointRestoreDialog
					sessionId={restoreTarget.sessionId}
					runCount={restoreTarget.runCount}
					onClose={() => setRestoreTarget(undefined)}
				/>
			)}
		</div>
	);
}
