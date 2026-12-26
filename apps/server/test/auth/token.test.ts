import { describe, expect, it } from "vitest";
import { generatePairingToken, hashToken } from "../../src/auth/token.js";

describe("generatePairingToken", () => {
	it("returns a crp_ prefixed token with 32 random bytes", () => {
		const token = generatePairingToken();
		expect(token).toMatch(/^crp_[A-Za-z0-9_-]{43}$/);
	});

	it("produces distinct tokens", () => {
		expect(generatePairingToken()).not.toBe(generatePairingToken());
	});
});

describe("hashToken", () => {
	it("is stable and hex-encoded sha256", () => {
		const token = generatePairingToken();
		const hash = hashToken(token);
		expect(hash).toMatch(/^[0-9a-f]{64}$/);
		expect(hashToken(token)).toBe(hash);
	});

	it("does not contain the raw token", () => {
		const token = generatePairingToken();
		expect(hashToken(token)).not.toContain(token);
		expect(hashToken(token)).not.toContain(token.slice(4));
	});

	it("differs for different tokens", () => {
		expect(hashToken(generatePairingToken())).not.toBe(hashToken(generatePairingToken()));
	});
});
