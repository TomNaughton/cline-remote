import { describe, expect, it } from "vitest";
import { subscriptionToJson, urlBase64ToUint8Array } from "./push";

describe("urlBase64ToUint8Array", () => {
	it("decodes unpadded base64url into bytes", () => {
		const bytes = urlBase64ToUint8Array("AQID-_8");
		expect(Array.from(bytes)).toEqual([1, 2, 3, 251, 255]);
	});

	it("accepts standard base64 characters and padding", () => {
		const bytes = urlBase64ToUint8Array("AQIDBA==");
		expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
	});

	it("round-trips a 65-byte P-256 public key", () => {
		const raw = new Uint8Array(65);
		raw[0] = 0x04;
		for (let i = 1; i < raw.length; i += 1) raw[i] = i;
		const base64url = Buffer.from(raw).toString("base64url");
		expect(urlBase64ToUint8Array(base64url)).toEqual(raw);
	});
});

describe("subscriptionToJson", () => {
	it("serializes endpoint, expirationTime and keys from toJSON()", () => {
		const subscription = {
			endpoint: "https://push.example.com/device-1",
			expirationTime: 1_700_000_000_000,
			toJSON: () => ({
				endpoint: "https://push.example.com/device-1",
				expirationTime: 1_700_000_000_000,
				keys: { p256dh: "p256dh-key", auth: "auth-secret" },
			}),
		};
		expect(subscriptionToJson(subscription)).toEqual({
			endpoint: "https://push.example.com/device-1",
			expirationTime: 1_700_000_000_000,
			keys: { p256dh: "p256dh-key", auth: "auth-secret" },
		});
	});

	it("normalizes a missing expirationTime to null", () => {
		const subscription = {
			endpoint: "https://push.example.com/device-2",
			toJSON: () => ({
				endpoint: "https://push.example.com/device-2",
				expirationTime: null,
				keys: { p256dh: "p", auth: "a" },
			}),
		};
		expect(subscriptionToJson(subscription).expirationTime).toBeNull();
	});

	it("falls back to the subscription endpoint when toJSON() is unavailable", () => {
		const subscription = { endpoint: "https://push.example.com/device-3" };
		expect(subscriptionToJson(subscription)).toEqual({
			endpoint: "https://push.example.com/device-3",
			expirationTime: null,
			keys: { p256dh: "", auth: "" },
		});
	});
});
