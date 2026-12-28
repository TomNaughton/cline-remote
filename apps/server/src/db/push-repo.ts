import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";

export interface PushSubscriptionRecord {
	id: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	createdAt: number;
	notifyOnDone: boolean;
}

export interface UpsertPushSubscriptionInput {
	endpoint: string;
	p256dh: string;
	auth: string;
	/** When omitted an existing subscription keeps its current preference. */
	notifyOnDone?: boolean;
}

interface PushSubscriptionRow {
	id: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	created_at: number;
	notify_on_done: number;
}

const SELECT_COLUMNS = "id, endpoint, p256dh, auth, created_at, notify_on_done";

function toRecord(row: PushSubscriptionRow): PushSubscriptionRecord {
	return {
		id: row.id,
		endpoint: row.endpoint,
		p256dh: row.p256dh,
		auth: row.auth,
		createdAt: row.created_at,
		notifyOnDone: row.notify_on_done === 1,
	};
}

/**
 * Web Push subscriptions belonging to the admin user (one row per browser/device endpoint).
 * Endpoints are unique: re-subscribing the same device refreshes its keys and preferences.
 */
export class PushRepo {
	constructor(private readonly db: Database) {}

	upsert(input: UpsertPushSubscriptionInput): PushSubscriptionRecord {
		const existing = this.findByEndpoint(input.endpoint);
		if (existing) {
			this.db.raw
				.prepare(
					"UPDATE push_subscriptions SET p256dh = ?, auth = ?, notify_on_done = ? WHERE endpoint = ?",
				)
				.run(
					input.p256dh,
					input.auth,
					(input.notifyOnDone ?? existing.notifyOnDone) ? 1 : 0,
					input.endpoint,
				);
		} else {
			this.db.raw
				.prepare(
					"INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at, notify_on_done) VALUES (?, ?, ?, ?, ?, ?)",
				)
				.run(
					`ps_${randomUUID()}`,
					input.endpoint,
					input.p256dh,
					input.auth,
					Date.now(),
					input.notifyOnDone === true ? 1 : 0,
				);
		}
		const record = this.findByEndpoint(input.endpoint);
		if (!record) throw new Error(`Failed to load push subscription for ${input.endpoint}`);
		return record;
	}

	findByEndpoint(endpoint: string): PushSubscriptionRecord | undefined {
		const row = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM push_subscriptions WHERE endpoint = ?`)
			.get(endpoint) as unknown as PushSubscriptionRow | undefined;
		return row ? toRecord(row) : undefined;
	}

	/** Deletes a subscription; returns whether a row was removed. */
	removeByEndpoint(endpoint: string): boolean {
		const result = this.db.raw
			.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?")
			.run(endpoint);
		return Number(result.changes) > 0;
	}

	/** All subscriptions, oldest first. */
	list(): PushSubscriptionRecord[] {
		const rows = this.db.raw
			.prepare(`SELECT ${SELECT_COLUMNS} FROM push_subscriptions ORDER BY created_at ASC, id ASC`)
			.all() as unknown as PushSubscriptionRow[];
		return rows.map(toRecord);
	}
}
