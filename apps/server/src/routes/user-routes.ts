import { ProtocolError, ROLES, type Role } from "@cline-remote/protocol";
import type { FastifyPluginAsync } from "fastify";
import { hashPassword } from "../auth/password.js";
import { requireRole } from "../auth/require-auth.js";
import type { AuditRepo } from "../db/audit-repo.js";
import { toUserView, type UserRecord, type UsersRepo } from "../db/users-repo.js";

export interface UserRoutesDeps {
	users: UsersRepo;
	audit: AuditRepo;
}

const MAX_USERNAME_LENGTH = 64;
const MAX_PASSWORD_LENGTH = 200;
const AUDIT_PAGE_LIMIT = 100;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

function invalid(message: string): ProtocolError {
	return new ProtocolError("invalid_params", message);
}

function parseUsername(value: unknown): string {
	if (typeof value !== "string") {
		throw invalid(`username must be 1..${MAX_USERNAME_LENGTH} characters without whitespace.`);
	}
	const username = value.trim();
	const hasControlChar = [...username].some((char) => {
		const code = char.codePointAt(0) ?? 0;
		return code < 0x20 || code === 0x7f;
	});
	if (
		username.length === 0 ||
		username.length > MAX_USERNAME_LENGTH ||
		/\s/.test(username) ||
		hasControlChar
	) {
		throw invalid(`username must be 1..${MAX_USERNAME_LENGTH} characters without whitespace.`);
	}
	return username;
}

function parsePassword(value: unknown): string {
	if (typeof value !== "string" || value.length === 0 || value.length > MAX_PASSWORD_LENGTH) {
		throw invalid(`password must be 1..${MAX_PASSWORD_LENGTH} characters.`);
	}
	return value;
}

function parseRole(value: unknown): Role {
	if (typeof value !== "string" || !(ROLES as readonly string[]).includes(value)) {
		throw invalid(`role must be one of: ${ROLES.join(", ")}.`);
	}
	return value as Role;
}

function conflict(message: string): { status: number; body: { error: string; message: string } } {
	return { status: 409, body: { error: "conflict", message } };
}

/**
 * Admin-only account management (`/api/users`) and the global audit log (`/api/audit`).
 * Registered inside the session-authenticated `/api/*` scope.
 */
export function createUserRoutes(deps: UserRoutesDeps): FastifyPluginAsync {
	const { users, audit } = deps;
	const adminOnly = requireRole(["admin"], audit);

	return async (app) => {
		app.get("/api/users", { preHandler: adminOnly }, async () => ({
			users: users.list().map(toUserView),
		}));

		app.post("/api/users", { preHandler: adminOnly }, async (request, reply) => {
			const body = asRecord(request.body);
			if (!body) throw invalid("Request body must be an object.");
			const username = parseUsername(body.username);
			const password = parsePassword(body.password);
			const role = parseRole(body.role);
			if (users.findByUsername(username)) {
				const result = conflict(`User ${username} already exists.`);
				return reply.code(result.status).send(result.body);
			}
			let created: UserRecord;
			try {
				created = users.create({ username, passwordHash: hashPassword(password), role });
			} catch {
				const result = conflict(`User ${username} already exists.`);
				return reply.code(result.status).send(result.body);
			}
			audit.append({
				actor: request.user?.username ?? "anonymous",
				action: "user.created",
				detail: { userId: created.id, username: created.username, role: created.role },
			});
			return reply.code(200).send({ user: toUserView(created) });
		});

		app.patch<{ Params: { id: string } }>(
			"/api/users/:id",
			{ preHandler: adminOnly },
			async (request, reply) => {
				const target = users.findById(request.params.id);
				if (!target) throw new ProtocolError("not_found", `User not found: ${request.params.id}`);
				const body = asRecord(request.body);
				if (!body) throw invalid("Request body must be an object.");

				const nextRole = body.role === undefined ? target.role : parseRole(body.role);
				if (body.disabled !== undefined && typeof body.disabled !== "boolean") {
					throw invalid("disabled must be a boolean.");
				}
				const nextDisabled = body.disabled === undefined ? target.disabled : body.disabled;
				const password = body.password === undefined ? undefined : parsePassword(body.password);

				const stillActiveAdmin = target.role === "admin" && !target.disabled;
				const losesAdmin = nextRole !== "admin" || nextDisabled;
				if (stillActiveAdmin && losesAdmin && users.countActiveAdmins() <= 1) {
					const result = conflict("Cannot demote or disable the last active admin.");
					return reply.code(result.status).send(result.body);
				}

				if (body.role !== undefined) users.setRole(target.id, nextRole);
				if (body.disabled !== undefined) users.setDisabled(target.id, nextDisabled);
				if (password !== undefined) users.updatePassword(target.id, hashPassword(password));

				const updated = users.findById(target.id);
				if (!updated) throw new ProtocolError("not_found", `User not found: ${target.id}`);
				const becameDisabled = !target.disabled && updated.disabled;
				audit.append({
					actor: request.user?.username ?? "anonymous",
					action: becameDisabled ? "user.disabled" : "user.updated",
					detail: {
						userId: updated.id,
						username: updated.username,
						role: updated.role,
						disabled: updated.disabled,
						...(password !== undefined ? { passwordReset: true } : {}),
					},
				});
				return reply.code(200).send({ user: toUserView(updated) });
			},
		);

		app.delete<{ Params: { id: string } }>(
			"/api/users/:id",
			{ preHandler: adminOnly },
			async (request, reply) => {
				const target = users.findById(request.params.id);
				if (!target) throw new ProtocolError("not_found", `User not found: ${request.params.id}`);
				if (target.role === "admin" && !target.disabled && users.countActiveAdmins() <= 1) {
					const result = conflict("Cannot delete the last active admin.");
					return reply.code(result.status).send(result.body);
				}
				users.delete(target.id);
				audit.append({
					actor: request.user?.username ?? "anonymous",
					action: "user.deleted",
					detail: { userId: target.id, username: target.username, role: target.role },
				});
				return reply.code(200).send({ ok: true });
			},
		);

		app.get<{ Querystring: { limit?: string } }>(
			"/api/audit",
			{ preHandler: adminOnly },
			async (request) => {
				const rawLimit = Number(request.query.limit);
				const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : AUDIT_PAGE_LIMIT;
				return { entries: audit.list({ limit }) };
			},
		);
	};
}
