import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./helpers.js";

const tempDirs: string[] = [];
let server: TestServer | undefined;

afterEach(async () => {
	await server?.close();
	server = undefined;
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createWebDist(): string {
	const dir = mkdtempSync(join(tmpdir(), "cline-remote-webdist-"));
	tempDirs.push(dir);
	mkdirSync(join(dir, "assets"), { recursive: true });
	writeFileSync(
		join(dir, "index.html"),
		'<!doctype html><html><body><div id="root">spa-index</div></body></html>',
		"utf8",
	);
	writeFileSync(join(dir, "assets", "app-abc123.js"), "console.log('asset');", "utf8");
	return dir;
}

describe("static SPA hosting", () => {
	it("serves the placeholder page when the web dist is missing", async () => {
		server = await startTestServer({
			config: { webDistDir: join(tmpdir(), "cline-remote-webdist-missing-xyz") },
		});
		const root = await fetch(`${server.url}/`);
		expect(root.status).toBe(200);
		expect(root.headers.get("content-type")).toContain("text/html");
		expect(await root.text()).toContain("web UI has not been built yet");

		const deepLink = await fetch(`${server.url}/sessions/abc`);
		expect(deepLink.status).toBe(200);
		expect(await deepLink.text()).toContain("web UI has not been built yet");
	});

	it("serves the built SPA with cache headers and an SPA fallback", async () => {
		server = await startTestServer({ config: { webDistDir: createWebDist() } });

		const index = await fetch(`${server.url}/`);
		expect(index.status).toBe(200);
		expect(index.headers.get("content-type")).toContain("text/html");
		expect(index.headers.get("cache-control")).toBe("no-cache");
		expect(await index.text()).toContain("spa-index");

		const asset = await fetch(`${server.url}/assets/app-abc123.js`);
		expect(asset.status).toBe(200);
		expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
		expect(await asset.text()).toContain("console.log");

		const deepLink = await fetch(`${server.url}/machines/m_1/sessions/s_1`);
		expect(deepLink.status).toBe(200);
		expect(deepLink.headers.get("cache-control")).toBe("no-cache");
		expect(await deepLink.text()).toContain("spa-index");

		const missingAsset = await fetch(`${server.url}/assets/missing.js`);
		expect(missingAsset.status).toBe(404);
		expect(missingAsset.headers.get("content-type")).toContain("application/json");
	});

	it("returns JSON 404 for unknown API routes", async () => {
		server = await startTestServer({ config: { webDistDir: createWebDist() } });
		const response = await fetch(`${server.url}/api/unknown`);
		expect(response.status).toBe(404);
		expect(response.headers.get("content-type")).toContain("application/json");
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("not_found");
	});

	it("sets security headers on HTML responses", async () => {
		server = await startTestServer({ config: { webDistDir: createWebDist() } });
		const response = await fetch(`${server.url}/`);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		const csp = response.headers.get("content-security-policy") ?? "";
		expect(csp).toContain("default-src 'self'");
		expect(csp).toContain("connect-src 'self' ws: wss:");
	});
});
