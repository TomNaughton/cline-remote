import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/database.js";
import { createLogger } from "../src/log.js";
import { buildServer } from "../src/server.js";
import { createTestConfig } from "./helpers.js";

const tempDirs: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
	for (const server of servers.splice(0)) await server.close();
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("session secret resolution", () => {
	it("generates and persists a session secret when none is configured", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cline-remote-secret-"));
		tempDirs.push(dir);
		const dbFile = join(dir, "cline-remote.db");

		const firstConfig = createTestConfig({ sessionSecret: "" });
		const firstDb = openDatabase(dbFile);
		const first = await buildServer(firstConfig, { logger: createLogger("silent"), db: firstDb });
		servers.push(first);
		expect(firstConfig.sessionSecret.length).toBeGreaterThanOrEqual(32);
		expect(firstDb.getMeta("session_secret")).toBe(firstConfig.sessionSecret);
		await first.close();

		// A restart with a fresh database handle reuses the persisted secret so cookies stay valid.
		const secondConfig = createTestConfig({ sessionSecret: "" });
		const secondDb = openDatabase(dbFile);
		const second = await buildServer(secondConfig, {
			logger: createLogger("silent"),
			db: secondDb,
		});
		servers.push(second);
		expect(secondConfig.sessionSecret).toBe(firstConfig.sessionSecret);
		await second.close();
	});

	it("prefers an explicitly configured session secret", async () => {
		const config = createTestConfig({ sessionSecret: "explicit-secret" });
		const db = openDatabase(":memory:");
		const built = await buildServer(config, { logger: createLogger("silent"), db });
		servers.push(built);
		expect(config.sessionSecret).toBe("explicit-secret");
		expect(db.getMeta("session_secret")).toBeUndefined();
		await built.close();
	});
});
