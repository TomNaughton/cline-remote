/**
 * Wire protocol version carried by both handshakes (`hello` / `welcome`).
 * Peers with an incompatible version are rejected with `protocol_mismatch`.
 */
export const PROTOCOL_VERSION = "1" as const;
export type ProtocolVersion = typeof PROTOCOL_VERSION;

/**
 * Numeric compare like Cline's `isHubProtocolCompatible`.
 * Returns `false` for missing, empty or non-numeric input (e.g. `undefined`, `"v1"`).
 */
export function isProtocolCompatible(peer: string | undefined): boolean {
	if (peer === undefined) return false;
	const trimmed = peer.trim();
	if (trimmed === "") return false;
	const numeric = Number(trimmed);
	if (!Number.isFinite(numeric)) return false;
	return numeric === Number(PROTOCOL_VERSION);
}
