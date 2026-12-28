import type { Role } from "@cline-remote/protocol";
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { AuditRepo } from "../db/audit-repo.js";
import type { UsersRepo } from "../db/users-repo.js";
import {
	parseCookies,
	SESSION_COOKIE,
	type SessionPayload,
	verifySessionCookie,
} from "./session.js";

/** The signed-in principal attached to an authenticated request. */
export interface AuthenticatedUser {
	id: string;
	username: string;
	role: Role;
}

declare module "fastify" {
	interface FastifyRequest {
		/** Set by {@link requireAuth} once the request's session cookie has been verified. */
		session?: SessionPayload;
		/** Set by {@link requireAuth}: the user row loaded from the database. */
		user?: AuthenticatedUser;
	}
}

/** Reads and verifies the `cr_session` cookie from a request. */
export function readSessionFromRequest(
	request: FastifyRequest,
	secret: string,
): SessionPayload | null {
	const cookies = parseCookies(request.headers.cookie);
	return verifySessionCookie(cookies[SESSION_COOKIE], secret);
}

/**
 * preHandler hook that rejects unauthenticated requests with 401 `{error:"unauthorized"}`.
 * The user is loaded from the database on every request, so disabling or deleting an account
 * takes effect immediately (disabled users get 401) and role changes apply without re-login.
 * Apply to a scoped plugin to protect every route inside it.
 */
export function requireAuth(secret: string, users: UsersRepo): preHandlerAsyncHookHandler {
	return async (request: FastifyRequest, reply: FastifyReply) => {
		const session = readSessionFromRequest(request, secret);
		if (!session) {
			return reply.code(401).send({ error: "unauthorized", message: "Authentication required." });
		}
		const user = users.findById(session.sub);
		if (!user || user.disabled) {
			return reply.code(401).send({ error: "unauthorized", message: "Authentication required." });
		}
		request.session = session;
		request.user = { id: user.id, username: user.username, role: user.role };
	};
}

/**
 * preHandler hook that only lets requests with one of the given roles through.
 * Rejects everyone else with 403 `{error:"forbidden"}` and audits `auth.forbidden`.
 * Must run after {@link requireAuth}.
 */
export function requireRole(roles: readonly Role[], audit?: AuditRepo): preHandlerAsyncHookHandler {
	return async (request: FastifyRequest, reply: FastifyReply) => {
		const user = request.user;
		if (!user) {
			return reply.code(401).send({ error: "unauthorized", message: "Authentication required." });
		}
		if (roles.includes(user.role)) return;
		audit?.append({
			actor: user.username,
			action: "auth.forbidden",
			detail: { role: user.role, required: [...roles], method: request.method, url: request.url },
		});
		return reply.code(403).send({
			error: "forbidden",
			message: `Your role (${user.role}) is not allowed to perform this action.`,
		});
	};
}
