import type { Role } from "@cline-remote/protocol";

/** UI actions that are gated by the signed-in user's role. */
export type AppAction =
	| "machines.manage"
	| "users.manage"
	| "audit.view"
	| "session.send"
	| "session.control"
	| "approval.respond"
	| "question.respond"
	| "settings.mutate"
	| "push.manage";

/**
 * Central role → action decision table, mirroring the server's authorization matrix:
 * - `viewer`: read-only (no sends, approvals, machine/user/settings mutations).
 * - `operator`: everything except machine management (pairing/rotate/revoke) and user management.
 * - `admin`: everything.
 */
export function can(role: Role | undefined, action: AppAction): boolean {
	if (role === undefined) return false;
	if (role === "admin") return true;
	if (role === "operator") {
		return action !== "machines.manage" && action !== "users.manage" && action !== "audit.view";
	}
	// viewer
	switch (action) {
		case "session.send":
		case "session.control":
		case "approval.respond":
		case "question.respond":
		case "settings.mutate":
		case "push.manage":
		case "machines.manage":
		case "users.manage":
		case "audit.view":
			return false;
	}
}
