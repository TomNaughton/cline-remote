import {
	createCipheriv,
	createHmac,
	createPrivateKey,
	createPublicKey,
	sign as cryptoSign,
	diffieHellman,
	generateKeyPairSync,
	type JsonWebKey,
	randomBytes,
} from "node:crypto";
import type { Database } from "../db/database.js";

export const VAPID_PUBLIC_KEY_META = "vapid_public_key";
export const VAPID_PRIVATE_KEY_META = "vapid_private_key";

/** VAPID JWTs are valid for 12 hours (RFC 8292 allows up to 24 h). */
const VAPID_JWT_TTL_SEC = 12 * 60 * 60;

/** RFC 8188 aes128gcm record size used for a single-record push message. */
const RECORD_SIZE = 4096;
/** Cap plaintext size so an encrypted single record stays comfortably below the 4 KB body cap. */
export const MAX_PUSH_PAYLOAD_BYTES = 3072;

/** VAPID keypair: browser-facing uncompressed public key + persisted private JWK. */
export interface VapidKeys {
	/** Base64url-encoded uncompressed P-256 point (65 bytes) for `applicationServerKey`. */
	publicKey: string;
	/** Private EC P-256 JWK stored in the `meta` table. */
	privateKey: JsonWebKey;
}

/** A Web Push subscription as returned by `PushSubscription.toJSON()`. */
export interface WebPushSubscription {
	endpoint: string;
	keys: { p256dh: string; auth: string };
}

/** Extracts the uncompressed (65-byte, `0x04 || x || y`) public point from a P-256 JWK. */
function rawPublicKeyFromJwk(jwk: JsonWebKey): Buffer {
	if (typeof jwk.x !== "string" || typeof jwk.y !== "string") {
		throw new Error("Invalid P-256 JWK: missing x/y coordinates");
	}
	const x = Buffer.from(jwk.x, "base64url");
	const y = Buffer.from(jwk.y, "base64url");
	if (x.length !== 32 || y.length !== 32) {
		throw new Error("Invalid P-256 JWK: coordinates must be 32 bytes");
	}
	return Buffer.concat([Buffer.from([0x04]), x, y]);
}

/** Generates a fresh P-256 VAPID keypair. */
export function generateVapidKeys(): VapidKeys {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const publicJwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
	const privateJwk = privateKey.export({ format: "jwk" }) as JsonWebKey;
	return {
		publicKey: rawPublicKeyFromJwk(publicJwk).toString("base64url"),
		privateKey: privateJwk,
	};
}

/**
 * Loads the VAPID keypair from the `meta` table, generating and persisting one on first boot.
 * Corrupted stored keys are replaced (subscriptions made with the old key become stale).
 */
export function ensureVapidKeys(db: Database): VapidKeys {
	const storedPrivate = db.getMeta(VAPID_PRIVATE_KEY_META);
	if (storedPrivate !== undefined && storedPrivate.length > 0) {
		try {
			const privateKey = JSON.parse(storedPrivate) as JsonWebKey;
			if (typeof privateKey.d !== "string") throw new Error("missing private scalar");
			const publicKey = rawPublicKeyFromJwk(privateKey).toString("base64url");
			if (db.getMeta(VAPID_PUBLIC_KEY_META) !== publicKey) {
				db.setMeta(VAPID_PUBLIC_KEY_META, publicKey);
			}
			return { publicKey, privateKey };
		} catch {
			// Corrupted key material: regenerate below.
		}
	}
	const keys = generateVapidKeys();
	db.setMeta(VAPID_PUBLIC_KEY_META, keys.publicKey);
	db.setMeta(VAPID_PRIVATE_KEY_META, JSON.stringify(keys.privateKey));
	return keys;
}

/** Signs an ES256 (P-256 / SHA-256, IEEE P1363 R||S) JWT for VAPID (RFC 8292). */
export function signVapidJwt(
	audience: string,
	subject: string,
	keys: VapidKeys,
	nowMs: number = Date.now(),
): string {
	const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" }), "utf8").toString(
		"base64url",
	);
	const exp = Math.floor(nowMs / 1000) + VAPID_JWT_TTL_SEC;
	const claims = Buffer.from(JSON.stringify({ aud: audience, exp, sub: subject }), "utf8").toString(
		"base64url",
	);
	const signingInput = `${header}.${claims}`;
	const key = createPrivateKey({ key: keys.privateKey, format: "jwk" });
	const signature = cryptoSign("sha256", Buffer.from(signingInput, "utf8"), {
		key,
		dsaEncoding: "ieee-p1363",
	});
	return `${signingInput}.${signature.toString("base64url")}`;
}

function hkdfExtract(salt: Buffer, ikm: Buffer): Buffer {
	return createHmac("sha256", salt).update(ikm).digest();
}

function hkdfExpand(prk: Buffer, info: Buffer, length: number): Buffer {
	let output = Buffer.alloc(0);
	let block = Buffer.alloc(0);
	let counter = 1;
	while (output.length < length) {
		block = createHmac("sha256", prk)
			.update(Buffer.concat([block, info, Buffer.from([counter])]))
			.digest();
		output = Buffer.concat([output, block]);
		counter += 1;
	}
	return output.subarray(0, length);
}

/** Builds a KeyObject for an uncompressed P-256 point. */
export function publicKeyFromRawPoint(raw: Buffer): ReturnType<typeof createPublicKey> {
	if (raw.length !== 65 || raw[0] !== 0x04) {
		throw new Error("Expected an uncompressed 65-byte P-256 public key");
	}
	const x = raw.subarray(1, 33).toString("base64url");
	const y = raw.subarray(33, 65).toString("base64url");
	return createPublicKey({ key: { kty: "EC", crv: "P-256", x, y }, format: "jwk" });
}

/**
 * Encrypts a payload for one subscription using RFC 8291 (`aes128gcm`, RFC 8188).
 * Returns the full request body: 16-byte salt, 4-byte record size, 1-byte key id length,
 * 65-byte ephemeral public key, then the AES-128-GCM ciphertext with its auth tag.
 */
export function encryptPayload(
	subscription: Pick<WebPushSubscription, "keys">,
	payload: string | Uint8Array,
): Buffer {
	const plaintext =
		typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
	if (plaintext.length > MAX_PUSH_PAYLOAD_BYTES) {
		throw new Error(
			`Push payload is ${plaintext.length} bytes (limit ${MAX_PUSH_PAYLOAD_BYTES} bytes)`,
		);
	}

	const userAgentPublicRaw = Buffer.from(subscription.keys.p256dh, "base64url");
	if (userAgentPublicRaw.length !== 65 || userAgentPublicRaw[0] !== 0x04) {
		throw new Error("Invalid subscription p256dh key");
	}
	const authSecret = Buffer.from(subscription.keys.auth, "base64url");
	if (authSecret.length !== 16) throw new Error("Invalid subscription auth secret");

	const ephemeral = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const asPublic = rawPublicKeyFromJwk(ephemeral.publicKey.export({ format: "jwk" }) as JsonWebKey);
	const sharedSecret = diffieHellman({
		privateKey: ephemeral.privateKey,
		publicKey: publicKeyFromRawPoint(userAgentPublicRaw),
	});

	// RFC 8291 key derivation: IKM binds the shared secret to both public keys via the auth secret.
	const ikm = hkdfExpand(
		hkdfExtract(authSecret, sharedSecret),
		Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), userAgentPublicRaw, asPublic]),
		32,
	);
	const salt = randomBytes(16);
	const prk = hkdfExtract(salt, ikm);
	const contentEncryptionKey = hkdfExpand(
		prk,
		Buffer.from("Content-Encoding: aes128gcm\0", "utf8"),
		16,
	);
	const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);

	// The 0x02 padding delimiter marks the last (and here only) record.
	const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
	const cipher = createCipheriv("aes-128-gcm", contentEncryptionKey, nonce);
	const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

	const header = Buffer.alloc(16 + 4 + 1 + 65);
	salt.copy(header, 0);
	header.writeUInt32BE(RECORD_SIZE, 16);
	header.writeUInt8(65, 20);
	asPublic.copy(header, 21);
	return Buffer.concat([header, ciphertext]);
}

export interface SendPushOptions {
	keypair: VapidKeys;
	/** VAPID `sub` claim: a `mailto:` address or `https://` URL. */
	subject: string;
	/** Push service TTL in seconds (default 60). */
	ttlSec?: number;
	urgency?: "very-low" | "low" | "normal" | "high";
	fetchImpl?: typeof fetch;
	nowMs?: number;
}

export interface SendPushResult {
	ok: boolean;
	status: number;
	/** True when the push service reported the subscription as gone (404/410). */
	prune: boolean;
	error?: string;
}

/** POSTs one encrypted push message to the subscription endpoint (RFC 8030 + VAPID). */
export async function sendPush(
	subscription: WebPushSubscription,
	payload: unknown,
	options: SendPushOptions,
): Promise<SendPushResult> {
	const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
	let endpoint: URL;
	try {
		endpoint = new URL(subscription.endpoint);
	} catch {
		return { ok: false, status: 0, prune: true, error: "Invalid subscription endpoint." };
	}

	let body: Buffer;
	try {
		body = encryptPayload(subscription, serialized);
	} catch (error) {
		return {
			ok: false,
			status: 0,
			prune: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}

	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	if (typeof fetchImpl !== "function") {
		return { ok: false, status: 0, prune: false, error: "fetch is not available." };
	}

	const jwt = signVapidJwt(endpoint.origin, options.subject, options.keypair, options.nowMs);
	const headers: Record<string, string> = {
		authorization: `vapid t=${jwt}, k=${options.keypair.publicKey}`,
		"content-encoding": "aes128gcm",
		"content-type": "application/octet-stream",
		ttl: String(options.ttlSec ?? 60),
		...(options.urgency !== undefined ? { urgency: options.urgency } : {}),
	};

	try {
		const response = await fetchImpl(subscription.endpoint, {
			method: "POST",
			headers,
			body: new Uint8Array(body),
		});
		const status = response.status;
		return { ok: response.ok, status, prune: status === 404 || status === 410 };
	} catch (error) {
		return {
			ok: false,
			status: 0,
			prune: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}
