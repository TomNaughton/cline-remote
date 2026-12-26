import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import {
	parseCookies,
	SESSION_COOKIE,
	type SessionPayload,
	verifySessionCookie,
} from "./session.js";

declare module "fastify" {
	interface FastifyRequest {
		/** Set by {@link requireAuth} once the request's session cookie has been verified. */
		session?: SessionPayload;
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
 * Apply to a scoped plugin to protect every route inside it.
 */
export function requireAuth(secret: string): preHandlerAsyncHookHandler {
	return async (request: FastifyRequest, reply: FastifyReply) => {
		const session = readSessionFromRequest(request, secret);
		if (!session) {
			return reply.code(401).send({ error: "unauthorized", message: "Authentication required." });
		}
		request.session = session;
	};
}
