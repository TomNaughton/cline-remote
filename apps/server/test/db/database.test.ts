import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuditRepo } from "../../src/db/audit-repo.js";
import { openDatabase } from "../../src/db/database.js";
import { MachinesRepo } from "../../src/db/machines-repo.js";

const cleanupDirs: string[] = [];

function tempDbPath(): string {
	const dir = mkdtempSync(join(tmpdir(), "cline-remote-db-"));
	cleanupDirs.push(dir);
	return join(dir, "nested", "cline-remote.db");
}

afterEach(() => {
	for (const dir of cleanupDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("openDatabase", () => {
	it("supports :memory: databases", () => {
		const db = openDatabase(":memory:");
		db.setMeta("k", "v");
		expect(db.getMeta("k")).toBe("v");
		db.close();
	});

	it("creates parent directories and is idempotent on re-open", () => {
		const file = tempDbPath();
		const first = openDatabase(file);
		first.setMeta("session_secret", "abc123");
		first.close();

		const second = openDatabase(file);
		expect(second.getMeta("session_secret")).toBe("abc123");
		second.setMeta("session_secret", "updated");
		expect(second.getMeta("session_secret")).toBe("updated");
		second.close();
	});

	it("returns undefined for missing meta keys", () => {
		const db = openDatabase(":memory:");
		expect(db.getMeta("missing")).toBeUndefined();
		db.close();
	});
});

describe("MachinesRepo", () => {
	it("creates and finds machines by id and token hash", () => {
		const db = openDatabase(":memory:");
		const repo = new MachinesRepo(db);
		const created = repo.create({ name: "laptop", tokenHash: "hash-1" });
		expect(created.id).toMatch(/^m_/);
		expect(created.name).toBe("laptop");
		expect(created.tokenHash).toBe("hash-1");
		expect(created.workspaces).toEqual([]);
		expect(created.hubHealthy).toBe(false);
		expect(created.revokedAt).toBeUndefined();

		expect(repo.findById(created.id)?.name).toBe("laptop");
		expect(repo.findByTokenHash("hash-1")?.id).toBe(created.id);
		expect(repo.findByTokenHash("nope")).toBeUndefined();
		expect(repo.list().map((machine) => machine.id)).toEqual([created.id]);
		db.close();
	});

	it("updates agent info and parses workspaces", () => {
		const db = openDatabase(":memory:");
		const repo = new MachinesRepo(db);
		const machine = repo.create({ name: "box", tokenHash: "h" });
		repo.updateAgentInfo(machine.id, {
			hostname: "box-host",
			platform: "linux",
			arch: "x64",
			agentVersion: "1.0.0",
			clineVersion: "4.1.30",
			workspacesJson: JSON.stringify(["/repo/a", "/repo/b"]),
			hubUrl: "ws://127.0.0.1:1234/hub",
			hubHealthy: true,
			lastSeenAt: 1234,
		});
		expect(repo.findById(machine.id)).toMatchObject({
			hostname: "box-host",
			platform: "linux",
			arch: "x64",
			agentVersion: "1.0.0",
			clineVersion: "4.1.30",
			workspaces: ["/repo/a", "/repo/b"],
			hubUrl: "ws://127.0.0.1:1234/hub",
			hubHealthy: true,
			lastSeenAt: 1234,
		});

		repo.updateAgentInfo(machine.id, { hubHealthy: false, workspacesJson: "not json" });
		const second = repo.findById(machine.id);
		expect(second?.hubHealthy).toBe(false);
		expect(second?.workspaces).toEqual([]);
		expect(second?.hostname).toBe("box-host");
		db.close();
	});

	it("touches lastSeenAt", () => {
		const db = openDatabase(":memory:");
		const repo = new MachinesRepo(db);
		const machine = repo.create({ name: "box", tokenHash: "h" });
		repo.touch(machine.id, 999);
		expect(repo.findById(machine.id)?.lastSeenAt).toBe(999);
		db.close();
	});

	it("rotates tokens and revokes machines", () => {
		const db = openDatabase(":memory:");
		const repo = new MachinesRepo(db);
		const machine = repo.create({ name: "box", tokenHash: "old" });

		repo.rotateToken(machine.id, "new");
		expect(repo.findByTokenHash("old")).toBeUndefined();
		expect(repo.findByTokenHash("new")?.id).toBe(machine.id);

		repo.revoke(machine.id, 5000);
		expect(repo.findById(machine.id)?.revokedAt).toBe(5000);
		expect(repo.list()).toEqual([]);
		expect(repo.findByTokenHash("new")?.revokedAt).toBe(5000);

		// Re-revoking keeps the original revocation timestamp.
		repo.revoke(machine.id, 9000);
		expect(repo.findById(machine.id)?.revokedAt).toBe(5000);
		db.close();
	});
});

describe("AuditRepo", () => {
	it("appends and lists entries newest first", () => {
		const db = openDatabase(":memory:");
		const audit = new AuditRepo(db);
		audit.append({ actor: "admin", action: "auth.login" });
		audit.append({
			actor: "admin",
			machineId: "m_1",
			action: "machine.token_created",
			detail: { name: "box" },
		});
		audit.append({
			actor: "admin",
			machineId: "m_2",
			sessionId: "s_1",
			action: "approval.approved",
			detail: "approved tool",
		});

		const all = audit.list();
		expect(all).toHaveLength(3);
		expect(all[0]?.action).toBe("approval.approved");
		expect(all[0]?.machineId).toBe("m_2");
		expect(all[0]?.sessionId).toBe("s_1");
		expect(all[0]?.detail).toBe("approved tool");
		expect(all[2]?.action).toBe("auth.login");
		expect(all[2]?.detail).toBeUndefined();
		expect(all[2]?.machineId).toBeUndefined();

		const forMachine = audit.list({ machineId: "m_1" });
		expect(forMachine).toHaveLength(1);
		expect(forMachine[0]?.detail).toBe(JSON.stringify({ name: "box" }));

		expect(audit.list({ limit: 1 })).toHaveLength(1);
		db.close();
	});
});
