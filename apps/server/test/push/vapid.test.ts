import {
	createDecipheriv,
	createHmac,
	createPublicKey,
	verify as cryptoVerify,
	diffieHellman,
	generateKeyPairSync,
	type JsonWebKey,
	type KeyObject,
	randomBytes,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../../src/db/database.js";
import { PushRepo } from "../../src/db/push-repo.js";
import { createLogger } from "../../src/log.js";
import { PushService } from "../../src/push/push-service.js";
import {
	encryptPayload,
	ensureVapidKeys,
	generateVapidKeys,
	MAX_PUSH_PAYLOAD_BYTES,
	publicKeyFromRawPoint,
	sendPush,
	signVapidJwt,
	VAPID_PRIVATE_KEY_META,
	VAPID_PUBLIC_KEY_META,
	type WebPushSubscription,
} from "../../src/push/vapid.js";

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

interface TestSubscription {
	subscription: WebPushSubscription;
	privateKey: KeyObject;
	userAgentPublicRaw: Buffer;
	authSecret: Buffer;
}

function createSubscription(endpoint = "https://push.example.com/send/abc"): TestSubscription {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
	const x = Buffer.from(jwk.x ?? "", "base64url");
	const y = Buffer.from(jwk.y ?? "", "base64url");
	const userAgentPublicRaw = Buffer.concat([Buffer.from([0x04]), x, y]);
	const authSecret = randomBytes(16);
	return {
		subscription: {
			endpoint,
			keys: {
				p256dh: userAgentPublicRaw.toString("base64url"),
				auth: authSecret.toString("base64url"),
			},
		},
		privateKey,
		userAgentPublicRaw,
		authSecret,
	};
}

/** Local RFC 8291/8188 decryptor used to verify `encryptPayload` round-trips. */
function decryptPayload(
	body: Buffer,
	uaPrivateKey: KeyObject,
	uaPublicRaw: Buffer,
	authSecret: Buffer,
): string {
	const salt = body.subarray(0, 16);
	expect(body.readUInt32BE(16)).toBe(4096);
	expect(body.readUInt8(20)).toBe(65);
	const asPublic = body.subarray(21, 86);
	const ciphertext = body.subarray(86);

	const shared = diffieHellman({
		privateKey: uaPrivateKey,
		publicKey: publicKeyFromRawPoint(asPublic),
	});
	const ikm = hkdfExpand(
		hkdfExtract(authSecret, shared),
		Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPublicRaw, asPublic]),
		32,
	);
	const prk = hkdfExtract(salt, ikm);
	const cek = hkdfExpand(prk, Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), 16);
	const nonce = hkdfExpand(prk, Buffer.from("Content-Encoding: nonce\0", "utf8"), 12);

	const tag = ciphertext.subarray(ciphertext.length - 16);
	const data = ciphertext.subarray(0, ciphertext.length - 16);
	const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
	decipher.setAuthTag(tag);
	const padded = Buffer.concat([decipher.update(data), decipher.final()]);
	expect(padded[padded.length - 1]).toBe(0x02);
	return padded.subarray(0, padded.length - 1).toString("utf8");
}

describe("VAPID keys", () => {
	it("generates a P-256 keypair and persists it in the meta table", () => {
		const db = openDatabase(":memory:");
		const first = ensureVapidKeys(db);
		expect(Buffer.from(first.publicKey, "base64url")).toHaveLength(65);
		expect(Buffer.from(first.publicKey, "base64url")[0]).toBe(0x04);
		expect(db.getMeta(VAPID_PUBLIC_KEY_META)).toBe(first.publicKey);
		expect(db.getMeta(VAPID_PRIVATE_KEY_META)).toBeDefined();

		const second = ensureVapidKeys(db);
		expect(second.publicKey).toBe(first.publicKey);
		expect(second.privateKey.d).toBe(first.privateKey.d);
		db.close();
	});

	it("regenerates corrupted stored keys", () => {
		const db = openDatabase(":memory:");
		db.setMeta(VAPID_PRIVATE_KEY_META, "not json");
		const keys = ensureVapidKeys(db);
		expect(Buffer.from(keys.publicKey, "base64url")).toHaveLength(65);
		expect(db.getMeta(VAPID_PUBLIC_KEY_META)).toBe(keys.publicKey);
		db.close();
	});

	it("signs an ES256 VAPID JWT with the expected claims and a verifiable signature", () => {
		const keys = generateVapidKeys();
		const nowMs = 1_700_000_000_000;
		const jwt = signVapidJwt("https://push.example.com", "mailto:admin@example.com", keys, nowMs);
		const parts = jwt.split(".");
		expect(parts).toHaveLength(3);
		const [headerPart, claimsPart, signaturePart] = parts as [string, string, string];

		const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
		expect(header).toEqual({ typ: "JWT", alg: "ES256" });
		const claims = JSON.parse(Buffer.from(claimsPart, "base64url").toString("utf8"));
		expect(claims).toEqual({
			aud: "https://push.example.com",
			exp: Math.floor(nowMs / 1000) + 12 * 60 * 60,
			sub: "mailto:admin@example.com",
		});

		const publicKey = createPublicKey({
			key: {
				kty: "EC",
				crv: "P-256",
				x: keys.privateKey.x,
				y: keys.privateKey.y,
			},
			format: "jwk",
		});
		const verified = cryptoVerify(
			"sha256",
			Buffer.from(`${headerPart}.${claimsPart}`, "utf8"),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			Buffer.from(signaturePart, "base64url"),
		);
		expect(verified).toBe(true);
	});

	it("rejects tampered JWT claims", () => {
		const keys = generateVapidKeys();
		const jwt = signVapidJwt("https://push.example.com", "mailto:admin@example.com", keys);
		const [headerPart, , signaturePart] = jwt.split(".") as [string, string, string];
		const forgedClaims = Buffer.from(
			JSON.stringify({ aud: "https://push.example.com", exp: 9_999_999_999, sub: "x" }),
			"utf8",
		).toString("base64url");
		const publicKey = createPublicKey({
			key: { kty: "EC", crv: "P-256", x: keys.privateKey.x, y: keys.privateKey.y },
			format: "jwk",
		});
		const verified = cryptoVerify(
			"sha256",
			Buffer.from(`${headerPart}.${forgedClaims}`, "utf8"),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			Buffer.from(signaturePart, "base64url"),
		);
		expect(verified).toBe(false);
	});
});

describe("encryptPayload", () => {
	it("round-trips a JSON payload through RFC 8291 aes128gcm encryption", () => {
		const { subscription, privateKey, userAgentPublicRaw, authSecret } = createSubscription();
		const payload = JSON.stringify({ kind: "approval", approvalId: "appr_1", text: "read_file" });
		const body = encryptPayload(subscription, payload);
		expect(body.subarray(0, 16)).toHaveLength(16);
		expect(decryptPayload(body, privateKey, userAgentPublicRaw, authSecret)).toBe(payload);
	});

	it("uses a fresh salt and ephemeral key for each encryption", () => {
		const { subscription } = createSubscription();
		const first = encryptPayload(subscription, "same payload");
		const second = encryptPayload(subscription, "same payload");
		expect(first.subarray(0, 16).equals(second.subarray(0, 16))).toBe(false);
		expect(first.subarray(21, 86).equals(second.subarray(21, 86))).toBe(false);
	});

	it("rejects payloads over the body cap", () => {
		const { subscription } = createSubscription();
		expect(() => encryptPayload(subscription, "x".repeat(MAX_PUSH_PAYLOAD_BYTES + 1))).toThrow(
			/limit/,
		);
	});
});

describe("sendPush", () => {
	it("POSTs an encrypted body with VAPID authorization and TTL headers", async () => {
		const { subscription } = createSubscription();
		const keys = generateVapidKeys();
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
			calls.push({ url: String(url), init: init ?? {} });
			return new Response(null, { status: 201 });
		}) as typeof fetch;

		const nowMs = 1_700_000_000_000;
		const result = await sendPush(
			subscription,
			{ kind: "approval", approvalId: "appr_1" },
			{
				keypair: keys,
				subject: "mailto:admin@example.com",
				ttlSec: 600,
				fetchImpl: fakeFetch,
				nowMs,
			},
		);

		expect(result).toEqual({ ok: true, status: 201, prune: false });
		expect(calls).toHaveLength(1);
		const call = calls[0];
		expect(call?.url).toBe(subscription.endpoint);
		expect(call?.init.method).toBe("POST");
		const headers = call?.init.headers as Record<string, string>;
		expect(headers.authorization?.startsWith("vapid t=")).toBe(true);
		expect(headers.authorization?.endsWith(`, k=${keys.publicKey}`)).toBe(true);
		expect(headers.ttl).toBe("600");
		expect(headers["content-encoding"]).toBe("aes128gcm");
		expect(headers["content-type"]).toBe("application/octet-stream");
		const jwt = headers.authorization?.split(" ")[1]?.split(",")[0]?.slice(2) ?? "";
		const claims = JSON.parse(
			Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"),
		) as { aud: string; sub: string; exp: number };
		expect(claims.aud).toBe("https://push.example.com");
		expect(claims.sub).toBe("mailto:admin@example.com");
		expect(claims.exp).toBe(Math.floor(nowMs / 1000) + 12 * 60 * 60);
		expect(call?.init.body).toBeInstanceOf(Uint8Array);
	});

	it("flags 404/410 responses for pruning", async () => {
		const { subscription } = createSubscription();
		const keys = generateVapidKeys();
		for (const status of [404, 410]) {
			const fakeFetch = (async () => new Response(null, { status })) as typeof fetch;
			const result = await sendPush(subscription, "hello", {
				keypair: keys,
				subject: "mailto:admin@example.com",
				fetchImpl: fakeFetch,
			});
			expect(result).toEqual({ ok: false, status, prune: true });
		}
	});

	it("returns a non-pruning failure when fetch throws", async () => {
		const { subscription } = createSubscription();
		const keys = generateVapidKeys();
		const fakeFetch = (async () => {
			throw new Error("network down");
		}) as typeof fetch;
		const result = await sendPush(subscription, "hello", {
			keypair: keys,
			subject: "mailto:admin@example.com",
			fetchImpl: fakeFetch,
		});
		expect(result).toMatchObject({ ok: false, status: 0, prune: false, error: "network down" });
	});
});

describe("PushService", () => {
	function makeRepo() {
		const db = openDatabase(":memory:");
		const repo = new PushRepo(db);
		const first = createSubscription("https://push.example.com/send/a");
		const second = createSubscription("https://push.example.com/send/b");
		repo.upsert({
			endpoint: first.subscription.endpoint,
			p256dh: first.subscription.keys.p256dh,
			auth: first.subscription.keys.auth,
			notifyOnDone: true,
		});
		repo.upsert({
			endpoint: second.subscription.endpoint,
			p256dh: second.subscription.keys.p256dh,
			auth: second.subscription.keys.auth,
			notifyOnDone: false,
		});
		return { db, repo };
	}

	it("prunes subscriptions on 404/410 responses", async () => {
		const { db, repo } = makeRepo();
		const calls: string[] = [];
		const fakeFetch = (async (url: string | URL | Request) => {
			calls.push(String(url));
			return new Response(null, { status: 410 });
		}) as typeof fetch;
		const service = new PushService({
			repo,
			keypair: generateVapidKeys(),
			subject: "mailto:admin@example.com",
			logger: createLogger("silent"),
			fetchImpl: fakeFetch,
		});

		await service.sendToAll({
			kind: "approval",
			machineId: "m1",
			machineName: "box",
			sessionId: "s1",
		});

		expect(calls).toHaveLength(2);
		expect(repo.list()).toEqual([]);
		db.close();
	});

	it("only sends turn notifications to subscriptions with notifyOnDone", async () => {
		const { db, repo } = makeRepo();
		const calls: string[] = [];
		const fakeFetch = (async (url: string | URL | Request) => {
			calls.push(String(url));
			return new Response(null, { status: 201 });
		}) as typeof fetch;
		const service = new PushService({
			repo,
			keypair: generateVapidKeys(),
			subject: "mailto:admin@example.com",
			logger: createLogger("silent"),
			fetchImpl: fakeFetch,
		});

		await service.sendToAll(
			{ kind: "turn.done", machineId: "m1", machineName: "box", sessionId: "s1" },
			{ requireNotifyOnDone: true },
		);

		expect(calls).toEqual(["https://push.example.com/send/a"]);
		expect(repo.list()).toHaveLength(2);
		db.close();
	});
});
