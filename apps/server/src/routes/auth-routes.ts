import type { FastifyPluginAsync } from "fastify";
import { LoginRateLimiter } from "../auth/login-rate-limit.js";
import { verifyAdminPassword } from "../auth/password.js";
import { requireAuth } from "../auth/require-auth.js";
import { clearSessionCookie, issueSessionCookie } from "../auth/session.js";
import type { ServerConfig } from "../config.js";
import type { AuditRepo } from "../db/audit-repo.js";

export interface AuthRoutesDeps {
	config: ServerConfig;
	audit: AuditRepo;
	/** Injectable limiter (tests / shared instance); defaults to a fresh 10-per-5-min limiter. */
	limiter?: LoginRateLimiter;
}

const ADMIN_USER = { name: "admin" } as const;

/**
 * `/api/auth/login` (public), `/api/auth/logout` and `/api/auth/me` (session cookie required).
 */
export function createAuthRoutes(deps: AuthRoutesDeps): FastifyPluginAsync {
	const { config, audit } = deps;
	const limiter = deps.limiter ?? new LoginRateLimiter();

	return async (app) => {
		app.post("/api/auth/login", async (request, reply) => {
			const ip = request.ip;
			const gate = limiter.check(ip);
			if (!gate.allowed) {
				const retryAfterSec = gate.retryAfterSec ?? 1;
				reply.header("retry-after", String(retryAfterSec));
				return reply.code(429).send({
					error: "rate_limited",
					message: `Too many failed login attempts. Try again in ${retryAfterSec} seconds.`,
				});
			}

			const body = request.body as { password?: unknown } | null | undefined;
			const password = typeof body?.password === "string" ? body.password : "";
			if (!verifyAdminPassword(password, config.adminPassword)) {
				limiter.recordFailure(ip);
				audit.append({ actor: "anonymous", action: "auth.login_failed", detail: { ip } });
				return reply.code(401).send({ error: "unauthorized", message: "Invalid password." });
			}

			limiter.recordSuccess(ip);
			audit.append({ actor: ADMIN_USER.name, action: "auth.login", detail: { ip } });
			reply.header(
				"set-cookie",
				issueSessionCookie(ADMIN_USER, config.sessionSecret, { secure: config.cookieSecure }),
			);
			return reply.code(200).send({ user: ADMIN_USER });
		});

		await app.register(async (scope) => {
			scope.addHook("preHandler", requireAuth(config.sessionSecret));

			scope.post("/api/auth/logout", async (request, reply) => {
				audit.append({ actor: request.session?.sub ?? ADMIN_USER.name, action: "auth.logout" });
				reply.header("set-cookie", clearSessionCookie({ secure: config.cookieSecure }));
				return reply.code(200).send({ ok: true });
			});

			scope.get("/api/auth/me", async (request) => ({
				user: { name: request.session?.sub ?? ADMIN_USER.name },
			}));
		});
	};
}
