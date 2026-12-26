import type { Database } from "./database.js";

export interface AuditEntry {
	id: number;
	ts: number;
	actor: string;
	machineId?: string;
	sessionId?: string;
	action: string;
	detail?: string;
}

export interface AuditAppendInput {
	actor: string;
	machineId?: string;
	sessionId?: string;
	action: string;
	/** Strings are stored verbatim; other defined values are JSON-encoded. */
	detail?: unknown;
}

export interface AuditListOptions {
	limit?: number;
	machineId?: string;
}

interface AuditRow {
	id: number;
	ts: number;
	actor: string;
	machine_id: string | null;
	session_id: string | null;
	action: string;
	detail: string | null;
}

function serializeDetail(detail: unknown): string | null {
	if (detail === undefined || detail === null) return null;
	if (typeof detail === "string") return detail;
	try {
		return JSON.stringify(detail);
	} catch {
		return String(detail);
	}
}

function toEntry(row: AuditRow): AuditEntry {
	return {
		id: row.id,
		ts: row.ts,
		actor: row.actor,
		machineId: row.machine_id ?? undefined,
		sessionId: row.session_id ?? undefined,
		action: row.action,
		detail: row.detail ?? undefined,
	};
}

/** Append-only audit trail (auth, pairing, approval and command events). */
export class AuditRepo {
	constructor(private readonly db: Database) {}

	append(input: AuditAppendInput): void {
		this.db.raw
			.prepare(
				"INSERT INTO audit_log (ts, actor, machine_id, session_id, action, detail) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.run(
				Date.now(),
				input.actor,
				input.machineId ?? null,
				input.sessionId ?? null,
				input.action,
				serializeDetail(input.detail),
			);
	}

	/** Newest entries first. */
	list(options: AuditListOptions = {}): AuditEntry[] {
		const requested = options.limit ?? 100;
		const limit = Math.min(
			Math.max(Math.trunc(Number.isFinite(requested) ? requested : 100), 1),
			1000,
		);
		const rows = options.machineId
			? (this.db.raw
					.prepare(
						"SELECT id, ts, actor, machine_id, session_id, action, detail FROM audit_log WHERE machine_id = ? ORDER BY ts DESC, id DESC LIMIT ?",
					)
					.all(options.machineId, limit) as unknown as AuditRow[])
			: (this.db.raw
					.prepare(
						"SELECT id, ts, actor, machine_id, session_id, action, detail FROM audit_log ORDER BY ts DESC, id DESC LIMIT ?",
					)
					.all(limit) as unknown as AuditRow[]);
		return rows.map(toEntry);
	}
}
