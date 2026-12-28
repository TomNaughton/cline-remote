import { hostname as osHostname } from "node:os";
import {
	type AgentHello,
	type AgentRpcMethod,
	type AgentToServerFrame,
	isProtocolCompatible,
	PROTOCOL_VERSION,
	ProtocolError,
	parseServerFrame,
	type ServerToAgentFrame,
	validateRpcParams,
	validateRpcResult,
} from "@cline-remote/protocol";
import WebSocket from "ws";
import type { AgentLogger } from "./logger.js";
import type { AgentRuntimeInfo } from "./runtime.js";

const SOCKET_OPEN = 1;
const WS_CLOSE_PROTOCOL_MISMATCH = 4400;
const WS_CLOSE_REVOKED = 4403;

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_LIVENESS_MS = 60_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const DEFAULT_BACKOFF = { minMs: 1_000, maxMs: 60_000 } as const;

/** Process exit codes for fatal connection outcomes (see `cli.ts`). */
export const AGENT_EXIT = {
	clean: 0,
	unexpected: 1,
	badConfig: 2,
	protocolMismatch: 3,
	tokenRevoked: 4,
	hubUnavailable: 5,
} as const;

export interface AgentConnectionBackoff {
	minMs: number;
	maxMs: number;
}

export interface AgentConnectionClientConfig {
	onStatus?: (connected: boolean, code?: number) => void;
	/** Relay base URL normalized to `ws:`/`wss:` (an `http(s)://` URL is also accepted). */
	server: string;
	/** Pairing token (`crp_…`), sent as `Authorization: Bearer` on the upgrade request. */
	token: string;
	/** Skip TLS certificate verification (development only). */
	insecure: boolean;
	logger: AgentLogger;
	/** Display name announced in `hello`. */
	name: string;
	/** Snapshot used to build `hello` (hub url/core version/workspaces/health). */
	info: () => AgentRuntimeInfo;
	/** Agent version announced in `hello`; defaults to this package's version. */
	agentVersion?: string;
	/** Heartbeat cadence (default 20 s). */
	heartbeatMs?: number;
	/** Inbound-silence window after which the socket is terminated and reconnected (default 60 s). */
	livenessMs?: number;
	/** Reconnect backoff bounds (default 1 s → 60 s). */
	backoff?: AgentConnectionBackoff;
}

/** Minimal structural socket contract (satisfied by `ws.WebSocket` and test fakes). */
export interface AgentSocketLike {
	readonly readyState: number;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	terminate(): void;
	on(event: "open", listener: () => void): unknown;
	on(event: "message", listener: (data: unknown) => void): unknown;
	on(event: "close", listener: (code: number, reason: unknown) => void): unknown;
	on(event: "error", listener: (error: Error) => void): unknown;
}

export interface AgentSocketOptions {
	headers: Record<string, string>;
	rejectUnauthorized: boolean;
}

export type AgentSocketFactory = (url: string, options: AgentSocketOptions) => AgentSocketLike;

export interface AgentConnectionDeps {
	createSocket?: AgentSocketFactory;
	now?: () => number;
	/** Random source for reconnect jitter (±20%); defaults to `Math.random`. */
	random?: () => number;
	handshakeTimeoutMs?: number;
}

/** Fatal connection outcome that stops the agent (revoked token / protocol mismatch). */
export interface AgentConnectionFailure {
	exitCode: number;
	message: string;
}

/** Error carrying a process exit code; `fatal` outcomes are never retried. */
export class AgentConnectionError extends Error {
	readonly exitCode: number;
	readonly fatal: boolean;

	constructor(exitCode: number, message: string, fatal = false) {
		super(message);
		this.name = "AgentConnectionError";
		this.exitCode = exitCode;
		this.fatal = fatal;
	}
}

type RpcHandler = (method: AgentRpcMethod, params: unknown) => Promise<unknown>;
type FrameHandler = (frame: ServerToAgentFrame) => void;
type DisconnectHandler = (reason: string) => void;
type FatalHandler = (failure: AgentConnectionFailure) => void;

type RpcFrame = Extract<ServerToAgentFrame, { t: "rpc" }>;

interface PendingHandshake {
	settled: boolean;
	reject: (error: Error) => void;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function rawDataToText(data: unknown): string {
	if (typeof data === "string") return data;
	if (Buffer.isBuffer(data)) return data.toString("utf8");
	if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
	if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
	if (ArrayBuffer.isView(data)) {
		return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
	}
	return String(data);
}

function reasonToText(reason: unknown): string {
	if (typeof reason === "string") return reason;
	if (Buffer.isBuffer(reason)) return reason.toString("utf8");
	if (reason === undefined || reason === null) return "";
	return String(reason);
}

/** Maps fatal server close codes to process exit codes; `undefined` means "retry". */
function fatalExitCodeForClose(code: number): number | undefined {
	if (code === WS_CLOSE_REVOKED) return AGENT_EXIT.tokenRevoked;
	if (code === WS_CLOSE_PROTOCOL_MISMATCH) return AGENT_EXIT.protocolMismatch;
	return undefined;
}

function normalizeWsBaseUrl(raw: string): string {
	return raw
		.trim()
		.replace(/^http:/i, "ws:")
		.replace(/^https:/i, "wss:")
		.replace(/\/+$/, "");
}

const defaultSocketFactory: AgentSocketFactory = (url, options) => {
	const socket = new WebSocket(url, {
		headers: options.headers,
		rejectUnauthorized: options.rejectUnauthorized,
	});
	return socket as unknown as AgentSocketLike;
};
/**
 * Outbound `/ws/agent` client.
 *
 * Owns the agent-side wire behavior: bearer-token upgrade, `hello`/`welcome` handshake, heartbeat
 * + liveness, exponential reconnect with jitter, `rpc` dispatch and fatal handling for revoked
 * tokens (`4403`) / protocol mismatch (`4400`).
 */
export class AgentConnectionClient {
	private readonly config: AgentConnectionClientConfig;
	private readonly logger: AgentLogger;
	private readonly socketFactory: AgentSocketFactory;
	private readonly now: () => number;
	private readonly random: () => number;
	private readonly heartbeatMs: number;
	private readonly livenessMs: number;
	private readonly handshakeTimeoutMs: number;
	private readonly backoff: AgentConnectionBackoff;

	private readonly rpcHandlers = new Set<RpcHandler>();
	private readonly frameHandlers = new Set<FrameHandler>();
	private readonly disconnectHandlers = new Set<DisconnectHandler>();
	private readonly fatalHandlers = new Set<FatalHandler>();

	private socket: AgentSocketLike | undefined;
	private handshake: PendingHandshake | undefined;
	private handshakeTimer: NodeJS.Timeout | undefined;
	private keepaliveTimer: NodeJS.Timeout | undefined;
	private reconnectTimer: NodeJS.Timeout | undefined;
	private lastInboundAt = 0;
	private lastHeartbeatAt = 0;
	private attempt = 0;
	private socketConnected = false;
	private stopped = false;
	private started = false;
	private fatalFailure: AgentConnectionFailure | undefined;

	constructor(config: AgentConnectionClientConfig, deps: AgentConnectionDeps = {}) {
		this.config = config;
		this.logger = config.logger;
		this.socketFactory = deps.createSocket ?? defaultSocketFactory;
		this.now = deps.now ?? Date.now;
		this.random = deps.random ?? Math.random;
		this.heartbeatMs = config.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
		this.livenessMs = config.livenessMs ?? DEFAULT_LIVENESS_MS;
		this.handshakeTimeoutMs = deps.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
		this.backoff = config.backoff ?? DEFAULT_BACKOFF;
	}

	/** Whether the socket is open and the handshake completed. */
	get connected(): boolean {
		return this.socketConnected && !this.stopped;
	}

	/** The fatal outcome once the agent has stopped for a non-recoverable reason. */
	get fatal(): AgentConnectionFailure | undefined {
		return this.fatalFailure;
	}

	/**
	 * Opens one connection attempt and resolves after `welcome`. Rejects on handshake failure;
	 * fatal failures reject with a {@link AgentConnectionError} carrying `exitCode`.
	 */
	connect(): Promise<void> {
		if (this.stopped) {
			return Promise.reject(
				new AgentConnectionError(AGENT_EXIT.unexpected, "Agent connection stopped."),
			);
		}
		if (this.socketConnected) return Promise.resolve();

		return new Promise<void>((resolve, reject) => {
			const handshake: PendingHandshake = { settled: false, reject };
			this.handshake = handshake;
			let welcomed = false;

			const settle = (): void => {
				if (handshake.settled) return;
				handshake.settled = true;
				if (this.handshake === handshake) this.handshake = undefined;
				if (this.handshakeTimer) {
					clearTimeout(this.handshakeTimer);
					this.handshakeTimer = undefined;
				}
			};
			const fail = (error: Error): void => {
				if (handshake.settled) return;
				settle();
				reject(error);
			};

			let socket: AgentSocketLike;
			try {
				socket = this.socketFactory(this.wsUrl(), {
					headers: { authorization: `Bearer ${this.config.token}` },
					rejectUnauthorized: !this.config.insecure,
				});
			} catch (error) {
				this.pendingReject(new AgentConnectionError(AGENT_EXIT.unexpected, messageOf(error)));
				return;
			}
			this.socket = socket;
			this.logger.debug("opening agent socket", { url: this.wsUrl() });
			socket.on("open", () => {
				if (this.socket !== socket) return;
				this.logger.debug("agent socket open; sending hello", { name: this.config.name });
				this.sendFrame(socket, this.buildHello());
				this.handshakeTimer = setTimeout(() => {
					const error = new AgentConnectionError(
						AGENT_EXIT.unexpected,
						"Timed out waiting for welcome from relay.",
					);
					fail(error);
					this.dropSocket(socket, "handshake_timeout");
				}, this.handshakeTimeoutMs);
				this.handshakeTimer.unref?.();
			});

			socket.on("message", (data) => {
				if (this.socket !== socket) return;
				this.lastInboundAt = this.now();
				let raw: unknown;
				try {
					raw = JSON.parse(rawDataToText(data));
				} catch {
					this.logger.warn("ignoring non-JSON frame from relay");
					return;
				}
				let frame: ServerToAgentFrame;
				try {
					frame = parseServerFrame(raw);
				} catch (error) {
					this.logger.warn("ignoring invalid frame from relay", { err: messageOf(error) });
					return;
				}
				if (frame.t === "welcome") {
					if (welcomed) return;
					if (!isProtocolCompatible(frame.protocolVersion)) {
						const message = `Relay protocol version "${frame.protocolVersion}" is incompatible with agent protocol "${PROTOCOL_VERSION}".`;
						const error = new AgentConnectionError(AGENT_EXIT.protocolMismatch, message, true);
						fail(error);
						this.handleFatal(AGENT_EXIT.protocolMismatch, message);
						this.dropSocket(socket, "protocol_mismatch");
						return;
					}
					welcomed = true;
					this.socketConnected = true;
					this.config.onStatus?.(true);
					this.attempt = 0;
					this.lastInboundAt = this.now();
					this.lastHeartbeatAt = this.now();
					this.startKeepalive(socket);
					settle();
					this.logger.info("connected to relay", { machineId: frame.machineId });
					resolve();
					return;
				}
				if (!welcomed) {
					this.logger.debug("ignoring pre-handshake frame from relay", { t: frame.t });
					return;
				}
				this.handleServerFrame(socket, frame);
			});

			socket.on("close", (code, reason) => {
				if (this.socket !== socket) return;
				this.cleanupSocket(socket);
				const reasonText = reasonToText(reason) || `socket_closed (${code})`;
				if (!welcomed) {
					const exitCode = fatalExitCodeForClose(code);
					const message = this.describeClose(code, reasonText);
					const error =
						exitCode !== undefined
							? new AgentConnectionError(exitCode, message, true)
							: new AgentConnectionError(AGENT_EXIT.unexpected, message);
					fail(error);
					if (exitCode !== undefined) this.handleFatal(exitCode, message);
					return;
				}
				this.handleLostConnection(code, reasonText);
			});

			socket.on("error", (error) => {
				if (this.socket !== socket) return;
				this.logger.warn("agent socket error", { err: messageOf(error) });
				// `ws` always follows an error with `close`; drop defensively in case it does not.
				if (socket.readyState === 3) this.cleanupSocket(socket);
			});
		});
	}
	/** Registers the single RPC handler invoked for `rpc` frames. */
	onRpc(handler: RpcHandler): void {
		this.rpcHandlers.clear();
		this.rpcHandlers.add(handler);
	}

	/** Registers a listener for `approval.response`, `question.response`, `bye` and `pong` frames. */
	onFrame(handler: FrameHandler): void {
		this.frameHandlers.add(handler);
	}

	/** Registers a listener invoked whenever an established connection is lost. */
	onDisconnect(handler: DisconnectHandler): void {
		this.disconnectHandlers.add(handler);
	}

	/** Registers a listener invoked once for a fatal outcome (revoked token / protocol mismatch). */
	onFatal(handler: FatalHandler): void {
		this.fatalHandlers.add(handler);
	}

	/** Sends a frame on the open socket; returns `false` when not connected. */
	send(frame: AgentToServerFrame): boolean {
		const socket = this.socket;
		if (!socket || !this.socketConnected || socket.readyState !== SOCKET_OPEN) return false;
		return this.sendFrame(socket, frame);
	}

	/** Connects and keeps the connection alive, reconnecting with backoff. Never throws. */
	start(): void {
		if (this.started) return;
		this.started = true;
		this.stopped = false;
		this.runConnectAttempt();
	}

	/** Closes the socket and stops reconnecting (the protocol has no agent `bye` frame). */
	async stop(): Promise<void> {
		this.stopped = true;
		this.socketConnected = false;
		const handshake = this.handshake;
		this.handshake = undefined;
		this.clearTimers();
		if (handshake && !handshake.settled) {
			handshake.settled = true;
			handshake.reject(
				new AgentConnectionError(AGENT_EXIT.unexpected, "Agent connection stopped."),
			);
		}
		const socket = this.socket;
		this.socket = undefined;
		if (socket) this.closeSocket(socket, 1000, "shutdown");
		this.started = false;
	}

	private pendingReject(error: Error): void {
		const handshake = this.handshake;
		this.handshake = undefined;
		if (handshake && !handshake.settled) {
			handshake.settled = true;
			handshake.reject(error);
		}
	}

	private runConnectAttempt(): void {
		if (this.stopped) return;
		this.connect().then(
			() => {
				// Connected; `attempt` was reset by the welcome handler.
			},
			(error: unknown) => {
				if (this.stopped) return;
				if (error instanceof AgentConnectionError && error.fatal) {
					this.handleFatal(error.exitCode, error.message);
					return;
				}
				this.logger.warn("connect attempt failed", { err: messageOf(error) });
				this.scheduleReconnect();
			},
		);
	}

	private wsUrl(): string {
		return `${normalizeWsBaseUrl(this.config.server)}/ws/agent`;
	}

	private buildHello(): AgentHello {
		const info = this.config.info();
		const name = this.config.name.trim().slice(0, 80) || "cline-remote-agent";
		const hello: AgentHello = {
			t: "hello",
			protocolVersion: PROTOCOL_VERSION,
			agentVersion: this.config.agentVersion ?? "0.0.0",
			name,
			hostname: osHostname(),
			platform: process.platform,
			arch: process.arch,
			workspaces: info.workspaces,
			hub: {
				healthy: info.healthy,
				...(info.hubUrl !== undefined ? { url: info.hubUrl } : {}),
				...(info.coreVersion !== undefined ? { coreVersion: info.coreVersion } : {}),
			},
		};
		if (info.clineVersion !== undefined) hello.clineVersion = info.clineVersion;
		return hello;
	}
	private sendFrame(socket: AgentSocketLike, frame: AgentToServerFrame): boolean {
		if (socket.readyState !== SOCKET_OPEN) return false;
		try {
			socket.send(JSON.stringify(frame));
			return true;
		} catch (error) {
			this.logger.warn("failed to send frame to relay", {
				frame: frame.t,
				err: messageOf(error),
			});
			return false;
		}
	}

	private handleServerFrame(socket: AgentSocketLike, frame: ServerToAgentFrame): void {
		switch (frame.t) {
			case "ping":
				this.sendFrame(socket, { t: "pong", ts: frame.ts });
				return;
			case "rpc":
				void this.handleRpc(socket, frame);
				return;
			case "approval.response":
			case "question.response":
			case "bye":
			case "pong":
				this.notifyFrameHandlers(frame);
				return;
			default:
				return;
		}
	}

	private notifyFrameHandlers(frame: ServerToAgentFrame): void {
		for (const handler of [...this.frameHandlers]) {
			try {
				handler(frame);
			} catch (error) {
				this.logger.error("agent frame handler failed", { err: messageOf(error) });
			}
		}
	}

	private async handleRpc(socket: AgentSocketLike, frame: RpcFrame): Promise<void> {
		let params: unknown;
		try {
			params = validateRpcParams(frame.method, frame.params);
		} catch (error) {
			this.sendRpcError(socket, frame.id, error);
			return;
		}
		const handler = [...this.rpcHandlers][0];
		if (!handler) {
			this.sendRpcError(
				socket,
				frame.id,
				new ProtocolError("unknown_method", `No handler registered for ${frame.method}.`),
			);
			return;
		}
		try {
			const result = await handler(frame.method, params);
			let validated: unknown;
			try {
				validated = validateRpcResult(frame.method, result);
			} catch (error) {
				this.sendRpcError(socket, frame.id, error);
				return;
			}
			this.sendFrame(socket, { t: "rpc.reply", id: frame.id, ok: true, result: validated });
		} catch (error) {
			this.sendRpcError(socket, frame.id, error);
		}
	}

	private sendRpcError(socket: AgentSocketLike, id: string, error: unknown): void {
		const protocolError =
			error instanceof ProtocolError ? error : new ProtocolError("rpc_failed", messageOf(error));
		this.logger.debug("rpc failed", { id, code: protocolError.code });
		this.sendFrame(socket, {
			t: "rpc.reply",
			id,
			ok: false,
			error: { code: protocolError.code, message: protocolError.message },
		});
	}
	private startKeepalive(socket: AgentSocketLike): void {
		this.stopKeepalive();
		const periodMs = Math.max(1, Math.min(this.heartbeatMs, this.livenessMs));
		this.keepaliveTimer = setInterval(() => {
			if (this.socket !== socket || socket.readyState !== SOCKET_OPEN) return;
			const now = this.now();
			if (now - this.lastInboundAt > this.livenessMs) {
				this.logger.warn("no frames from relay within the liveness window; reconnecting", {
					livenessMs: this.livenessMs,
				});
				socket.terminate();
				return;
			}
			if (now - this.lastHeartbeatAt >= this.heartbeatMs) {
				this.lastHeartbeatAt = now;
				this.sendFrame(socket, { t: "heartbeat", ts: now });
			}
		}, periodMs);
		this.keepaliveTimer.unref?.();
	}

	private stopKeepalive(): void {
		if (this.keepaliveTimer !== undefined) {
			clearInterval(this.keepaliveTimer);
			this.keepaliveTimer = undefined;
		}
	}

	private clearTimers(): void {
		this.stopKeepalive();
		if (this.reconnectTimer !== undefined) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = undefined;
		}
		if (this.handshakeTimer !== undefined) {
			clearTimeout(this.handshakeTimer);
			this.handshakeTimer = undefined;
		}
	}

	private cleanupSocket(socket: AgentSocketLike): void {
		if (this.socket !== socket) return;
		this.stopKeepalive();
		this.socket = undefined;
		this.socketConnected = false;
	}

	private closeSocket(socket: AgentSocketLike, code: number, reason: string): void {
		try {
			if (socket.readyState === SOCKET_OPEN || socket.readyState === 0) {
				socket.close(code, reason);
			} else if (socket.readyState !== 3) {
				socket.terminate();
			}
		} catch (error) {
			this.logger.debug("failed to close agent socket", { err: messageOf(error) });
		}
	}

	private dropSocket(socket: AgentSocketLike, reason: string): void {
		this.closeSocket(socket, 1000, reason);
		// Detach so the close event is treated as stale and cannot trigger a reconnect.
		if (this.socket === socket) {
			this.stopKeepalive();
			this.socket = undefined;
			this.socketConnected = false;
		}
	}

	private describeClose(code: number, reason: string): string {
		const exitCode = fatalExitCodeForClose(code);
		if (exitCode === AGENT_EXIT.tokenRevoked) {
			return `Pairing token was rejected or revoked (close ${code} ${reason}). Rotate the token in the server UI and restart the agent.`;
		}
		if (exitCode === AGENT_EXIT.protocolMismatch) {
			return `Relay rejected the protocol handshake (close ${code} ${reason}). Update the agent or server so both speak protocol ${PROTOCOL_VERSION}.`;
		}
		return `Connection closed before welcome (close ${code} ${reason}).`;
	}

	private handleLostConnection(code: number, reason: string): void {
		this.stopKeepalive();
		if (this.stopped) return;
		this.config.onStatus?.(false, code);
		const exitCode = fatalExitCodeForClose(code);
		if (exitCode !== undefined) {
			const message = this.describeClose(code, reason);
			this.logger.error(message);
			this.handleFatal(exitCode, message);
			return;
		}
		this.logger.warn("connection to relay lost", { code, reason });
		for (const handler of [...this.disconnectHandlers]) {
			try {
				handler(reason);
			} catch (error) {
				this.logger.error("disconnect handler failed", { err: messageOf(error) });
			}
		}
		this.scheduleReconnect();
	}

	private handleFatal(exitCode: number, message: string): void {
		if (this.fatalFailure) return;
		this.fatalFailure = { exitCode, message };
		this.stopped = true;
		this.socketConnected = false;
		this.clearTimers();
		this.pendingReject(new AgentConnectionError(exitCode, message, true));
		for (const handler of [...this.disconnectHandlers]) {
			try {
				handler(message);
			} catch (error) {
				this.logger.error("disconnect handler failed", { err: messageOf(error) });
			}
		}
		for (const handler of [...this.fatalHandlers]) {
			try {
				handler({ exitCode, message });
			} catch (error) {
				this.logger.error("fatal handler failed", { err: messageOf(error) });
			}
		}
	}

	private nextBackoffDelay(): number {
		const exponent = Math.min(this.attempt, 30);
		const base = Math.min(this.backoff.maxMs, this.backoff.minMs * 2 ** exponent);
		this.attempt += 1;
		// Jitter ±20% so a fleet of agents does not reconnect in lockstep.
		const jitter = 0.8 + this.random() * 0.4;
		return Math.max(0, Math.round(base * jitter));
	}

	private scheduleReconnect(): void {
		if (this.stopped || this.reconnectTimer !== undefined) return;
		const delayMs = this.nextBackoffDelay();
		this.logger.info("scheduling reconnect", { delayMs, attempt: this.attempt });
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined;
			this.runConnectAttempt();
		}, delayMs);
		this.reconnectTimer.unref?.();
	}
}
