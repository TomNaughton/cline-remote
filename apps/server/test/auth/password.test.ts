import { describe, expect, it } from "vitest";
import { generatePassword, verifyAdminPassword } from "../../src/auth/password.js";

describe("verifyAdminPassword", () => {
	it("accepts the exact password", () => {
		expect(verifyAdminPassword("s3cret-pass", "s3cret-pass")).toBe(true);
	});

	it("rejects a wrong password of the same length", () => {
		expect(verifyAdminPassword("s3cret-pasS", "s3cret-pass")).toBe(false);
	});

	it("rejects different-length inputs without throwing", () => {
		expect(verifyAdminPassword("", "secret")).toBe(false);
		expect(verifyAdminPassword("short", "a-much-longer-password")).toBe(false);
		expect(verifyAdminPassword("a-much-longer-password", "short")).toBe(false);
	});

	it("rejects any input when the expected password is empty", () => {
		expect(verifyAdminPassword("", "")).toBe(false);
		expect(verifyAdminPassword("anything", "")).toBe(false);
	});
});

describe("generatePassword", () => {
	it("returns 16 url-safe characters", () => {
		const password = generatePassword();
		expect(password).toHaveLength(16);
		expect(password).toMatch(/^[A-Za-z0-9_-]{16}$/);
	});

	it("produces distinct passwords", () => {
		expect(generatePassword()).not.toBe(generatePassword());
	});

	it("round-trips through verifyAdminPassword", () => {
		const password = generatePassword();
		expect(verifyAdminPassword(password, password)).toBe(true);
	});
});
