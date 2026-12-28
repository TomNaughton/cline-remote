import { afterEach, describe, expect, it } from "vitest";
import { AuditRepo } from "../../src/db/audit-repo.js";
import { login, startTestServer, TEST_ADMIN_PASSWORD, type TestServer } from "../helpers.js";

let server: TestServer | undefined;

afterEach(async () => {
	await server?.close();
	server = undefined;
});

describe("auth routes", () => {
	it("logs in with the admin password and sets a session cookie", async () => {
		server = await startTestServer();
		const { response, cookie } = await login(server.url);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			user: { id: expect.any(String) as unknown, username: "admin", role: "admin" },
		});
		expect(cookie.startsWith("cr_session=")).toBe(true);
		const setCookie = response.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Lax");
		expect(setCookie).toContain("Path=/");
		expect(setCookie).toContain("Max-Age=604800");
	});

	it("accepts the legacy password-only body for the bootstrap admin (deprecated grace)", async () => {
		server = await startTestServer();
		const response = await fetch(`${server.url}/api/auth/login`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			user: { id: expect.any(String) as unknown, username: "admin", role: "admin" },
		});
	});

	it("rejects a password-only body that does not match the bootstrap secret", async () => {
		server = await startTestServer();
		const response = await fetch(`${server.url}/api/auth/login`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ password: "wrong" }),
		});
		expect(response.status).toBe(401);
	});

	it("reports bootstrap mode only while the single admin account exists", async () => {
		server = await startTestServer();
		const before = await fetch(`${server.url}/api/auth/mode`);
		expect(before.status).toBe(200);
		expect(await before.json()).toEqual({ bootstrap: true });

		const { cookie } = await login(server.url);
		const created = await fetch(`${server.url}/api/users`, {
			method: "POST",
			headers: { "content-type": "application/json", cookie },
			body: JSON.stringify({ username: "viewer", password: "pw", role: "viewer" }),
		});
		expect(created.status).toBe(200);
		const after = await fetch(`${server.url}/api/auth/mode`);
		expect(await after.json()).toEqual({ bootstrap: false });
	});

	it("rejects a wrong password with 401 and audits the failure", async () => {
		server = await startTestServer();
		const { response, cookie } = await login(server.url, "wrong-password");
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: "unauthorized" });
		expect(cookie).toBe("");
		const entries = new AuditRepo(server.db).list();
		expect(entries.some((entry) => entry.action === "auth.login_failed")).toBe(true);
	});

	it("rate limits after 10 failed attempts", async () => {
		server = await startTestServer();
		for (let i = 0; i < 10; i++) {
			const { response } = await login(server.url, "wrong");
			expect(response.status).toBe(401);
		}
		const blocked = await login(server.url, TEST_ADMIN_PASSWORD);
		expect(blocked.response.status).toBe(429);
		expect(await blocked.response.json()).toMatchObject({ error: "rate_limited" });
		expect(blocked.response.headers.get("retry-after")).toBeTruthy();
	});

	it("records auth.login in the audit log", async () => {
		server = await startTestServer();
		const { response } = await login(server.url);
		expect(response.status).toBe(200);
		const entries = new AuditRepo(server.db).list();
		expect(entries.some((entry) => entry.action === "auth.login")).toBe(true);
	});

	it("returns the current user for /api/auth/me with a valid cookie", async () => {
		server = await startTestServer();
		const unauthenticated = await fetch(`${server.url}/api/auth/me`);
		expect(unauthenticated.status).toBe(401);
		expect(await unauthenticated.json()).toMatchObject({ error: "unauthorized" });

		const { cookie } = await login(server.url);
		const authenticated = await fetch(`${server.url}/api/auth/me`, { headers: { cookie } });
		expect(authenticated.status).toBe(200);
		expect(await authenticated.json()).toEqual({
			user: { id: expect.any(String) as unknown, username: "admin", role: "admin" },
		});
	});

	it("rejects a forged cookie", async () => {
		server = await startTestServer();
		const response = await fetch(`${server.url}/api/auth/me`, {
			headers: { cookie: "cr_session=forged.signature" },
		});
		expect(response.status).toBe(401);
	});

	it("clears the cookie on logout", async () => {
		server = await startTestServer();
		const { cookie } = await login(server.url);

		const withoutCookie = await fetch(`${server.url}/api/auth/logout`, { method: "POST" });
		expect(withoutCookie.status).toBe(401);

		const logout = await fetch(`${server.url}/api/auth/logout`, {
			method: "POST",
			headers: { cookie },
		});
		expect(logout.status).toBe(200);
		const setCookie = logout.headers.get("set-cookie") ?? "";
		expect(setCookie.startsWith("cr_session=;")).toBe(true);
		expect(setCookie).toContain("Max-Age=0");
	});

	it("requires a cookie for /api/machines", async () => {
		server = await startTestServer();
		const unauthenticated = await fetch(`${server.url}/api/machines`);
		expect(unauthenticated.status).toBe(401);
		expect(await unauthenticated.json()).toMatchObject({ error: "unauthorized" });

		const { cookie } = await login(server.url);
		const authenticated = await fetch(`${server.url}/api/machines`, { headers: { cookie } });
		expect(authenticated.status).toBe(200);
		expect(await authenticated.json()).toEqual({ machines: [] });
	});
});
