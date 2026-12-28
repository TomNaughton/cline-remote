import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SCRYPT_SCHEME = "scrypt";
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function digest(value: string): Buffer {
	return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Hashes a password with scrypt (`N=16384, r=8, p=1`, 16-byte random salt, 64-byte key).
 * The returned string is self-describing: `scrypt$N$r$p$salt$key` (base64url salt/key).
 */
export function hashPassword(password: string): string {
	if (typeof password !== "string" || password.length === 0) {
		throw new Error("Password must not be empty");
	}
	const salt = randomBytes(SCRYPT_SALT_BYTES);
	const key = scryptSync(password, salt, SCRYPT_KEY_LENGTH, {
		N: SCRYPT_N,
		r: SCRYPT_R,
		p: SCRYPT_P,
		maxmem: SCRYPT_MAXMEM,
	});
	return [
		SCRYPT_SCHEME,
		SCRYPT_N,
		SCRYPT_R,
		SCRYPT_P,
		salt.toString("base64url"),
		key.toString("base64url"),
	].join("$");
}

/**
 * Verifies a password against a hash produced by {@link hashPassword}.
 * Malformed or unsupported hashes return `false` without throwing; comparison is timing-safe.
 */
export function verifyPassword(password: string, hash: string): boolean {
	if (typeof password !== "string" || typeof hash !== "string" || password.length === 0) {
		return false;
	}
	const parts = hash.split("$");
	if (parts.length !== 6) return false;
	const [scheme, nRaw, rRaw, pRaw, saltPart, keyPart] = parts;
	if (scheme !== SCRYPT_SCHEME) return false;
	const N = Number(nRaw);
	const r = Number(rRaw);
	const p = Number(pRaw);
	if (
		!Number.isInteger(N) ||
		!Number.isInteger(r) ||
		!Number.isInteger(p) ||
		N < 2 ||
		r < 1 ||
		p < 1
	) {
		return false;
	}
	if (
		saltPart === undefined ||
		keyPart === undefined ||
		!BASE64URL.test(saltPart) ||
		!BASE64URL.test(keyPart)
	) {
		return false;
	}
	const salt = Buffer.from(saltPart, "base64url");
	const expected = Buffer.from(keyPart, "base64url");
	if (salt.length === 0 || expected.length === 0) return false;
	let actual: Buffer;
	try {
		actual = scryptSync(password, salt, expected.length, {
			N,
			r,
			p,
			maxmem: SCRYPT_MAXMEM,
		});
	} catch {
		return false;
	}
	if (actual.length !== expected.length) return false;
	return timingSafeEqual(actual, expected);
}

/**
 * Compares a legacy admin password attempt against the configured password.
 * Both sides are hashed to a fixed 32-byte digest first, so the comparison is length-independent
 * (`timingSafeEqual` never throws) and the expected password length is not leaked.
 * Kept for the one-release password-only login grace period and the bootstrap migration path.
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
