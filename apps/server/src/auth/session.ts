import { createHmac, timingSafeEqual } from "node:crypto";
import { ROLES, type Role } from "@cline-remote/protocol";

export const SESSION_COOKIE = "cr_session";
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionUser {
	/** User id (`u_<uuid>`). */
	id: string;
	username: string;
	role: Role;
}

export interface SessionPayload {
	/** Subject — the user id. */
	sub: string;
	username: string;
	role: Role;
	/** Issued-at, epoch milliseconds. */
	iat: number;
	/** Expiry, epoch milliseconds. */
	exp: number;
}

export interface SessionCookieOptions {
	secure?: boolean;
	ttlMs?: number;
	now?: number;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function sign(secret: string, payloadPart: string): string {
	return createHmac("sha256", secret).update(payloadPart).digest("base64url");
}

/**
 * Issues a signed session cookie value: `base64url(JSON{sub,iat,exp}).base64url(HMAC-SHA256)`.
 * Returns a full `Set-Cookie` header string (`HttpOnly; SameSite=Lax; Path=/; Max-Age=…`).
 */
export function issueSessionCookie(
	user: SessionUser,
	secret: string,
	options: SessionCookieOptions = {},
): string {
	if (secret.length === 0) throw new Error("Session secret must not be empty");
	const now = options.now ?? Date.now();
	const ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS;
	const payload: SessionPayload = {
		sub: user.id,
		username: user.username,
		role: user.role,
		iat: now,
		exp: now + ttlMs,
	};
	const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const value = `${payloadPart}.${sign(secret, payloadPart)}`;
	const maxAgeSec = Math.max(0, Math.floor(ttlMs / 1000));
	const parts = [
		`${SESSION_COOKIE}=${value}`,
		"HttpOnly",
		"SameSite=Lax",
		"Path=/",
		`Max-Age=${maxAgeSec}`,
	];
	if (options.secure) parts.push("Secure");
	return parts.join("; ");
}

/** Returns a `Set-Cookie` header string that immediately expires the session cookie. */
export function clearSessionCookie(options: { secure?: boolean } = {}): string {
	const parts = [`${SESSION_COOKIE}=`, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
	if (options.secure) parts.push("Secure");
	return parts.join("; ");
}

/**
 * Verifies a session cookie value: signature (timing-safe) and expiry.
 * Returns the decoded payload, or `null` when the value is malformed, forged or expired.
 */
export function verifySessionCookie(
	value: string | undefined,
	secret: string,
	now: number = Date.now(),
): SessionPayload | null {
	if (typeof value !== "string" || value.length === 0 || secret.length === 0) return null;
	const dot = value.indexOf(".");
	if (dot <= 0 || dot !== value.lastIndexOf(".")) return null;
	const payloadPart = value.slice(0, dot);
	const signaturePart = value.slice(dot + 1);
	if (!BASE64URL.test(payloadPart) || !BASE64URL.test(signaturePart)) return null;

	const expected = Buffer.from(sign(secret, payloadPart), "utf8");
	const actual = Buffer.from(signaturePart, "utf8");
	if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

	let decoded: unknown;
	try {
		decoded = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
	} catch {
		return null;
	}
	if (typeof decoded !== "object" || decoded === null) return null;
	const { sub, username, role, iat, exp } = decoded as Partial<SessionPayload>;
	if (
		typeof sub !== "string" ||
		typeof username !== "string" ||
		typeof iat !== "number" ||
		typeof exp !== "number"
	) {
		return null;
	}
	if (typeof role !== "string" || !(ROLES as readonly string[]).includes(role)) return null;
	if (!Number.isFinite(exp) || exp <= now) return null;
	return { sub, username, role, iat, exp };
}

/** Parses a `Cookie` request header into a name→value map (first occurrence wins). */
export function parseCookies(header: string | undefined): Record<string, string> {
	const cookies: Record<string, string> = {};
	if (typeof header !== "string" || header.length === 0) return cookies;
	for (const part of header.split(";")) {
		const trimmed = part.trim();
		if (trimmed.length === 0) continue;
		const eq = trimmed.indexOf("=");
		if (eq <= 0) continue;
		const name = trimmed.slice(0, eq).trim();
		if (name.length === 0 || name in cookies) continue;
		const rawValue = trimmed.slice(eq + 1).trim();
		let value = rawValue;
		try {
			value = decodeURIComponent(rawValue);
		} catch {
			value = rawValue;
		}
		cookies[name] = value;
	}
	return cookies;
}
