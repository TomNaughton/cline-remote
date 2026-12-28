import {
	type AgentRpcMethod,
	parseServerToBrowserFrame,
	type ServerToBrowserFrame,
} from "@cline-remote/protocol";
import { observeEpoch } from "../lib/epoch";

/** Browser → server command methods are the RPC registry methods (server-side allow-list). */
export type BrowserCommandMethod = AgentRpcMethod;

export type SocketStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed";

export interface BrowserSocketHandlers {
	onFrame(frame: ServerToBrowserFrame): void;
	onStatus(status: SocketStatus): void;
}

export interface CommandOptions {
	/** Overrides the per-method default command timeout (30 s, 60 s for `sessions.create`). */
	timeoutMs?: number;
}

/** Error for a `reply` frame with `ok: false` or for a failed/timed-out command. */
export class RpcError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "RpcError";
	}
}

interface PendingCommand {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

interface StoredSubscription {
	machineId: string;
	sessionId?: string;
}

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 15_000;
const RECONNECT_JITTER_MS = 500;
const PING_INTERVAL_MS = 20_000;
const SILENCE_TIMEOUT_MS = 60_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const CREATE_SESSION_TIMEOUT_MS = 60_000;

function browserSocketUrl(): string {
	const scheme = window.location.protocol === "https:" ? "wss" : "ws";
	return `${scheme}://${window.location.host}/ws/browser`;
}

function subscriptionKey(machineId: string, sessionId?: string): string {
	return sessionId === undefined ? machineId : `${machineId}:${sessionId}`;
}

/**
 * Authenticated browser channel (`/ws/browser`) with automatic reconnect/backoff, request/reply
 * command correlation, subscriptions remembered across reconnects (replayed with `since` from the
 * last seen `seq` per session) and client-side liveness pings.
 */
export class BrowserSocket {
	private socket: WebSocket | undefined;
	private currentStatus: SocketStatus = "idle";
	/** Whether the currently open socket has received its `welcome`. */
	private welcomed = false;
	/** Whether any socket of this instance has ever been welcomed (drives retry vs. `closed`). */
	private everWelcomed = false;
	private manualClose = false;
	private reconnectAttempt = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	private pingTimer: ReturnType<typeof setInterval> | undefined;
	private lastFrameAt = 0;
	private commandCounter = 0;
	private readonly pending = new Map<string, PendingCommand>();
	private readonly subscriptions = new Map<string, StoredSubscription>();
	/** Last seen `session.event` seq per machine → session. */
	private readonly lastSeq = new Map<string, Map<string, number>>();
	/** Relay epoch of the server this client is talking to (see `welcome.epoch`). */
	private epoch: string | undefined;

	constructor(private readonly handlers: BrowserSocketHandlers) {}

	get status(): SocketStatus {
		return this.currentStatus;
	}

	connect(): void {
		if (
			this.socket &&
			(this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
		) {
			return;
		}
		if (this.currentStatus === "open") return;
		this.manualClose = false;
		this.clearReconnectTimer();
		this.setStatus(this.everWelcomed ? "reconnecting" : "connecting");
		this.open();
	}

	disconnect(): void {
		this.manualClose = true;
		this.clearReconnectTimer();
		this.stopPing();
		this.rejectPending(new Error("Disconnected."));
		const socket = this.socket;
		this.socket = undefined;
		this.welcomed = false;
		if (
			socket &&
			(socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
		) {
			socket.close();
		}
		this.setStatus("closed");
	}

	command<T = unknown>(
		machineId: string,
		method: BrowserCommandMethod,
		params: unknown,
		opts: CommandOptions = {},
	): Promise<T> {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN || this.currentStatus !== "open") {
			return Promise.reject(new RpcError("not_connected", "Not connected to the server."));
		}
		const id = `c_${++this.commandCounter}`;
		const timeoutMs =
			opts.timeoutMs ??
			(method === "sessions.create" ? CREATE_SESSION_TIMEOUT_MS : DEFAULT_COMMAND_TIMEOUT_MS);
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new RpcError("timeout", `Command ${method} timed out after ${timeoutMs} ms.`));
			}, timeoutMs);
			this.pending.set(id, {
				resolve: (value) => resolve(value as T),
				reject,
				timer,
			});
			const sent = this.sendRaw({ t: "command", id, machineId, method, params });
			if (!sent) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(new RpcError("not_connected", "Not connected to the server."));
			}
		});
	}

	subscribe(machineId: string, sessionId?: string, since?: Record<string, number>): void {
		const subscription: StoredSubscription = {
			machineId,
			...(sessionId !== undefined ? { sessionId } : {}),
		};
		this.subscriptions.set(subscriptionKey(machineId, sessionId), subscription);
		// An explicit `since` (e.g. `{sessionId: 0}` from `selectSession` to replay the relay
		// buffer) applies to this first subscribe only; reconnects use the tracked last seq.
		this.sendSubscribe(machineId, sessionId, since ?? this.sinceFor(subscription));
	}

	unsubscribe(machineId: string, sessionId?: string): void {
		this.subscriptions.delete(subscriptionKey(machineId, sessionId));
		this.sendRaw({
			t: "unsubscribe",
			machineId,
			...(sessionId !== undefined ? { sessionId } : {}),
		});
	}

	respondApproval(machineId: string, approvalId: string, approved: boolean, reason?: string): void {
		this.sendRaw({
			t: "approval.respond",
			machineId,
			approvalId,
			approved,
			...(reason !== undefined ? { reason } : {}),
		});
	}

	respondQuestion(machineId: string, questionId: string, answer: string): void {
		this.sendRaw({
			t: "question.respond",
			machineId,
			questionId,
			answer,
		});
	}

	private open(): void {
		this.welcomed = false;
		let socket: WebSocket;
		try {
			socket = new WebSocket(browserSocketUrl());
		} catch (error) {
			console.warn("BrowserSocket: failed to open WebSocket", error);
			this.handleSocketClosed();
			return;
		}
		this.socket = socket;
		this.lastFrameAt = Date.now();

		socket.addEventListener("open", () => {
			if (this.socket === socket) this.lastFrameAt = Date.now();
		});
		socket.addEventListener("message", (event) => {
			if (this.socket === socket) this.handleMessage(event.data);
		});
		socket.addEventListener("close", () => {
			if (this.socket === socket) this.handleSocketClosed();
		});
		socket.addEventListener("error", () => {
			// A `close` event always follows; reconnect/closed handling happens there.
		});
		this.startPing();
	}

	private handleMessage(data: unknown): void {
		this.lastFrameAt = Date.now();
		if (typeof data !== "string") {
			console.warn("BrowserSocket: dropping non-text frame");
			return;
		}
		let raw: unknown;
		try {
			raw = JSON.parse(data);
		} catch {
			console.warn("BrowserSocket: dropping frame that is not valid JSON");
			return;
		}
		let frame: ServerToBrowserFrame;
		try {
			frame = parseServerToBrowserFrame(raw);
		} catch (error) {
			console.warn("BrowserSocket: dropping invalid frame", error);
			return;
		}
		this.handleFrame(frame);
	}

	private handleFrame(frame: ServerToBrowserFrame): void {
		switch (frame.t) {
			case "welcome": {
				this.welcomed = true;
				this.everWelcomed = true;
				this.reconnectAttempt = 0;
				// A new relay epoch means the server restarted: per-session seq cursors from the
				// previous process are meaningless, so drop them before replaying subscriptions.
				const observed = observeEpoch(this.epoch, frame.epoch);
				this.epoch = observed.epoch;
				if (observed.changed) this.lastSeq.clear();
				this.setStatus("open");
				this.replaySubscriptions();
				break;
			}
			case "reply": {
				const pending = this.pending.get(frame.id);
				if (pending) {
					this.pending.delete(frame.id);
					clearTimeout(pending.timer);
					if (frame.ok) {
						pending.resolve(frame.result);
					} else {
						pending.reject(new RpcError(frame.error.code, frame.error.message));
					}
				}
				break;
			}
			case "session.event":
				this.recordSeq(frame.machineId, frame.sessionId, frame.seq);
				break;
			default:
				break;
		}
		this.handlers.onFrame(frame);
	}

	private recordSeq(machineId: string, sessionId: string, seq: number): void {
		let bySession = this.lastSeq.get(machineId);
		if (!bySession) {
			bySession = new Map<string, number>();
			this.lastSeq.set(machineId, bySession);
		}
		const current = bySession.get(sessionId);
		if (current === undefined || seq > current) bySession.set(sessionId, seq);
	}

	private replaySubscriptions(): void {
		for (const subscription of this.subscriptions.values()) {
			this.sendSubscribe(
				subscription.machineId,
				subscription.sessionId,
				this.sinceFor(subscription),
			);
		}
	}

	private sendSubscribe(
		machineId: string,
		sessionId: string | undefined,
		since: Record<string, number> | undefined,
	): void {
		this.sendRaw({
			t: "subscribe",
			machineId,
			...(sessionId !== undefined ? { sessionId } : {}),
			...(since !== undefined ? { since } : {}),
		});
	}

	private sinceFor(subscription: StoredSubscription): Record<string, number> | undefined {
		const bySession = this.lastSeq.get(subscription.machineId);
		if (subscription.sessionId !== undefined) {
			const seq = bySession?.get(subscription.sessionId);
			if (seq !== undefined) return { [subscription.sessionId]: seq };
			return undefined;
		}
		if (bySession && bySession.size > 0) {
			return Object.fromEntries(bySession);
		}
		return undefined;
	}

	private handleSocketClosed(): void {
		this.stopPing();
		this.socket = undefined;
		this.rejectPending(new Error("Connection closed."));
		if (this.manualClose) {
			this.welcomed = false;
			this.setStatus("closed");
			return;
		}
		if (!this.welcomed && !this.everWelcomed) {
			// Closed before the very first welcome: most likely the session cookie is missing/expired.
			this.setStatus("closed");
			return;
		}
		this.welcomed = false;
		this.scheduleReconnect();
	}

	private scheduleReconnect(): void {
		this.setStatus("reconnecting");
		this.clearReconnectTimer();
		const backoff = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.reconnectAttempt);
		this.reconnectAttempt += 1;
		const delay = backoff + Math.random() * RECONNECT_JITTER_MS;
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined;
			if (this.manualClose) return;
			this.open();
		}, delay);
	}

	private startPing(): void {
		this.stopPing();
		this.pingTimer = setInterval(() => {
			if (Date.now() - this.lastFrameAt > SILENCE_TIMEOUT_MS) {
				this.socket?.close();
				return;
			}
			this.sendRaw({ t: "ping", ts: Date.now() });
		}, PING_INTERVAL_MS);
	}

	private stopPing(): void {
		if (this.pingTimer !== undefined) {
			clearInterval(this.pingTimer);
			this.pingTimer = undefined;
		}
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer !== undefined) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = undefined;
		}
	}

	private rejectPending(error: Error): void {
		for (const [id, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(error);
			this.pending.delete(id);
		}
	}

	private sendRaw(frame: Record<string, unknown>): boolean {
		const socket = this.socket;
		if (!socket || socket.readyState !== WebSocket.OPEN) return false;
		try {
			socket.send(JSON.stringify(frame));
			return true;
		} catch (error) {
			console.warn("BrowserSocket: failed to send frame", error);
			return false;
		}
	}

	private setStatus(status: SocketStatus): void {
		if (this.currentStatus === status) return;
		this.currentStatus = status;
		this.handlers.onStatus(status);
	}
}
