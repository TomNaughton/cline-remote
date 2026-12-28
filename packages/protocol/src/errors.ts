export const ERROR_CODES = {
	unauthorized: "unauthorized",
	protocol_mismatch: "protocol_mismatch",
	machine_offline: "machine_offline",
	machine_replaced: "machine_replaced",
	machine_unknown: "machine_unknown",
	rpc_timeout: "rpc_timeout",
	rpc_failed: "rpc_failed",
	unknown_method: "unknown_method",
	invalid_params: "invalid_params",
	invalid_frame: "invalid_frame",
	approval_not_found: "approval_not_found",
	approval_expired: "approval_expired",
	hub_unavailable: "hub_unavailable",
	not_found: "not_found",
	already_exists: "already_exists",
	not_a_git_repo: "not_a_git_repo",
	invalid_name: "invalid_name",
	git_failed: "git_failed",
	rate_limited: "rate_limited",
	forbidden: "forbidden",
	internal: "internal",
} as const;
export type ErrorCode = keyof typeof ERROR_CODES;

/**
 * Error carrying a stable machine-readable {@link ErrorCode}.
 * Thrown by parsers/validators and used by the server/agent to map failures to wire errors.
 */
export class ProtocolError extends Error {
	constructor(
		readonly code: ErrorCode,
		message: string,
	) {
		super(message);
		this.name = "ProtocolError";
	}
}

/** WebSocket close codes used by the server/agent channels. */
export const WS_CLOSE = {
	unauthorized: 4401,
	protocol_mismatch: 4400,
	replaced: 4409,
	revoked: 4403,
} as const;
export type WsCloseCode = (typeof WS_CLOSE)[keyof typeof WS_CLOSE];

/** Minimal structural view of a validation issue so this module stays zod-free. */
export interface ValidationIssueLike {
	readonly path: ReadonlyArray<PropertyKey>;
	readonly message: string;
}

/** Renders validation issues as `path: message; path: message` for error messages. */
export function formatIssues(issues: ReadonlyArray<ValidationIssueLike>): string {
	if (issues.length === 0) return "validation failed";
	return issues
		.map((issue) => {
			const path = issue.path.map(String).join(".");
			return path ? `${path}: ${issue.message}` : issue.message;
		})
		.join("; ");
}
