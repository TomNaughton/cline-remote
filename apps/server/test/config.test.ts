import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
	it("uses defaults and generates a password outside production", () => {
		const config = loadConfig({});
		expect(config.port).toBe(8080);
		expect(config.host).toBe("0.0.0.0");
		expect(config.dataDir).toBe("./data");
		expect(config.adminPasswordGenerated).toBe(true);
		expect(config.adminPassword).toHaveLength(16);
		expect(config.sessionSecret).toBe("");
		expect(config.publicUrl).toBeUndefined();
		expect(config.cookieSecure).toBe(false);
		expect(config.tls).toBeUndefined();
		expect(config.trustProxy).toBe(false);
		expect(config.approvalTimeoutMs).toBe(600_000);
		expect(config.logLevel).toBe("info");
		expect(config.webDistDir).toMatch(/web[\\/]dist$/);
	});

	it("requires an admin password in production", () => {
		expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/CLINE_REMOTE_ADMIN_PASSWORD/);
		expect(
			loadConfig({ NODE_ENV: "production", CLINE_REMOTE_ADMIN_PASSWORD: "pw" }).adminPassword,
		).toBe("pw");
	});

	it("reads explicit env vars", () => {
		const config = loadConfig({
			CLINE_REMOTE_ADMIN_PASSWORD: "super-secret",
			CLINE_REMOTE_SESSION_SECRET: "session-secret",
			CLINE_REMOTE_DATA_DIR: "/data",
			PORT: "9090",
			HOST: "127.0.0.1",
			CLINE_REMOTE_PUBLIC_URL: "https://cline.example.com/",
			CLINE_REMOTE_TLS_CERT: "/certs/cert.pem",
			CLINE_REMOTE_TLS_KEY: "/certs/key.pem",
			CLINE_REMOTE_TRUST_PROXY: "1",
			CLINE_REMOTE_APPROVAL_TIMEOUT_MS: "30000",
			CLINE_REMOTE_LOG_LEVEL: "debug",
			CLINE_REMOTE_WEB_DIST: "/srv/web",
		});
		expect(config.adminPassword).toBe("super-secret");
		expect(config.adminPasswordGenerated).toBe(false);
		expect(config.sessionSecret).toBe("session-secret");
		expect(config.dataDir).toBe("/data");
		expect(config.port).toBe(9090);
		expect(config.host).toBe("127.0.0.1");
		expect(config.publicUrl).toBe("https://cline.example.com");
		expect(config.cookieSecure).toBe(true);
		expect(config.tls).toEqual({ certFile: "/certs/cert.pem", keyFile: "/certs/key.pem" });
		expect(config.trustProxy).toBe(true);
		expect(config.approvalTimeoutMs).toBe(30_000);
		expect(config.logLevel).toBe("debug");
		expect(config.webDistDir).toBe("/srv/web");
	});

	it("forces secure cookies with CLINE_REMOTE_COOKIE_SECURE=1", () => {
		expect(loadConfig({ CLINE_REMOTE_COOKIE_SECURE: "1" }).cookieSecure).toBe(true);
		expect(loadConfig({ CLINE_REMOTE_COOKIE_SECURE: "true" }).cookieSecure).toBe(true);
		expect(loadConfig({ CLINE_REMOTE_PUBLIC_URL: "http://localhost:8080" }).cookieSecure).toBe(
			false,
		);
	});

	it("rejects invalid numeric env vars naming the offending variable", () => {
		expect(() => loadConfig({ PORT: "abc" })).toThrow(/PORT/);
		expect(() => loadConfig({ PORT: "0" })).toThrow(/PORT/);
		expect(() => loadConfig({ PORT: "70000" })).toThrow(/PORT/);
		expect(() => loadConfig({ CLINE_REMOTE_APPROVAL_TIMEOUT_MS: "-5" })).toThrow(
			/CLINE_REMOTE_APPROVAL_TIMEOUT_MS/,
		);
	});

	it("requires both TLS files", () => {
		expect(() => loadConfig({ CLINE_REMOTE_TLS_CERT: "/cert.pem" })).toThrow(
			/CLINE_REMOTE_TLS_KEY/,
		);
		expect(() => loadConfig({ CLINE_REMOTE_TLS_KEY: "/key.pem" })).toThrow(/CLINE_REMOTE_TLS_CERT/);
	});
});
