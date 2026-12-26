import { createHash, randomBytes } from "node:crypto";

export const PAIRING_TOKEN_PREFIX = "crp_";

/**
 * Generates a new pairing token: `crp_` + 32 random bytes (base64url).
 * The plaintext is returned to the user once; only {@link hashToken} is persisted.
 */
export function generatePairingToken(): string {
	return `${PAIRING_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** Hashes a pairing token (SHA-256, hex). Stable and not reversible. */
export function hashToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}
