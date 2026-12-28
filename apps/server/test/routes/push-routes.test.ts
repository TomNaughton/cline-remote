import { generateKeyPairSync, type JsonWebKey, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { PushRepo } from "../../src/db/push-repo.js";
import { VAPID_PUBLIC_KEY_META } from "../../src/push/vapid.js";
import { login, startTestServer, type TestServer } from "../helpers.js";

let server: TestServer | undefined;

afterEach(async () => {
	await server?.close();
	server = undefined;
});

function makeSubscription(endpoint = "https://push.example.com/send/device-1") {
	const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
	const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
	const raw = Buffer.concat([
		Buffer.from([0x04]),
		Buffer.from(jwk.x ?? "", "base64url"),
		Buffer.from(jwk.y ?? "", "base64url"),
	]);
	return {
		endpoint,
		expirationTime: null,
		keys: {
			p256dh: raw.toString("base64url"),
			auth: randomBytes(16).toString("base64url"),
		},
	};
}

describe("push routes", () => {
	it("requires authentication for every push endpoint", async () => {
		server = await startTestServer();
		const subscription = makeSubscription();
		const requests: Array<[string, RequestInit?]> = [
			["/api/push/key"],
			["/api/push/status"],
			["/api/push/subscribe", { method: "POST", body: JSON.stringify({ subscription }) }],
			[
				"/api/push/unsubscribe",
				{ method: "POST", body: JSON.stringify({ endpoint: subscription.endpoint }) },
			],
		];
		for (const [path, init] of requests) {
			const response = await fetch(`${server.url}${path}`, {
				...init,
				headers: { "content-type": "application/json", ...init?.headers },
			});
			expect(response.status, path).toBe(401);
		}
	});

	it("serves the VAPID public key", async () => {
		server = await startTestServer();
		const { cookie } = await login(server.url);
		const response = await fetch(`${server.url}/api/push/key`, { headers: { cookie } });
		expect(response.status).toBe(200);
		const body = (await response.json()) as { publicKey: string };
		expect(Buffer.from(body.publicKey, "base64url")).toHaveLength(65);
		expect(body.publicKey).toBe(server.db.getMeta(VAPID_PUBLIC_KEY_META));
	});

	it("subscribes, reports status and unsubscribes a device", async () => {
		server = await startTestServer();
		const { cookie } = await login(server.url);
		const subscription = makeSubscription();
		const headers = { cookie, "content-type": "application/json" };

		const initialStatus = await fetch(
			`${server.url}/api/push/status?endpoint=${encodeURIComponent(subscription.endpoint)}`,
			{ headers },
		);
		expect(await initialStatus.json()).toEqual({ subscribed: false, notifyOnDone: false });

		const subscribe = await fetch(`${server.url}/api/push/subscribe`, {
			method: "POST",
			headers,
			body: JSON.stringify({ subscription, notifyOnDone: true }),
		});
		expect(subscribe.status).toBe(200);
		expect(await subscribe.json()).toEqual({ ok: true, subscribed: true, notifyOnDone: true });

		const status = await fetch(
			`${server.url}/api/push/status?endpoint=${encodeURIComponent(subscription.endpoint)}`,
			{ headers },
		);
		expect(await status.json()).toEqual({ subscribed: true, notifyOnDone: true });

		const anyStatus = await fetch(`${server.url}/api/push/status`, { headers });
		expect(await anyStatus.json()).toEqual({ subscribed: true, notifyOnDone: true });

		const repo = new PushRepo(server.db);
		expect(repo.list()).toHaveLength(1);
		expect(repo.findByEndpoint(subscription.endpoint)?.notifyOnDone).toBe(true);

		const unsubscribe = await fetch(`${server.url}/api/push/unsubscribe`, {
			method: "POST",
			headers,
			body: JSON.stringify({ endpoint: subscription.endpoint }),
		});
		expect(unsubscribe.status).toBe(200);
		expect(await unsubscribe.json()).toEqual({ ok: true });
		expect(repo.list()).toEqual([]);

		const afterStatus = await fetch(`${server.url}/api/push/status`, { headers });
		expect(await afterStatus.json()).toEqual({ subscribed: false, notifyOnDone: false });
	});

	it("updates preferences on re-subscribe without duplicating the endpoint", async () => {
		server = await startTestServer();
		const { cookie } = await login(server.url);
		const subscription = makeSubscription();
		const headers = { cookie, "content-type": "application/json" };

		await fetch(`${server.url}/api/push/subscribe`, {
			method: "POST",
			headers,
			body: JSON.stringify({ subscription, notifyOnDone: true }),
		});
		const second = await fetch(`${server.url}/api/push/subscribe`, {
			method: "POST",
			headers,
			body: JSON.stringify({ subscription, notifyOnDone: false }),
		});
		expect(await second.json()).toEqual({ ok: true, subscribed: true, notifyOnDone: false });

		const repo = new PushRepo(server.db);
		expect(repo.list()).toHaveLength(1);
		expect(repo.list()[0]?.notifyOnDone).toBe(false);

		// Omitting notifyOnDone keeps the stored preference.
		const third = await fetch(`${server.url}/api/push/subscribe`, {
			method: "POST",
			headers,
			body: JSON.stringify({ subscription }),
		});
		expect(await third.json()).toEqual({ ok: true, subscribed: true, notifyOnDone: false });
	});

	it("rejects malformed subscribe and unsubscribe bodies with 400", async () => {
		server = await startTestServer();
		const { cookie } = await login(server.url);
		const headers = { cookie, "content-type": "application/json" };

		const cases: Array<[string, unknown]> = [
			["/api/push/subscribe", {}],
			[
				"/api/push/subscribe",
				{ subscription: { endpoint: "http://push.example.com/x", keys: makeSubscription().keys } },
			],
			["/api/push/subscribe", { subscription: makeSubscription(), notifyOnDone: "yes" }],
			["/api/push/unsubscribe", {}],
			["/api/push/unsubscribe", { endpoint: "" }],
		];
		for (const [path, body] of cases) {
			const response = await fetch(`${server.url}${path}`, {
				method: "POST",
				headers,
				body: JSON.stringify(body),
			});
			expect(response.status, `${path} ${JSON.stringify(body)}`).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_params" });
		}
	});
});
