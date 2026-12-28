import { describe, expect, it } from "vitest";
import {
	generatePassword,
	hashPassword,
	verifyAdminPassword,
	verifyPassword,
} from "../../src/auth/password.js";

describe("hashPassword / verifyPassword", () => {
	it("hashes with scrypt and verifies the matching password", () => {
		const hash = hashPassword("correct-horse-battery");
		expect(hash.startsWith("scrypt$16384$8$1$")).toBe(true);
		expect(hash.split("$")).toHaveLength(6);
		expect(hash).not.toContain("correct-horse-battery");
		expect(verifyPassword("correct-horse-battery", hash)).toBe(true);
	});

	it("uses a fresh random salt per hash", () => {
		const first = hashPassword("same-password");
		const second = hashPassword("same-password");
		expect(first).not.toBe(second);
		expect(verifyPassword("same-password", first)).toBe(true);
		expect(verifyPassword("same-password", second)).toBe(true);
	});

	it("rejects a wrong password", () => {
		const hash = hashPassword("correct-horse-battery");
		expect(verifyPassword("wrong-password", hash)).toBe(false);
		expect(verifyPassword("correct-horse-batterY", hash)).toBe(false);
		expect(verifyPassword("", hash)).toBe(false);
	});

	it("rejects malformed or unsupported hashes without throwing", () => {
		const malformed = [
			"",
			"plaintext",
			"scrypt$16384$8$1",
			"scrypt$16384$8$1$salt",
			"scrypt$16384$8$1$salt$key$extra",
			"bcrypt$16384$8$1$c2FsdA$a2V5",
			"scrypt$notanumber$8$1$c2FsdA$a2V5",
			"scrypt$16384$0$1$c2FsdA$a2V5",
			"scrypt$16384$8$1$!!!$a2V5",
			"scrypt$16384$8$1$c2FsdA$!!!",
			"scrypt$16384$8$1$$",
		];
		for (const hash of malformed) {
			expect(verifyPassword("anything", hash), hash).toBe(false);
		}
	});

	it("refuses to hash an empty password", () => {
		expect(() => hashPassword("")).toThrow();
	});
});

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
