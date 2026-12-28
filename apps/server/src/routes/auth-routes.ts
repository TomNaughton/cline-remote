import type { FastifyPluginAsync } from "fastify";
import { LoginRateLimiter } from "../auth/login-rate-limit.js";
import { verifyAdminPassword, verifyPassword } from "../auth/password.js";
import { requireAuth } from "../auth/require-auth.js";
import { clearSessionCookie, issueSessionCookie } from "../auth/session.js";
import type { ServerConfig } from "../config.js";
import type { AuditRepo } from "../db/audit-repo.js";
import type { UserRecord, UsersRepo } from "../db/users-repo.js";
import type { Logger } from "../log.js";

export interface AuthRoutesDeps {
	config: ServerConfig;
	audit: AuditRepo;
	users: UsersRepo;
	logger?: Logger;
	/** Injectable limiter (tests / shared instance); defaults to a fresh 10-per-5-min limiter. */
	limiter?: LoginRateLimiter;
}

const BOOTSTRAP_USERNAME = "admin";

function publicUser(user: UserRecord): { id: string; username: string; role: UserRecord["role"] } {
	return { id: user.id, username: user.username, role: user.role };
}

/**
 * `/api/auth/login` (public), `GET /api/auth/mode` (public), and `/api/auth/logout` +
 * `/api/auth/me` (session cookie required).
 *
 * Login accepts `{ username, password }`. The legacy password-only body is accepted for one
 * release when it matches the configured `CLINE_REMOTE_ADMIN_PASSWORD` (bootstrap `admin`
 * account), with a deprecation warning in the log.
 */
export function createAuthRoutes(deps: AuthRoutesDeps): FastifyPluginAsync {
	const { config, audit, users } = deps;
	const limiter = deps.limiter ?? new LoginRateLimiter();

	return async (app) => {
		// Lets the login screen prefill `admin` on single-user bootstrap installs.
		app.get("/api/auth/mode", async () => {
			const admin = users.findByUsername(BOOTSTRAP_USERNAME);
			return { bootstrap: users.count() === 1 && admin !== undefined && !admin.disabled };
		});

		app.post("/api/auth/login", async (request, reply) => {
			const body = request.body as { username?: unknown; password?: unknown } | null | undefined;
			const rawUsername = typeof body?.username === "string" ? body.username.trim() : "";
			const password = typeof body?.password === "string" ? body.password : "";
			const legacy = rawUsername.length === 0;
			const username = legacy ? BOOTSTRAP_USERNAME : rawUsername;
			const limitKey = `${request.ip}\u0000${username.toLowerCase()}`;

			const gate = limiter.check(limitKey);
			if (!gate.allowed) {
				const retryAfterSec = gate.retryAfterSec ?? 1;
				reply.header("retry-after", String(retryAfterSec));
				return reply.code(429).send({
					error: "rate_limited",
					message: `Too many failed login attempts. Try again in ${retryAfterSec} seconds.`,
				});
			}

			let user: UserRecord | undefined;
			let authenticated = false;
			if (legacy) {
				if (verifyAdminPassword(password, config.adminPassword)) {
					user = users.findByUsername(BOOTSTRAP_USERNAME);
					authenticated = user !== undefined && !user.disabled;
					deps.logger?.warn(
						{ ip: request.ip },
						"password-only login body is deprecated; send { username, password }",
					);
				}
			} else {
				user = users.findByUsername(username);
				if (user && !user.disabled && verifyPassword(password, user.passwordHash)) {
					authenticated = true;
				}
			}

			if (!authenticated || user === undefined) {
				limiter.recordFailure(limitKey);
				audit.append({
					actor: "anonymous",
					action: "auth.login_failed",
					detail: { ip: request.ip, username },
				});
				return reply
					.code(401)
					.send({ error: "unauthorized", message: "Invalid username or password." });
			}

			limiter.recordSuccess(limitKey);
			const view = publicUser(user);
			audit.append({
				actor: user.username,
				action: "auth.login",
				detail: { ip: request.ip, ...(legacy ? { legacy: true } : {}) },
			});
			reply.header(
				"set-cookie",
				issueSessionCookie(view, config.sessionSecret, { secure: config.cookieSecure }),
			);
			return reply.code(200).send({ user: view });
		});

		await app.register(async (scope) => {
			scope.addHook("preHandler", requireAuth(config.sessionSecret, users));

			scope.post("/api/auth/logout", async (request, reply) => {
				audit.append({ actor: request.user?.username ?? "anonymous", action: "auth.logout" });
				reply.header("set-cookie", clearSessionCookie({ secure: config.cookieSecure }));
				return reply.code(200).send({ ok: true });
			});

			scope.get("/api/auth/me", async (request) => ({
				user: request.user ?? { id: "", username: "", role: "viewer" },
			}));
		});
	};
}
