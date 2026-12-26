import type { ChatEvent } from "@cline-remote/protocol";

export interface BufferedEvent {
	seq: number;
	event: ChatEvent;
}

interface SessionBuffer {
	events: Array<{ seq: number; event: ChatEvent; at: number }>;
	lastSeq: number;
}

/**
 * In-memory replay buffer for streamed `session.event`s, keyed by machine + session.
 *
 * Each session keeps up to `maxPerSession` most recent events (oldest evicted first) and tracks the
 * highest `seq` seen. Sessions are kept in LRU order (`push` refreshes recency) and the least
 * recently used session is evicted once more than `maxSessions` sessions are buffered.
 */
export class EventBuffer {
	private readonly sessions = new Map<string, SessionBuffer>();

	constructor(
		private readonly maxPerSession = 500,
		private readonly maxSessions = 100,
	) {}

	private key(machineId: string, sessionId: string): string {
		return `${machineId}\u0000${sessionId}`;
	}

	push(machineId: string, sessionId: string, seq: number, event: ChatEvent, at: number): void {
		const key = this.key(machineId, sessionId);
		let buffer = this.sessions.get(key);
		if (buffer) {
			// Refresh LRU recency: re-insert at the end of the map's insertion order.
			this.sessions.delete(key);
			this.sessions.set(key, buffer);
		} else {
			buffer = { events: [], lastSeq: 0 };
			this.sessions.set(key, buffer);
			while (this.sessions.size > this.maxSessions) {
				const oldest = this.sessions.keys().next().value;
				if (oldest === undefined || oldest === key) break;
				this.sessions.delete(oldest);
			}
		}

		buffer.lastSeq = Math.max(buffer.lastSeq, seq);
		buffer.events.push({ seq, event, at });
		while (buffer.events.length > this.maxPerSession) {
			buffer.events.shift();
		}
	}

	/** Returns buffered events with `seq > lastSeq`, in ascending `seq` order (as pushed). */
	since(machineId: string, sessionId: string, lastSeq: number): BufferedEvent[] {
		const buffer = this.sessions.get(this.key(machineId, sessionId));
		if (!buffer) return [];
		return buffer.events
			.filter((entry) => entry.seq > lastSeq)
			.map((entry) => ({ seq: entry.seq, event: entry.event }));
	}

	/** Highest `seq` seen for the session, or `0` when the session is unknown. */
	lastSeq(machineId: string, sessionId: string): number {
		return this.sessions.get(this.key(machineId, sessionId))?.lastSeq ?? 0;
	}
}
