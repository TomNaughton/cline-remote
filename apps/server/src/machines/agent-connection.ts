import { randomUUID } from "node:crypto";
import {
	AGENT_RPC,
	type AgentRpcMethod,
	type AgentRpcResult,
	type AgentToServerFrame,
	ERROR_CODES,
	type ErrorCode,
	ProtocolError,
	parseAgentFrame,
	type ServerToAgentFrame,
	validateRpcParams,
	validateRpcResult,
	WS_CLOSE,
} from "@cline-remote/protocol";
import WebSocket from "ws";
import type { AuditRepo } from "../db/audit-repo.js";
import type { Logger } from "../log.js";

const DEFAULT_RPC_TIMEOUT_MS = 15_000;
/** How long a dispatched RPC's error callback stays registered (replies are fire-and-forget). */
const DISPATCH_TRACK_TTL_MS = 120_000;

interface PendingRpc {
	method: AgentRpcMethod;
	resolve(value: unknown): void;
	reject(error: Error): void;
	timer: NodeJS.Timeout;
}

interface TrackedDispatch {
	timer: NodeJS.Timeout;
	onError: (error: ProtocolError) => void;
}

export interface AgentConnectionOptions {
	/** When set, `rpc.timeout` events are recorded in the audit log. */
	audit?: AuditRepo;
}

export type FrameHandler = (frame: AgentToServerFrame) => void;
export type CloseHandler = (reason: string) => void;

function rawDataToText(data: WebSocket.RawData): string {
	if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
	if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
	return data.toString("utf8");
}

function toErrorCode(code: string): ErrorCode {
	return Object.hasOwn(ERROR_CODES, code) ? (code as ErrorCode) : "rpc_failed";
}

/**
 * A single live agent socket after the `hello` / `welcome` handshake.
 *
 * Owns the frame loop: parses incoming frames, resolves pending RPC replies, and forwards
 * non-reply frames (heartbeat, session.event, approval.*, status, pong…) to {@link onFrame}
 * listeners. Outbound RPCs are correlated by `r_<uuid>` ids and validated on both ends against
 * the protocol's RPC registry.
 */
export class AgentConnection {
	readonly connectedAt: number;
	private readonly pending = new Map<string, PendingRpc>();
	private readonly dispatched = new Map<string, TrackedDispatch>();
	private readonly frameHandlers = new Set<FrameHandler>();
	private readonly closeHandlers = new Set<CloseHandler>();
	private readonly now: () => number;
	private readonly audit?: AuditRepo;
	private lastActivity: number;
	private closed = false;

	constructor(
		readonly machineId: string,
		private readonly socket: WebSocket,
		private readonly logger: Logger,
		now: () => number = Date.now,
		options: AgentConnectionOptions = {},
	) {
		this.now = now;
		this.audit = options.audit;
		this.connectedAt = now();
		this.lastActivity = this.connectedAt;

		socket.on("message", (data) => this.handleMessage(data));
		socket.on("close", (code, reason) =>
			this.handleSocketClosed(reason.toString() || `socket_closed (${code})`),
		);
		socket.on("error", (error) => {
			this.logger.warn({ err: error, machineId: this.machineId }, "agent socket error");
			this.handleSocketClosed(error.message || "socket_error");
		});
	}

	get isOpen(): boolean {
		return !this.closed && this.socket.readyState === WebSocket.OPEN;
	}

	/** Timestamp of the most recent inbound frame (used by the server liveness check). */
	get lastActivityAt(): number {
		return this.lastActivity;
	}

	/**
	 * Sends an allow-listed RPC and awaits its `rpc.reply`.
	 * Params are validated before sending, the result after receiving; on timeout the promise
	 * rejects with `ProtocolError("rpc_timeout")` and a `rpc.timeout` audit entry is written.
	 */
	request<M extends AgentRpcMethod>(
		method: M,
		params: unknown,
		opts: { timeoutMs?: number } = {},
	): Promise<AgentRpcResult<M>> {
		const validated = validateRpcParams(method, params);
		if (!this.isOpen) {
			return Promise.reject(
				new ProtocolError("machine_offline", `Machine ${this.machineId} is offline`),
			);
		}
		const id = `r_${randomUUID()}`;
		const specTimeoutMs = (AGENT_RPC[method] as { timeoutMs?: number }).timeoutMs;
		const timeoutMs = opts.timeoutMs ?? specTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;

		return new Promise<AgentRpcResult<M>>((resolve, reject) => {
			const timer = setTimeout(() => {
				if (!this.pending.delete(id)) return;
				this.logger.warn(
					{ machineId: this.machineId, method, id, timeoutMs },
					"agent rpc timed out",
				);
				this.audit?.append({
					actor: "system",
					machineId: this.machineId,
					action: "rpc.timeout",
					detail: { method, id, timeoutMs },
				});
				reject(new ProtocolError("rpc_timeout", `RPC ${method} timed out after ${timeoutMs} ms`));
			}, timeoutMs);
			this.pending.set(id, {
				method,
				timer,
				resolve: (value) => resolve(value as AgentRpcResult<M>),
				reject,
			});
			this.sendFrame({ t: "rpc", id, method, params: validated });
		});
	}

	/**
	 * Fire-and-forget RPC (mode `dispatch`, e.g. `sessions.send`): validates params and sends the
	 * frame without registering a pending entry. When `opts.onError` is provided the reply is
	 * tracked (for a bounded time) so an agent-side failure (`ok:false`) can be surfaced later;
	 * otherwise the reply arrives with an unknown id and is only logged at debug.
	 */
	dispatch(
		method: AgentRpcMethod,
		params: unknown,
		opts: { onError?: (error: ProtocolError) => void } = {},
	): void {
		const validated = validateRpcParams(method, params);
		if (!this.isOpen) {
			throw new ProtocolError("machine_offline", `Machine ${this.machineId} is offline`);
		}
		const id = `r_${randomUUID()}`;
		if (opts.onError) {
			const onError = opts.onError;
			const timer = setTimeout(() => {
				this.dispatched.delete(id);
			}, DISPATCH_TRACK_TTL_MS);
			timer.unref?.();
			this.dispatched.set(id, { timer, onError });
		}
		this.sendFrame({ t: "rpc", id, method, params: validated });
	}

	sendApprovalResponse(approvalId: string, approved: boolean, reason?: string): void {
		this.sendFrame({
			t: "approval.response",
			approvalId,
			approved,
			...(reason !== undefined ? { reason } : {}),
		});
	}

	sendQuestionResponse(
		questionId: string,
		sessionId: string,
		answer: string,
		answeredBy?: string,
	): void {
		this.sendFrame({
			t: "question.response",
			questionId,
			sessionId,
			answer,
			...(answeredBy !== undefined ? { answeredBy } : {}),
		});
	}

	sendPing(ts: number): void {
		this.sendFrame({ t: "ping", ts });
	}

	/** Sends a raw server→agent frame (e.g. `welcome`, `pong`). No-op when the socket is closed. */
	sendFrame(frame: ServerToAgentFrame): void {
		if (!this.isOpen) {
			this.logger.debug(
				{ machineId: this.machineId, frame: frame.t },
				"dropping frame for closed agent connection",
			);
			return;
		}
		try {
			this.socket.send(JSON.stringify(frame), (error) => {
				if (error) {
					this.logger.debug(
						{ err: error, machineId: this.machineId, frame: frame.t },
						"agent frame send failed",
					);
				}
			});
		} catch (error) {
			this.logger.warn(
				{ err: error, machineId: this.machineId, frame: frame.t },
				"failed to send agent frame",
			);
		}
	}

	/**
	 * Closes the socket with a WebSocket close code. Pending RPCs are failed immediately:
	 * `machine_replaced` for {@link WS_CLOSE.replaced}, `machine_offline` otherwise.
	 */
	close(code: number, reason: string): void {
		const errorCode: ErrorCode =
			code === WS_CLOSE.replaced ? "machine_replaced" : "machine_offline";
		this.failPending(errorCode, `Agent connection closed: ${reason}`);
		if (this.closed) return;
		if (this.socket.readyState === WebSocket.CLOSED) {
			this.handleSocketClosed(reason);
			return;
		}
		this.socket.close(code, reason);
	}

	/** Registers a listener for inbound frames other than `rpc.reply`. Returns an unsubscribe fn. */
	onFrame(handler: FrameHandler): () => void {
		this.frameHandlers.add(handler);
		return () => {
			this.frameHandlers.delete(handler);
		};
	}

	/** Registers a listener fired once when the socket closes. Returns an unsubscribe fn. */
	onClose(handler: CloseHandler): () => void {
		this.closeHandlers.add(handler);
		return () => {
			this.closeHandlers.delete(handler);
		};
	}

	private handleMessage(data: WebSocket.RawData): void {
		this.lastActivity = this.now();
		let raw: unknown;
		try {
			raw = JSON.parse(rawDataToText(data));
		} catch {
			this.logger.warn({ machineId: this.machineId }, "ignoring non-JSON agent frame");
			return;
		}
		let frame: AgentToServerFrame;
		try {
			frame = parseAgentFrame(raw);
		} catch (error) {
			this.logger.warn({ err: error, machineId: this.machineId }, "ignoring invalid agent frame");
			return;
		}
		if (frame.t === "rpc.reply") {
			this.handleRpcReply(frame);
			return;
		}
		for (const handler of [...this.frameHandlers]) {
			try {
				handler(frame);
			} catch (error) {
				this.logger.error(
					{ err: error, machineId: this.machineId, frame: frame.t },
					"agent frame handler failed",
				);
			}
		}
	}

	private handleRpcReply(frame: Extract<AgentToServerFrame, { t: "rpc.reply" }>): void {
		const entry = this.pending.get(frame.id);
		if (!entry) {
			const tracked = this.dispatched.get(frame.id);
			if (tracked) {
				this.dispatched.delete(frame.id);
				clearTimeout(tracked.timer);
				if (!frame.ok) {
					tracked.onError(new ProtocolError(toErrorCode(frame.error.code), frame.error.message));
				}
				return;
			}
			this.logger.debug(
				{ machineId: this.machineId, id: frame.id, ok: frame.ok },
				"ignoring rpc.reply for unknown id",
			);
			return;
		}
		this.pending.delete(frame.id);
		clearTimeout(entry.timer);

		if (!frame.ok) {
			entry.reject(new ProtocolError(toErrorCode(frame.error.code), frame.error.message));
			return;
		}
		try {
			const result = validateRpcResult(entry.method, frame.result);
			entry.resolve(result);
		} catch (error) {
			entry.reject(
				error instanceof ProtocolError
					? error
					: new ProtocolError("rpc_failed", `Invalid result for ${entry.method}`),
			);
		}
	}

	private handleSocketClosed(reason: string): void {
		if (this.closed) return;
		this.closed = true;
		this.failPending("machine_offline", `Agent connection closed: ${reason}`);
		for (const tracked of this.dispatched.values()) clearTimeout(tracked.timer);
		this.dispatched.clear();
		for (const handler of [...this.closeHandlers]) {
			try {
				handler(reason);
			} catch (error) {
				this.logger.error({ err: error, machineId: this.machineId }, "agent close handler failed");
			}
		}
	}

	private failPending(code: ErrorCode, message: string): void {
		if (this.pending.size === 0) return;
		const entries = [...this.pending.values()];
		this.pending.clear();
		for (const entry of entries) {
			clearTimeout(entry.timer);
			entry.reject(new ProtocolError(code, message));
		}
	}
}
