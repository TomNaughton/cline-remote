import type { AgentRpcMethod, Role } from "@cline-remote/protocol";

/**
 * RPC methods a `viewer` may invoke: reads, listings and workspace discovery only.
 * Everything else (create/send/abort/delete/settings/MCP/providers/schedules mutations,
 * checkpoint restore, follow-ups) is rejected with `forbidden`.
 */
export const VIEWER_READ_ONLY_RPC_METHODS: ReadonlySet<AgentRpcMethod> = new Set<AgentRpcMethod>([
	"hub.status",
	"sessions.list",
	"sessions.get",
	"sessions.search",
	"sessions.context",
	"sessions.messages",
	"sessions.pendingPrompts",
	"sessions.compareCheckpoint",
	"providers.catalog",
	"providers.models",
	"providers.detail",
	"providers.recommended",
	"account.current",
	"local.status",
	"local.pullProgress",
	"approvals.pending",
	"questions.pending",
	"workspace.files",
	"workspace.commands",
	"workspace.dirs",
	"settings.list",
	"plugins.list",
	"plugins.commands",
	"mcp.list",
	"connectors.channels",
	"schedules.list",
	"schedules.get",
	"schedules.executions",
	"schedules.stats",
	"schedules.upcoming",
	"schedules.active",
]);

/** Whether a role may forward an RPC `command` frame to an agent. */
export function canUseRpc(role: Role, method: AgentRpcMethod): boolean {
	if (role === "admin" || role === "operator") return true;
	return VIEWER_READ_ONLY_RPC_METHODS.has(method);
}

/** Whether a role may answer tool approvals / questions. */
export function canRespond(role: Role): boolean {
	return role === "admin" || role === "operator";
}

/** Whether a role may manage machines (pairing token, rotate, revoke). */
export function canManageMachines(role: Role): boolean {
	return role === "admin";
}

/** Whether a role may manage users and read the global audit log. */
export function canManageUsers(role: Role): boolean {
	return role === "admin";
}
