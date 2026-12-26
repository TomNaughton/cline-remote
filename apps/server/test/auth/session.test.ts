import { describe, expect, it } from "vitest";
import {
	clearSessionCookie,
	issueSessionCookie,
	parseCookies,
	SESSION_COOKIE,
	verifySessionCookie,
} from "../../src/auth/session.js";

const SECRET = "test-secret-0123456789";

function cookieValue(setCookie: string): string {
	const first = setCookie.split(";")[0] ?? "";
	return first.slice(SESSION_COOKIE.length + 1);
}

describe("issueSessionCookie / verifySessionCookie", () => {
	it("round-trips a session payload", () => {
		const setCookie = issueSessionCookie({ name: "admin" }, SECRET);
		expect(setCookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Lax");
		expect(setCookie).toContain("Path=/");
		expect(setCookie).toContain("Max-Age=604800");
		expect(setCookie).not.toContain("Secure");

		const payload = verifySessionCookie(cookieValue(setCookie), SECRET);
		expect(payload).not.toBeNull();
		expect(payload?.sub).toBe("admin");
		expect(payload?.exp).toBeGreaterThan(payload?.iat ?? 0);
	});

	it("adds the Secure flag when configured", () => {
		const setCookie = issueSessionCookie({ name: "admin" }, SECRET, { secure: true });
		expect(setCookie).toContain("Secure");
	});

	it("rejects a tampered payload", () => {
		const value = cookieValue(issueSessionCookie({ name: "admin" }, SECRET));
		const signature = value.slice(value.indexOf(".") + 1);
		const forged = Buffer.from(
			JSON.stringify({ sub: "admin", iat: 1, exp: Date.now() + 1_000_000 }),
		).toString("base64url");
		expect(verifySessionCookie(`${forged}.${signature}`, SECRET)).toBeNull();
	});

	it("rejects a tampered signature", () => {
		const value = cookieValue(issueSessionCookie({ name: "admin" }, SECRET));
		const payload = value.slice(0, value.indexOf("."));
		expect(verifySessionCookie(`${payload}.AAAA`, SECRET)).toBeNull();
	});

	it("rejects an expired session", () => {
		const now = 1_700_000_000_000;
		const value = cookieValue(issueSessionCookie({ name: "admin" }, SECRET, { now, ttlMs: 1000 }));
		expect(verifySessionCookie(value, SECRET, now + 999)).not.toBeNull();
		expect(verifySessionCookie(value, SECRET, now + 1000)).toBeNull();
	});

	it("rejects a session signed with a different secret", () => {
		const value = cookieValue(issueSessionCookie({ name: "admin" }, SECRET));
		expect(verifySessionCookie(value, "other-secret")).toBeNull();
	});

	it("rejects malformed values", () => {
		expect(verifySessionCookie(undefined, SECRET)).toBeNull();
		expect(verifySessionCookie("", SECRET)).toBeNull();
		expect(verifySessionCookie("no-dot", SECRET)).toBeNull();
		expect(verifySessionCookie("a.b.c", SECRET)).toBeNull();
		expect(verifySessionCookie("!!!.???", SECRET)).toBeNull();
		expect(verifySessionCookie("!!!.???", SECRET, Date.now())).toBeNull();
	});
});

describe("clearSessionCookie", () => {
	it("expires the cookie immediately", () => {
		const cleared = clearSessionCookie();
		expect(cleared.startsWith(`${SESSION_COOKIE}=;`)).toBe(true);
		expect(cleared).toContain("Max-Age=0");
		expect(clearSessionCookie({ secure: true })).toContain("Secure");
	});
});

describe("parseCookies", () => {
	it("parses multiple cookies", () => {
		expect(parseCookies("a=1; cr_session=abc.def; other=x=y")).toEqual({
			a: "1",
			cr_session: "abc.def",
			other: "x=y",
		});
	});

	it("returns an empty object for missing headers", () => {
		expect(parseCookies(undefined)).toEqual({});
		expect(parseCookies("")).toEqual({});
	});

	it("ignores malformed pairs", () => {
		expect(parseCookies("; bad; =novalue; good=yes")).toEqual({ good: "yes" });
	});

	it("decodes percent-encoded values", () => {
		expect(parseCookies("name=hello%20world")).toEqual({ name: "hello world" });
	});
});
