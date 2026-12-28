import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/auth/password.js";
import { openDatabase } from "../../src/db/database.js";
import { toUserView, UsersRepo } from "../../src/db/users-repo.js";

describe("UsersRepo", () => {
	it("creates, reads and lists users", () => {
		const db = openDatabase(":memory:");
		const repo = new UsersRepo(db);
		const alice = repo.create({
			username: "alice",
			passwordHash: hashPassword("alice-pw"),
			role: "operator",
		});
		expect(alice.id).toMatch(/^u_/);
		expect(alice.username).toBe("alice");
		expect(alice.role).toBe("operator");
		expect(alice.disabled).toBe(false);
		expect(alice.createdAt).toBeGreaterThan(0);
		expect(alice.updatedAt).toBe(alice.createdAt);

		expect(repo.findById(alice.id)?.username).toBe("alice");
		expect(repo.count()).toBe(1);

		const bob = repo.create({
			username: "bob",
			passwordHash: hashPassword("bob-pw"),
			role: "viewer",
		});
		expect(repo.list().map((user) => user.username)).toEqual(["alice", "bob"]);
		expect(toUserView(bob)).not.toHaveProperty("passwordHash");
		expect(toUserView(bob)).toMatchObject({
			id: bob.id,
			username: "bob",
			role: "viewer",
			disabled: false,
		});
		db.close();
	});

	it("finds usernames case-insensitively and enforces uniqueness", () => {
		const db = openDatabase(":memory:");
		const repo = new UsersRepo(db);
		const created = repo.create({
			username: "Alice",
			passwordHash: "hash",
			role: "admin",
		});
		expect(repo.findByUsername("alice")?.id).toBe(created.id);
		expect(repo.findByUsername("ALICE")?.id).toBe(created.id);
		expect(repo.findByUsername("nobody")).toBeUndefined();
		expect(() =>
			repo.create({ username: "aLiCe", passwordHash: "hash", role: "viewer" }),
		).toThrow();
		expect(repo.count()).toBe(1);
		db.close();
	});

	it("updates password, role and disabled state", () => {
		const db = openDatabase(":memory:");
		const repo = new UsersRepo(db);
		const user = repo.create({
			username: "operator",
			passwordHash: hashPassword("old-password"),
			role: "operator",
		});

		const newHash = hashPassword("new-password");
		repo.updatePassword(user.id, newHash);
		const afterPassword = repo.findById(user.id);
		expect(verifyPassword("new-password", afterPassword?.passwordHash ?? "")).toBe(true);
		expect(verifyPassword("old-password", afterPassword?.passwordHash ?? "")).toBe(false);

		repo.setRole(user.id, "admin");
		expect(repo.findById(user.id)?.role).toBe("admin");

		repo.setDisabled(user.id, true);
		expect(repo.findById(user.id)?.disabled).toBe(true);
		repo.setDisabled(user.id, false);
		expect(repo.findById(user.id)?.disabled).toBe(false);
		db.close();
	});

	it("counts active admins and deletes users", () => {
		const db = openDatabase(":memory:");
		const repo = new UsersRepo(db);
		const admin = repo.create({ username: "admin", passwordHash: "h", role: "admin" });
		const second = repo.create({ username: "admin2", passwordHash: "h", role: "admin" });
		repo.create({ username: "op", passwordHash: "h", role: "operator" });
		expect(repo.countActiveAdmins()).toBe(2);

		repo.setDisabled(second.id, true);
		expect(repo.countActiveAdmins()).toBe(1);

		expect(repo.delete(admin.id)).toBe(true);
		expect(repo.delete(admin.id)).toBe(false);
		expect(repo.findById(admin.id)).toBeUndefined();
		expect(repo.count()).toBe(2);
		db.close();
	});
});
