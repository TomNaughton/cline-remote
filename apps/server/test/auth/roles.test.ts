import { afterEach, describe, expect, it } from "vitest";
import { AuditRepo } from "../../src/db/audit-repo.js";
import { createUserAndLogin, login, startTestServer, type TestServer } from "../helpers.js";

let server: TestServer | undefined;

afterEach(async () => {
	await server?.close();
	server = undefined;
});

function jsonRequest(
	baseUrl: string,
	path: string,
	method: string,
	cookie?: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${baseUrl}${path}`, {
		method,
		headers: {
			...(body !== undefined ? { "content-type": "application/json" } : {}),
			...(cookie !== undefined ? { cookie } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
}

async function setupRoles(): Promise<{
	srv: TestServer;
	adminCookie: string;
	operatorCookie: string;
	viewerCookie: string;
	operatorId: string;
	viewerId: string;
}> {
	server = await startTestServer();
	const srv = server;
	const { cookie: adminCookie } = await login(srv.url);
	const operator = await createUserAndLogin(srv.url, adminCookie, {
		username: "operator1",
		password: "operator-pw",
		role: "operator",
	});
	const viewer = await createUserAndLogin(srv.url, adminCookie, {
		username: "viewer1",
		password: "viewer-pw",
		role: "viewer",
	});
	return {
		srv,
		adminCookie,
		operatorCookie: operator.cookie,
		viewerCookie: viewer.cookie,
		operatorId: operator.id,
		viewerId: viewer.id,
	};
}

describe("role matrix: REST endpoints", () => {
	it("lets every role list machines but only admins manage them", async () => {
		const { srv, adminCookie, operatorCookie, viewerCookie } = await setupRoles();

		for (const cookie of [adminCookie, operatorCookie, viewerCookie]) {
			const response = await jsonRequest(srv.url, "/api/machines", "GET", cookie);
			expect(response.status).toBe(200);
		}

		const pairingBody = { name: "box" };
		for (const cookie of [operatorCookie, viewerCookie]) {
			const response = await jsonRequest(
				srv.url,
				"/api/machines/pairing-token",
				"POST",
				cookie,
				pairingBody,
			);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ error: "forbidden" });
		}

		const allowed = await jsonRequest(
			srv.url,
			"/api/machines/pairing-token",
			"POST",
			adminCookie,
			pairingBody,
		);
		expect(allowed.status).toBe(200);
		const pairing = (await allowed.json()) as { machineId: string };

		for (const cookie of [operatorCookie, viewerCookie]) {
			const rotate = await jsonRequest(
				srv.url,
				`/api/machines/${pairing.machineId}/rotate-token`,
				"POST",
				cookie,
			);
			expect(rotate.status).toBe(403);
			const revoke = await jsonRequest(
				srv.url,
				`/api/machines/${pairing.machineId}`,
				"DELETE",
				cookie,
			);
			expect(revoke.status).toBe(403);
			const audit = await jsonRequest(
				srv.url,
				`/api/machines/${pairing.machineId}/audit`,
				"GET",
				cookie,
			);
			expect(audit.status).toBe(403);
		}

		const rotate = await jsonRequest(
			srv.url,
			`/api/machines/${pairing.machineId}/rotate-token`,
			"POST",
			adminCookie,
		);
		expect(rotate.status).toBe(200);
	});

	it("restricts user management and the global audit log to admins", async () => {
		const { srv, adminCookie, operatorCookie, viewerCookie } = await setupRoles();

		for (const cookie of [operatorCookie, viewerCookie]) {
			expect((await jsonRequest(srv.url, "/api/users", "GET", cookie)).status).toBe(403);
			expect(
				(
					await jsonRequest(srv.url, "/api/users", "POST", cookie, {
						username: "nope",
						password: "pw",
						role: "viewer",
					})
				).status,
			).toBe(403);
			expect((await jsonRequest(srv.url, "/api/audit", "GET", cookie)).status).toBe(403);
		}

		const list = await jsonRequest(srv.url, "/api/users", "GET", adminCookie);
		expect(list.status).toBe(200);
		const body = (await list.json()) as { users: Array<{ username: string; role: string }> };
		expect(body.users.map((user) => user.username)).toEqual(["admin", "operator1", "viewer1"]);
		expect(body.users.map((user) => user.role)).toEqual(["admin", "operator", "viewer"]);

		const audit = await jsonRequest(srv.url, "/api/audit", "GET", adminCookie);
		expect(audit.status).toBe(200);
		const entries = ((await audit.json()) as { entries: Array<{ action: string }> }).entries;
		expect(entries.some((entry) => entry.action === "user.created")).toBe(true);
	});

	it("rejects duplicate usernames case-insensitively", async () => {
		const { srv, adminCookie } = await setupRoles();
		const response = await jsonRequest(srv.url, "/api/users", "POST", adminCookie, {
			username: "VIEWER1",
			password: "pw",
			role: "viewer",
		});
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "conflict" });
	});

	it("rejects invalid user payloads", async () => {
		const { srv, adminCookie } = await setupRoles();
		for (const body of [
			{ username: "", password: "pw", role: "viewer" },
			{ username: "has space", password: "pw", role: "viewer" },
			{ username: "ok", password: "", role: "viewer" },
			{ username: "ok", password: "pw", role: "root" },
		]) {
			const response = await jsonRequest(srv.url, "/api/users", "POST", adminCookie, body);
			expect(response.status, JSON.stringify(body)).toBe(400);
		}
	});
});

describe("role matrix: account lifecycle", () => {
	it("protects the last active admin from demotion, disabling and deletion", async () => {
		server = await startTestServer();
		const srv = server;
		const { cookie: adminCookie, response } = await login(srv.url);
		const admin = ((await response.json()) as { user: { id: string } }).user;

		const patchRole = await jsonRequest(srv.url, `/api/users/${admin.id}`, "PATCH", adminCookie, {
			role: "operator",
		});
		expect(patchRole.status).toBe(409);
		expect(await patchRole.json()).toMatchObject({ error: "conflict" });

		const patchDisabled = await jsonRequest(
			srv.url,
			`/api/users/${admin.id}`,
			"PATCH",
			adminCookie,
			{ disabled: true },
		);
		expect(patchDisabled.status).toBe(409);

		const remove = await jsonRequest(srv.url, `/api/users/${admin.id}`, "DELETE", adminCookie);
		expect(remove.status).toBe(409);

		// The still-enabled admin account keeps working.
		expect((await jsonRequest(srv.url, "/api/users", "GET", adminCookie)).status).toBe(200);
	});

	it("allows demoting/deleting an admin when another active admin remains", async () => {
		const { srv, adminCookie } = await setupRoles();
		const second = await createUserAndLogin(srv.url, adminCookie, {
			username: "admin2",
			password: "admin2-pw",
			role: "admin",
		});

		const demote = await jsonRequest(srv.url, `/api/users/${second.id}`, "PATCH", adminCookie, {
			role: "operator",
		});
		expect(demote.status).toBe(200);
		expect(await demote.json()).toMatchObject({
			user: { id: second.id, username: "admin2", role: "operator" },
		});

		const promote = await jsonRequest(srv.url, `/api/users/${second.id}`, "PATCH", adminCookie, {
			role: "admin",
		});
		expect(promote.status).toBe(200);

		const remove = await jsonRequest(srv.url, `/api/users/${second.id}`, "DELETE", adminCookie);
		expect(remove.status).toBe(200);
		expect(await remove.json()).toEqual({ ok: true });
		const missing = await jsonRequest(srv.url, `/api/users/${second.id}`, "DELETE", adminCookie);
		expect(missing.status).toBe(404);
	});

	it("invalidates sessions of disabled users and blocks their login", async () => {
		const { srv, adminCookie, operatorId, operatorCookie } = await setupRoles();

		const disable = await jsonRequest(srv.url, `/api/users/${operatorId}`, "PATCH", adminCookie, {
			disabled: true,
		});
		expect(disable.status).toBe(200);
		expect(await disable.json()).toMatchObject({ user: { disabled: true } });

		const me = await jsonRequest(srv.url, "/api/auth/me", "GET", operatorCookie);
		expect(me.status).toBe(401);

		const relogin = await login(srv.url, "operator-pw", "operator1");
		expect(relogin.response.status).toBe(401);

		const reenable = await jsonRequest(srv.url, `/api/users/${operatorId}`, "PATCH", adminCookie, {
			disabled: false,
		});
		expect(reenable.status).toBe(200);
		const ok = await jsonRequest(srv.url, "/api/auth/me", "GET", operatorCookie);
		expect(ok.status).toBe(200);
	});

	it("applies role changes immediately without re-login", async () => {
		const { srv, adminCookie, viewerId, viewerCookie } = await setupRoles();
		const before = await jsonRequest(srv.url, "/api/users", "GET", viewerCookie);
		expect(before.status).toBe(403);

		const promote = await jsonRequest(srv.url, `/api/users/${viewerId}`, "PATCH", adminCookie, {
			role: "admin",
		});
		expect(promote.status).toBe(200);

		const after = await jsonRequest(srv.url, "/api/users", "GET", viewerCookie);
		expect(after.status).toBe(200);
	});

	it("resets a user's password and audits the actor", async () => {
		const { srv, adminCookie, operatorId } = await setupRoles();
		const reset = await jsonRequest(srv.url, `/api/users/${operatorId}`, "PATCH", adminCookie, {
			password: "brand-new-password",
		});
		expect(reset.status).toBe(200);

		expect((await login(srv.url, "operator-pw", "operator1")).response.status).toBe(401);
		expect((await login(srv.url, "brand-new-password", "operator1")).response.status).toBe(200);

		const entries = new AuditRepo(srv.db).list({ limit: 1000 });
		const updated = entries.find(
			(entry) => entry.action === "user.updated" && entry.actor === "admin",
		);
		expect(updated).toBeDefined();
		expect(updated?.detail).toContain("passwordReset");
	});

	it("audits forbidden REST attempts with the actor's username", async () => {
		const { srv, viewerCookie } = await setupRoles();
		await jsonRequest(srv.url, "/api/users", "GET", viewerCookie);
		const entries = new AuditRepo(srv.db).list({ limit: 1000 });
		const forbidden = entries.find((entry) => entry.action === "auth.forbidden");
		expect(forbidden).toMatchObject({ actor: "viewer1" });
		expect(forbidden?.detail).toContain("/api/users");
	});
});
