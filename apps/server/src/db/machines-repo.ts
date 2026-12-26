import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";

export interface MachineRecord {
	id: string;
	name: string;
	tokenHash: string;
	createdAt: number;
	revokedAt?: number;
	hostname?: string;
	platform?: string;
	arch?: string;
	agentVersion?: string;
	clineVersion?: string;
	workspaces: string[];
	hubUrl?: string;
	hubHealthy: boolean;
	lastSeenAt?: number;
}

export interface CreateMachineInput {
	name: string;
	tokenHash: string;
}

/** Partial agent-reported info written on `hello` / `status` / `heartbeat`. Undefined fields are left untouched. */
export interface AgentInfoUpdate {
	hostname?: string;
	platform?: string;
	arch?: string;
	agentVersion?: string;
	clineVersion?: string;
	workspacesJson?: string;
	hubUrl?: string;
	hubHealthy?: boolean;
	lastSeenAt?: number;
}

interface MachineRow {
	id: string;
	name: string;
	token_hash: string;
	created_at: number;
	revoked_at: number | null;
	hostname: string | null;
	platform: string | null;
	arch: string | null;
	agent_version: string | null;
	cline_version: string | null;
	workspaces_json: string | null;
	hub_url: string | null;
	hub_healthy: number | null;
	last_seen_at: number | null;
}

const SELECT_COLUMNS =
	"id, name, token_hash, created_at, revoked_at, hostname, platform, arch, agent_version, cline_version, workspaces_json, hub_url, hub_healthy, last_seen_at";

function parseWorkspaces(json: string | null): string[] {
	if (json === null) return [];
	try {
		const parsed: unknown = JSON.parse(json);
		return Array.isArray(parsed)
			? parsed.filter((value): value is string => typeof value === "string")
			: [];
	} catch {
		return [];
	}
}

function toRecord(row: MachineRow): MachineRecord {
	return {
		id: row.id,
		name: row.name,
		tokenHash: row.token_hash,
		createdAt: row.created_at,
		revokedAt: row.revoked_at ?? undefined,
		hostname: row.hostname ?? undefined,
		platform: row.platform ?? undefined,
		arch: row.arch ?? undefined,
		agentVersion: row.agent_version ?? undefined,
		clineVersion: row.cline_version ?? undefined,
		workspaces: parseWorkspaces(row.workspaces_json),
		hubUrl: row.hub_url ?? undefined,
		hubHealthy: row.hub_healthy === 1,
		lastSeenAt: row.last_seen_at ?? undefined,
	};
}

/**
 * Persistent machine (paired agent) records. Only the SHA-256 hash of the pairing token is stored.
 * Timestamps are `Date.now()` integers.
 */
export class MachinesRepo {
	constructor(private readonly db: Database) {}

	create(input: CreateMachineInput): MachineRecord {
		const id = `m_${randomUUID()}`;
		const createdAt = Date.now();
		this.db.raw
			.prepare("INSERT INTO machines (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)")
			.run(id, input.name, input.tokenHash, createdAt);
		const record = this.findById(id);
		if (!record) throw new Error(`Failed to load machine ${id} after insert`);
		return record;
	}

	/** Returns the row even when revoked (callers check `revokedAt`); `undefined` when unknown. */
	findByTokenHash(tokenHash: string): MachineRecord | undefined {
		const row = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM machines WHERE token_hash = ?`)
			.get(tokenHash) as unknown as MachineRow | undefined;
		return row ? toRecord(row) : undefined;
	}

	findById(id: string): MachineRecord | undefined {
		const row = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM machines WHERE id = ?`)
			.get(id) as unknown as MachineRow | undefined;
		return row ? toRecord(row) : undefined;
	}

	/** All non-revoked machines, oldest first. */
	list(): MachineRecord[] {
		const rows = this.db.raw
			.prepare(
				`SELECT ${SELECT_COLUMNS} FROM machines WHERE revoked_at IS NULL ORDER BY created_at ASC, id ASC`,
			)
			.all() as unknown as MachineRow[];
		return rows.map(toRecord);
	}

	updateAgentInfo(id: string, info: AgentInfoUpdate): void {
		const sets: string[] = [];
		const params: Array<string | number | null> = [];
		const set = (column: string, value: string | number | null | undefined): void => {
			if (value === undefined) return;
			sets.push(`${column} = ?`);
			params.push(value);
		};
		set("hostname", info.hostname);
		set("platform", info.platform);
		set("arch", info.arch);
		set("agent_version", info.agentVersion);
		set("cline_version", info.clineVersion);
		set("workspaces_json", info.workspacesJson);
		set("hub_url", info.hubUrl);
		set("hub_healthy", info.hubHealthy === undefined ? undefined : info.hubHealthy ? 1 : 0);
		set("last_seen_at", info.lastSeenAt);
		if (sets.length === 0) return;
		params.push(id);
		this.db.raw.prepare(`UPDATE machines SET ${sets.join(", ")} WHERE id = ?`).run(...params);
	}

	touch(id: string, ts: number = Date.now()): void {
		this.db.raw.prepare("UPDATE machines SET last_seen_at = ? WHERE id = ?").run(ts, id);
	}

	/** Marks the machine revoked (no-op when already revoked). The row is kept for the audit trail. */
	revoke(id: string, ts: number = Date.now()): void {
		this.db.raw
			.prepare("UPDATE machines SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
			.run(ts, id);
	}

	rotateToken(id: string, tokenHash: string): void {
		this.db.raw.prepare("UPDATE machines SET token_hash = ? WHERE id = ?").run(tokenHash, id);
	}
}
