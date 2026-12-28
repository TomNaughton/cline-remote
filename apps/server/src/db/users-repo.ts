import { randomUUID } from "node:crypto";
import type { Role } from "@cline-remote/protocol";
import type { Database } from "./database.js";

export interface UserRecord {
	id: string;
	username: string;
	passwordHash: string;
	role: Role;
	disabled: boolean;
	createdAt: number;
	updatedAt: number;
}

/** Public view of a user (no password hash), as returned by the users API. */
export interface UserView {
	id: string;
	username: string;
	role: Role;
	disabled: boolean;
	createdAt: number;
	updatedAt: number;
}

export interface CreateUserInput {
	username: string;
	passwordHash: string;
	role: Role;
}

interface UserRow {
	id: string;
	username: string;
	password_hash: string;
	role: Role;
	disabled: number;
	created_at: number;
	updated_at: number;
}

const SELECT_COLUMNS = "id, username, password_hash, role, disabled, created_at, updated_at";

function toRecord(row: UserRow): UserRecord {
	return {
		id: row.id,
		username: row.username,
		passwordHash: row.password_hash,
		role: row.role,
		disabled: row.disabled === 1,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/** Strips the password hash for API/UI responses. */
export function toUserView(user: UserRecord): UserView {
	return {
		id: user.id,
		username: user.username,
		role: user.role,
		disabled: user.disabled,
		createdAt: user.createdAt,
		updatedAt: user.updatedAt,
	};
}

/**
 * Persistent accounts. Usernames are unique case-insensitively (`COLLATE NOCASE`), so
 * `Admin` and `admin` refer to the same account. Passwords are stored as scrypt hashes.
 */
export class UsersRepo {
	constructor(private readonly db: Database) {}

	create(input: CreateUserInput): UserRecord {
		const id = `u_${randomUUID()}`;
		const now = Date.now();
		this.db.raw
			.prepare(
				"INSERT INTO users (id, username, password_hash, role, disabled, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
			)
			.run(id, input.username, input.passwordHash, input.role, now, now);
		const record = this.findById(id);
		if (!record) throw new Error(`Failed to load user ${id} after insert`);
		return record;
	}

	findById(id: string): UserRecord | undefined {
		const row = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM users WHERE id = ?`)
			.get(id) as unknown as UserRow | undefined;
		return row ? toRecord(row) : undefined;
	}

	/** Case-insensitive lookup (the column is `COLLATE NOCASE`). */
	findByUsername(username: string): UserRecord | undefined {
		const row = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM users WHERE username = ?`)
			.get(username) as unknown as UserRow | undefined;
		return row ? toRecord(row) : undefined;
	}

	/** All users, oldest first. */
	list(): UserRecord[] {
		const rows = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM users ORDER BY created_at ASC, id ASC`)
			.all() as unknown as UserRow[];
		return rows.map(toRecord);
	}

	count(): number {
		const row = this.db.raw.prepare("SELECT COUNT(*) AS count FROM users").get() as unknown as {
			count: number;
		};
		return Number(row.count);
	}

	/** Number of enabled admins (the last one must not be demoted, disabled or deleted). */
	countActiveAdmins(): number {
		const row = this.db.raw
			.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND disabled = 0")
			.get() as unknown as { count: number };
		return Number(row.count);
	}

	updatePassword(id: string, passwordHash: string): void {
		this.db.raw
			.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
			.run(passwordHash, Date.now(), id);
	}

	setRole(id: string, role: Role): void {
		this.db.raw
			.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?")
			.run(role, Date.now(), id);
	}

	setDisabled(id: string, disabled: boolean): void {
		this.db.raw
			.prepare("UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?")
			.run(disabled ? 1 : 0, Date.now(), id);
	}

	/** Deletes a user; returns whether a row was removed. */
	delete(id: string): boolean {
		const result = this.db.raw.prepare("DELETE FROM users WHERE id = ?").run(id);
		return Number(result.changes) > 0;
	}
}
