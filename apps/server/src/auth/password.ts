import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

function digest(value: string): Buffer {
	return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Compares an admin password attempt against the configured password.
 * Both sides are hashed to a fixed 32-byte digest first, so the comparison is length-independent
 * (`timingSafeEqual` never throws) and the expected password length is not leaked.
 */
export function verifyAdminPassword(input: string, expected: string): boolean {
	if (typeof input !== "string" || typeof expected !== "string") return false;
	if (expected.length === 0) return false;
	return timingSafeEqual(digest(input), digest(expected));
}

/** Generates a random 16-character URL-safe password (12 random bytes, base64url). */
export function generatePassword(): string {
	return randomBytes(12).toString("base64url");
}
