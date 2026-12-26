import {
	type AgentHello,
	type AgentToServerFrame,
	isProtocolCompatible,
	PROTOCOL_VERSION,
	parseAgentFrame,
	WS_CLOSE,
} from "@cline-remote/protocol";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type WebSocket from "ws";
import { hashToken } from "../auth/token.js";
import type { AuditRepo } from "../db/audit-repo.js";
import type { MachineRecord, MachinesRepo } from "../db/machines-repo.js";
import type { Logger } from "../log.js";
import { AgentConnection } from "../machines/agent-connection.js";
import type { MachineRegistry } from "../machines/machine-registry.js";

const DEFAULT_HELLO_TIMEOUT_MS = 10_000;
const DEFAULT_PING_INTERVAL_MS = 20_000;
const DEFAULT_LIVENESS_TIMEOUT_MS = 60_000;

/** Pairing tokens are `crp_` + base64url (see `auth/token.ts`); anything else is malformed. */
const PAIRING_TOKEN_FORMAT = /^crp_[A-Za-z0-9_-]+$/;

export interface AgentWsOptions {
	now?: () => number;
	/** How long an upgraded socket has to send its `hello` frame. */
	helloTimeoutMs?: number;
	/** Server → agent `ping` cadence. */
	pingIntervalMs?: number;
	/** Silence (no inbound frame) beyond this window terminates the connection. */
	livenessTimeoutMs?: number;
	/** Relay hooks wired in step 05. Non-heartbeat/status/pong/rpc.reply frames land here. */
	onAgentFrame?: (machineId: string, frame: AgentToServerFrame) => void;
	/** Called once a new agent connection has completed its `hello` handshake. */
	onAgentConnected?: (machineId: string) => void;
	onAgentClosed?: (machineId: string, reason: string) => void;
}

export interface AgentWsDeps {
	machines: MachinesRepo;
	registry: MachineRegistry;
	audit: AuditRepo;
	logger: Logger;
	options?: AgentWsOptions;
}

type UpgradeRequest = Pick<FastifyRequest, "headers" | "query">;

/**
 * Extracts the pairing token from an upgrade request. `Authorization: Bearer <token>` wins over
 * the `?token=` query convenience (used by `npx cline-remote-agent … --token`).
 * Returns `undefined` when the header is present but malformed, or no credential is supplied.
 */
export function extractAgentToken(request: UpgradeRequest): string | undefined {
	const authorization = request.headers.authorization;
	if (typeof authorization === "string") {
		const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
		return match?.[1];
	}
	const query = request.query as Record<string, unknown> | undefined;
	const fromQuery = query?.token;
	if (typeof fromQuery === "string" && fromQuery.length > 0) return fromQuery;
	return undefined;
}

function rawDataToText(data: WebSocket.RawData): string {
	if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
	if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
	return data.toString("utf8");
}

/**
 * `/ws/agent` — agent channel plugin.
 *
 * Upgrade requires a pairing token (HTTP 401 before upgrade otherwise). After upgrade the socket
 * must send `hello` within 10 s; the machine is then attached to the registry, receives
 * `welcome`, and stays alive via heartbeats/pings until closed, replaced or timed out.
 */
export function createAgentWsRoutes(deps: AgentWsDeps): FastifyPluginAsync {
	const { machines, registry, audit, logger } = deps;
	const options = deps.options ?? {};
	const now = options.now ?? Date.now;
	const helloTimeoutMs = options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS;
	const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
	const livenessTimeoutMs = options.livenessTimeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS;

	const startAgentSession = (
		socket: WebSocket,
		machine: MachineRecord,
		hello: AgentHello,
	): void => {
		machines.updateAgentInfo(machine.id, {
			hostname: hello.hostname,
			platform: hello.platform,
			arch: hello.arch,
			agentVersion: hello.agentVersion,
			clineVersion: hello.clineVersion,
			workspacesJson: JSON.stringify(hello.workspaces),
			hubUrl: hello.hub.url,
			hubHealthy: hello.hub.healthy,
			lastSeenAt: now(),
		});

		const conn = new AgentConnection(machine.id, socket, logger, now, { audit });

		registry.attach(conn, machine);
		options.onAgentConnected?.(machine.id);
		conn.sendFrame({
			t: "welcome",
			protocolVersion: PROTOCOL_VERSION,
			machineId: machine.id,
			serverTime: now(),
		});

		let pingTimer: NodeJS.Timeout | undefined;
		const stopPing = (): void => {
			if (pingTimer !== undefined) {
				clearInterval(pingTimer);
				pingTimer = undefined;
			}
		};

		conn.onFrame((frame) => {
			switch (frame.t) {
				case "heartbeat":
					machines.touch(machine.id, now());
					conn.sendFrame({ t: "pong", ts: frame.ts });
					return;
				case "status":
					machines.updateAgentInfo(machine.id, {
						hubHealthy: frame.hubHealthy,
						clineVersion: frame.clineVersion,
						lastSeenAt: now(),
					});
					registry.notifyChanged();
					return;
				case "pong":
					// Liveness is tracked via conn.lastActivityAt on every inbound frame.
					return;
				default:
					logger.debug({ machineId: machine.id, frame: frame.t }, "agent frame");
					options.onAgentFrame?.(machine.id, frame);
			}
		});

		conn.onClose((reason) => {
			stopPing();
			logger.info({ machineId: machine.id, reason }, "agent channel closed");
			options.onAgentClosed?.(machine.id, reason);
		});

		pingTimer = setInterval(() => {
			if (!conn.isOpen) return;
			if (now() - conn.lastActivityAt >= livenessTimeoutMs) {
				logger.warn(
					{ machineId: machine.id, livenessTimeoutMs },
					"agent liveness timeout; terminating connection",
				);
				audit.append({ actor: "system", machineId: machine.id, action: "machine.timeout" });
				stopPing();
				socket.terminate();
				return;
			}
			conn.sendPing(now());
		}, pingIntervalMs);
		pingTimer.unref();
	};

	return async (app) => {
		app.get(
			"/ws/agent",
			{
				websocket: true,
				preValidation: async (request, reply) => {
					const token = extractAgentToken(request);
					if (token === undefined || !PAIRING_TOKEN_FORMAT.test(token)) {
						return reply.code(401).send({
							error: "unauthorized",
							message: "Missing or invalid agent pairing token.",
						});
					}
				},
			},
			(socket, request) => {
				const token = extractAgentToken(request);
				if (token === undefined) {
					socket.close(WS_CLOSE.unauthorized, "unauthorized");
					return;
				}
				const machine = machines.findByTokenHash(hashToken(token));
				if (!machine || machine.revokedAt !== undefined) {
					logger.warn({ machineId: machine?.id }, "agent rejected: unknown or revoked token");
					socket.close(WS_CLOSE.revoked, "revoked");
					return;
				}

				let settled = false;
				let helloTimer: NodeJS.Timeout | undefined;

				const cleanupEarly = (): void => {
					if (helloTimer !== undefined) clearTimeout(helloTimer);
					helloTimer = undefined;
					socket.off("message", onFirstMessage);
					socket.off("close", onEarlyClose);
				};

				const onEarlyClose = (): void => {
					if (settled) return;
					settled = true;
					cleanupEarly();
					logger.debug({ machineId: machine.id }, "agent closed before hello");
				};

				// Kept attached after the handshake so a late socket error never goes unhandled.
				socket.on("error", () => {
					if (settled) return;
					settled = true;
					cleanupEarly();
					logger.debug({ machineId: machine.id }, "agent socket error before hello");
				});

				const closeWithCode = (reason: string): void => {
					socket.close(WS_CLOSE.protocol_mismatch, reason);
				};

				const onFirstMessage = (data: WebSocket.RawData): void => {
					if (settled) return;
					settled = true;
					cleanupEarly();

					let raw: unknown;
					try {
						raw = JSON.parse(rawDataToText(data));
					} catch {
						closeWithCode("invalid_frame");
						return;
					}
					if (typeof raw !== "object" || raw === null || (raw as { t?: unknown }).t !== "hello") {
						closeWithCode("expected_hello");
						return;
					}
					let hello: AgentHello;
					try {
						const parsed = parseAgentFrame(raw);
						if (parsed.t !== "hello") {
							closeWithCode("expected_hello");
							return;
						}
						hello = parsed;
					} catch (error) {
						logger.warn({ err: error, machineId: machine.id }, "agent sent an invalid hello");
						closeWithCode("invalid_frame");
						return;
					}
					if (!isProtocolCompatible(hello.protocolVersion)) {
						logger.warn(
							{
								machineId: machine.id,
								agentProtocolVersion: hello.protocolVersion,
								serverProtocolVersion: PROTOCOL_VERSION,
							},
							"agent protocol mismatch",
						);
						closeWithCode("protocol_mismatch");
						return;
					}
					startAgentSession(socket, machine, hello);
				};

				socket.on("message", onFirstMessage);
				socket.on("close", onEarlyClose);
				helloTimer = setTimeout(() => {
					if (settled) return;
					settled = true;
					cleanupEarly();
					logger.warn({ machineId: machine.id }, "agent hello timed out");
					closeWithCode("hello_timeout");
				}, helloTimeoutMs);
			},
		);
	};
}
