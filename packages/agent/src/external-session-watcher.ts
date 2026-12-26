import type { ChatMessage, SessionSummary } from "@cline-remote/protocol";
import type { AgentLogger } from "./logger.js";
import type { NormalizedSessionEvent } from "./runtime.js";

export interface ExternalSessionWatcherOptions {
	/** Lists the most recent sessions (reads the shared Cline session store). */
	listSessions(limit?: number): Promise<SessionSummary[]>;
	/** Reads the persisted transcript for one session as protocol chat messages. */
	readMessages(sessionId: string): Promise<ChatMessage[]>;
	/** Emits a normalized session event (same pipeline as hub-hosted session events). */
	emit(event: NormalizedSessionEvent): void;
	/** Sessions hosted by the Cline hub already stream live events and are skipped here. */
	isHubManaged(sessionId: string): boolean;
	logger: AgentLogger;
	/** Poll cadence (ms). Defaults to 1500. */
	pollIntervalMs?: number;
	/** How many sessions to list per poll. Defaults to 50. */
	sessionLimit?: number;
	/** Max sessions whose transcripts are cached in memory. Defaults to 10. */
	maxCachedSessions?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_SESSION_LIMIT = 50;
const DEFAULT_MAX_CACHED_SESSIONS = 10;
/** Upper bound of `message.upsert` events emitted per session per poll (flood guard). */
const MAX_UPSERTS_PER_POLL = 100;
/**
 * Sessions untouched for longer than this are never primed: priming reads the transcript, and the
 * list usually contains dozens of old sessions whose files never change again.
 */
const RECENT_WINDOW_MS = 15 * 60_000;

interface SessionSnapshot {
	status?: string;
	updatedAt?: number;
	signatures: string[];
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function signatureOf(message: ChatMessage): string {
	try {
		return JSON.stringify(message);
	} catch {
		return String(message.id);
	}
}

/**
 * Mirrors sessions that are run by another Cline client (for example the VS Code extension's
 * in-process controller): they persist to the shared data directory but never publish Hub events,
 * so the agent's Hub subscription sees nothing for them. This watcher polls the shared store via
 * the runtime's own `listSessions`/`readMessages` (no filesystem layout knowledge) and synthesizes
 * the same normalized chat events the Hub would have produced:
 *
 * - `session.status` when a session's record status changes (first sight of a running session is
 *   announced; first sight of an idle/completed session is silent);
 * - `message.upsert` for every transcript message that is new or changed since the previous poll
 *   (the reducer replaces messages by id, so growing text/reasoning/tool output updates in place).
 *
 * The first observation of a session primes a baseline snapshot without emitting the historical
 * transcript: browsers hydrate history from `sessions.messages`, so replaying it as events would
 * duplicate cards and bloat the relay replay buffer.
 */
export class ExternalSessionWatcher {
	private readonly opts: ExternalSessionWatcherOptions;
	private readonly snapshots = new Map<string, SessionSnapshot>();
	private timer: NodeJS.Timeout | undefined;
	private polling = false;
	private stopped = true;

	constructor(options: ExternalSessionWatcherOptions) {
		this.opts = options;
	}

	start(): void {
		if (!this.stopped) return;
		this.stopped = false;
		this.schedule();
	}

	stop(): void {
		this.stopped = true;
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
	}

	private schedule(): void {
		if (this.stopped) return;
		const intervalMs = this.opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			void this.pollOnce().finally(() => this.schedule());
		}, intervalMs);
		this.timer.unref?.();
	}

	/** Runs one poll pass. Never throws; exposed for tests. */
	async pollOnce(): Promise<void> {
		if (this.polling) return;
		this.polling = true;
		try {
			const sessions = await this.opts.listSessions(
				this.opts.sessionLimit ?? DEFAULT_SESSION_LIMIT,
			);
			const listed = new Set<string>();
			for (const session of sessions) {
				listed.add(session.sessionId);
				await this.checkSession(session);
			}
			for (const sessionId of [...this.snapshots.keys()]) {
				if (!listed.has(sessionId)) this.snapshots.delete(sessionId);
			}
		} catch (error) {
			this.opts.logger.debug("external session poll failed", { err: messageOf(error) });
		} finally {
			this.polling = false;
		}
	}

	private async checkSession(session: SessionSummary): Promise<void> {
		const sessionId = session.sessionId;
		if (this.opts.isHubManaged(sessionId)) {
			// Hub-hosted sessions stream live; drop any snapshot so a session released back to an
			// external client re-primes cleanly instead of diffing against stale state.
			this.snapshots.delete(sessionId);
			return;
		}

		const previous = this.snapshots.get(sessionId);
		const status = session.status;
		const running = status === "running";

		if (previous === undefined) {
			const recentlyUpdated =
				session.updatedAt !== undefined && Date.now() - session.updatedAt <= RECENT_WINDOW_MS;
			if (!running && !recentlyUpdated) return;
			const messages = await this.readTranscript(sessionId);
			if (messages === undefined) return;
			this.store(sessionId, { status, updatedAt: session.updatedAt, ...snapshotOf(messages) });
			// First sight of a session that is already running: tell the UI so the running state and
			// the chat streaming flag match what the external client is doing.
			if (running && status !== undefined) this.emitStatus(sessionId, status);
			return;
		}

		const statusChanged = status !== previous.status;
		if (statusChanged && running && status !== undefined) this.emitStatus(sessionId, status);

		const shouldRead =
			running ||
			statusChanged ||
			(session.updatedAt !== undefined && session.updatedAt !== previous.updatedAt);
		if (shouldRead) {
			const messages = await this.readTranscript(sessionId);
			if (messages === undefined) return;
			this.emitChanges(sessionId, previous, messages);
			this.store(sessionId, { status, updatedAt: session.updatedAt, ...snapshotOf(messages) });
		} else if (statusChanged) {
			previous.status = status;
		}

		if (statusChanged && !running && status !== undefined) this.emitStatus(sessionId, status);
	}

	private async readTranscript(sessionId: string): Promise<ChatMessage[] | undefined> {
		try {
			return await this.opts.readMessages(sessionId);
		} catch (error) {
			this.opts.logger.debug("external session transcript read failed", {
				sessionId,
				err: messageOf(error),
			});
			return undefined;
		}
	}

	private emitChanges(sessionId: string, previous: SessionSnapshot, next: ChatMessage[]): void {
		const signatures = next.map(signatureOf);
		let emitted = 0;
		for (let index = 0; index < next.length; index += 1) {
			const message = next[index];
			if (message === undefined) continue;
			if (previous.signatures[index] === signatures[index]) continue;
			if (emitted >= MAX_UPSERTS_PER_POLL) {
				this.opts.logger.warn("external session upsert flood guard tripped", {
					sessionId,
					changed: next.length,
				});
				break;
			}
			this.opts.emit({ sessionId, event: { type: "message.upsert", message } });
			emitted += 1;
		}
	}

	private store(sessionId: string, snapshot: SessionSnapshot): void {
		// Refresh LRU recency.
		this.snapshots.delete(sessionId);
		this.snapshots.set(sessionId, snapshot);
		const max = this.opts.maxCachedSessions ?? DEFAULT_MAX_CACHED_SESSIONS;
		while (this.snapshots.size > max) {
			const oldest = this.snapshots.keys().next().value;
			if (oldest === undefined) break;
			this.snapshots.delete(oldest);
		}
	}

	private emitStatus(sessionId: string, status: string): void {
		this.opts.emit({ sessionId, event: { type: "session.status", status } });
	}
}

function snapshotOf(messages: ChatMessage[]): Pick<SessionSnapshot, "signatures"> {
	return { signatures: messages.map(signatureOf) };
}
