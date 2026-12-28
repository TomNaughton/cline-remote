import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS machines (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	created_at INTEGER NOT NULL,
	revoked_at INTEGER,
	hostname TEXT,
	platform TEXT,
	arch TEXT,
	agent_version TEXT,
	cline_version TEXT,
	workspaces_json TEXT,
	hub_url TEXT,
	hub_healthy INTEGER,
	last_seen_at INTEGER
);

CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	username TEXT NOT NULL UNIQUE COLLATE NOCASE,
	password_hash TEXT NOT NULL,
	role TEXT NOT NULL CHECK(role IN ('admin','operator','viewer')),
	disabled INTEGER NOT NULL DEFAULT 0,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	ts INTEGER NOT NULL,
	actor TEXT NOT NULL,
	machine_id TEXT,
	session_id TEXT,
	action TEXT NOT NULL,
	detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);

CREATE TABLE IF NOT EXISTS push_subscriptions (
	id TEXT PRIMARY KEY,
	endpoint TEXT NOT NULL UNIQUE,
	p256dh TEXT NOT NULL,
	auth TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	notify_on_done INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * Thin wrapper around a `node:sqlite` connection.
 * Repositories (`MachinesRepo`, `AuditRepo`) take a `Database` and run parameterised SQL on `raw`.
 */
export class Database {
	constructor(readonly raw: DatabaseSync) {}

	getMeta(key: string): string | undefined {
		const row = this.raw.prepare("SELECT value FROM meta WHERE key = ?").get(key);
		const value = row?.value;
		return typeof value === "string" ? value : undefined;
	}

	setMeta(key: string, value: string): void {
		this.raw
			.prepare(
				"INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			)
			.run(key, value);
	}

	close(): void {
		this.raw.close();
	}
}

/**
 * Opens (creating parent directories and schema as needed) the SQLite database.
 * `file` may be `":memory:"` for tests. Schema DDL is idempotent (`IF NOT EXISTS`).
 */
export function openDatabase(file: string): Database {
	if (file !== ":memory:") {
		mkdirSync(dirname(file), { recursive: true });
	}
	const raw = new DatabaseSync(file);
	raw.exec("PRAGMA journal_mode = WAL;");
	raw.exec("PRAGMA foreign_keys = ON;");
	raw.exec("PRAGMA busy_timeout = 5000;");
	raw.exec(SCHEMA);
	return new Database(raw);
}
