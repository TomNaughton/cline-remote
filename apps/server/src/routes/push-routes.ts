import { ProtocolError } from "@cline-remote/protocol";
import type { FastifyPluginAsync } from "fastify";
import { requireRole } from "../auth/require-auth.js";
import type { AuditRepo } from "../db/audit-repo.js";
import type { PushRepo } from "../db/push-repo.js";
import type { VapidKeys, WebPushSubscription } from "../push/vapid.js";

export interface PushRoutesDeps {
	repo: PushRepo;
	keypair: VapidKeys;
	audit?: AuditRepo;
}

const MAX_ENDPOINT_LENGTH = 2048;
const MAX_KEY_LENGTH = 512;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

function invalid(message: string): ProtocolError {
	return new ProtocolError("invalid_params", message);
}

function parseEndpoint(value: unknown): string {
	if (typeof value !== "string") throw invalid("endpoint must be a string.");
	const endpoint = value.trim();
	if (endpoint.length === 0 || endpoint.length > MAX_ENDPOINT_LENGTH) {
		throw invalid(`endpoint must be 1..${MAX_ENDPOINT_LENGTH} characters.`);
	}
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		throw invalid("endpoint must be a valid URL.");
	}
	if (url.protocol !== "https:") throw invalid("endpoint must use https.");
	return endpoint;
}

function parseKey(value: unknown, name: string, expectedBytes: number): string {
	if (typeof value !== "string" || value.length === 0 || value.length > MAX_KEY_LENGTH) {
		throw invalid(`${name} must be a base64url string.`);
	}
	if (!BASE64URL.test(value)) throw invalid(`${name} must be a base64url string.`);
	if (Buffer.from(value, "base64url").length !== expectedBytes) {
		throw invalid(`${name} must decode to ${expectedBytes} bytes.`);
	}
	return value;
}

function parseSubscription(value: unknown): WebPushSubscription {
	const record = asRecord(value);
	if (!record) throw invalid("subscription is required.");
	const endpoint = parseEndpoint(record.endpoint);
	const keys = asRecord(record.keys);
	if (!keys) throw invalid("subscription.keys is required.");
	const p256dh = parseKey(keys.p256dh, "subscription.keys.p256dh", 65);
	if (Buffer.from(p256dh, "base64url")[0] !== 0x04) {
		throw invalid("subscription.keys.p256dh must be an uncompressed P-256 point.");
	}
	const auth = parseKey(keys.auth, "subscription.keys.auth", 16);
	return { endpoint, keys: { p256dh, auth } };
}

/**
 * Web Push subscription API (registered inside the cookie-authenticated `/api/*` scope):
 * VAPID public key, subscribe/unsubscribe and this-device status.
 */
export function createPushRoutes(deps: PushRoutesDeps): FastifyPluginAsync {
	const canMutate = requireRole(["operator", "admin"], deps.audit);

	return async (app) => {
		app.get("/api/push/key", async () => ({ publicKey: deps.keypair.publicKey }));

		app.get<{ Querystring: { endpoint?: string } }>("/api/push/status", async (request) => {
			const endpoint = request.query.endpoint;
			if (typeof endpoint === "string" && endpoint.length > 0) {
				const record = deps.repo.findByEndpoint(endpoint);
				return {
					subscribed: record !== undefined,
					notifyOnDone: record?.notifyOnDone ?? false,
				};
			}
			const all = deps.repo.list();
			return {
				subscribed: all.length > 0,
				notifyOnDone: all.some((record) => record.notifyOnDone),
			};
		});

		app.post("/api/push/subscribe", { preHandler: canMutate }, async (request, reply) => {
			const body = asRecord(request.body);
			if (!body) throw invalid("Request body must be an object.");
			const subscription = parseSubscription(body.subscription);
			const notifyOnDone = body.notifyOnDone;
			if (notifyOnDone !== undefined && typeof notifyOnDone !== "boolean") {
				throw invalid("notifyOnDone must be a boolean.");
			}
			const record = deps.repo.upsert({
				endpoint: subscription.endpoint,
				p256dh: subscription.keys.p256dh,
				auth: subscription.keys.auth,
				...(notifyOnDone !== undefined ? { notifyOnDone } : {}),
			});
			return reply.code(200).send({
				ok: true,
				subscribed: true,
				notifyOnDone: record.notifyOnDone,
			});
		});

		app.post("/api/push/unsubscribe", { preHandler: canMutate }, async (request, reply) => {
			const body = asRecord(request.body);
			if (!body) throw invalid("Request body must be an object.");
			if (
				typeof body.endpoint !== "string" ||
				body.endpoint.trim().length === 0 ||
				body.endpoint.length > MAX_ENDPOINT_LENGTH
			) {
				throw invalid(`endpoint must be 1..${MAX_ENDPOINT_LENGTH} characters.`);
			}
			deps.repo.removeByEndpoint(body.endpoint.trim());
			return reply.code(200).send({ ok: true });
		});
	};
}
