import { afterEach, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers.js";

let server: TestServer | undefined;

afterEach(async () => {
	await server?.close();
	server = undefined;
});

describe("GET /healthz", () => {
	it("returns health JSON without authentication", async () => {
		server = await startTestServer();
		const response = await fetch(`${server.url}/healthz`);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("application/json");
		const body = (await response.json()) as {
			ok: boolean;
			version: string;
			machinesOnline: number;
			uptimeSec: number;
		};
		expect(body.ok).toBe(true);
		expect(typeof body.version).toBe("string");
		expect(body.version.length).toBeGreaterThan(0);
		expect(body.machinesOnline).toBe(0);
		expect(body.uptimeSec).toBeGreaterThanOrEqual(0);
	});

	it("includes security headers", async () => {
		server = await startTestServer();
		const response = await fetch(`${server.url}/healthz`);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
	});
});
