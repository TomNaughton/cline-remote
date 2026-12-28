import type { SessionSummary } from "@cline-remote/protocol";
import { isUnderClineWorktrees } from "./worktree";

export interface SessionMenuContext {
	online: boolean;
	activeSessionId: string | undefined;
	streaming: boolean;
}

/** Which session context-menu actions are available for a row. */
export interface SessionMenuAvailability {
	canRename: boolean;
	/** Edit session details (title + prompt) via `sessions.update`. */
	canEdit: boolean;
	/** Fork the session via `sessions.fork` (whole transcript). */
	canFork: boolean;
	/** Export the session transcript as standalone HTML (needs `sessions.messages`). */
	canExport: boolean;
	canAbort: boolean;
	canStop: boolean;
	canTakeOver: boolean;
	canDelete: boolean;
	/** Remove the session's worktree via `workspace.removeWorktree` (non-active idle sessions). */
	canRemoveWorktree: boolean;
	/** Why the session cannot be renamed / acted on (machine offline). */
	offlineReason?: string;
	/** Why abort / stop are unavailable (no turn is running). */
	turnReason?: string;
	/** Why "Take over in Hub" is unavailable. */
	takeOverReason?: string;
	/** Why the session cannot be deleted. */
	deleteDisabledReason?: string;
	/** Why "Remove worktree" is unavailable. */
	removeWorktreeReason?: string;
}

/**
 * Decision table for a session row's context menu, mirroring the sidebar's existing rules:
 * offline machines offer nothing; a session that is running (`status === "running"`, or the
 * active session while a turn streams) can be aborted/stopped; sessions created by another Cline
 * client (VS Code extension, CLI) that are idle can be taken over into the hub; deleting the
 * active streaming session is blocked until the turn stops.
 */
export function sessionMenuAvailability(
	session: SessionSummary,
	context: SessionMenuContext,
): SessionMenuAvailability {
	const isActive = session.sessionId === context.activeSessionId;
	const streamingHere = isActive && context.streaming;
	const turnActive = streamingHere || session.status === "running";
	const online = context.online;
	const offlineReason = online ? undefined : "Machine is offline";
	const turnReason = offlineReason ?? (turnActive ? undefined : "No running turn");
	const nonWebSource = session.source !== undefined && session.source !== "web";
	const takeOverReason =
		offlineReason ??
		(!nonWebSource ? "Not a mirrored session" : turnActive ? "Session is busy" : undefined);
	const deleteDisabledReason =
		offlineReason ?? (streamingHere ? "Stop the running turn before deleting" : undefined);
	const hasWorktree =
		typeof session.worktreeOf === "string" &&
		session.worktreeOf.trim().length > 0 &&
		isUnderClineWorktrees(session.workspaceRoot);
	const removeWorktreeReason = offlineReason
		? offlineReason
		: !hasWorktree
			? "Not a worktree under ~/.cline/worktrees"
			: isActive
				? "Switch away from this session first"
				: turnActive
					? "Session is busy"
					: undefined;
	return {
		canRename: online,
		canEdit: online,
		canFork: online,
		canExport: online,
		canAbort: online && turnActive,
		canStop: online && turnActive,
		canTakeOver: online && nonWebSource && !turnActive,
		canDelete: deleteDisabledReason === undefined,
		canRemoveWorktree: removeWorktreeReason === undefined,
		...(offlineReason !== undefined ? { offlineReason } : {}),
		...(turnReason !== undefined ? { turnReason } : {}),
		...(takeOverReason !== undefined ? { takeOverReason } : {}),
		...(deleteDisabledReason !== undefined ? { deleteDisabledReason } : {}),
		...(removeWorktreeReason !== undefined ? { removeWorktreeReason } : {}),
	};
}
