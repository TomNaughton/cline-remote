import { randomUUID } from "node:crypto";
import {
	type AuthUser,
	PROTOCOL_VERSION,
	parseBrowserFrame,
	type ServerToBrowserFrame,
	WS_CLOSE,
} from "@cline-remote/protocol";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import WebSocket from "ws";
import { parseCookies, SESSION_COOKIE, verifySessionCookie } from "../auth/session.js";
import type { ServerConfig } from "../config.js";
import type { UsersRepo } from "../db/users-repo.js";
import type { Logger } from "../log.js";
import type { MachineRegistry } from "../machines/machine-registry.js";
import { type BrowserClient, isSubscribed, type Relay } from "../relay/relay.js";

const DEFAULT_PING_INTERVAL_MS = 25_000;
const DEFAULT_LIVENESS_TIMEOUT_MS = 70_000;
const MAX_CONSECUTIVE_INVALID_FRAMES = 2;
const INVALID_FRAME_CLOSE_CODE = WS_CLOSE.protocol_mismatch;

export interface BrowserWsOptions {
	now?: () => number;
	/** Server → browser WebSocket protocol-level `ping` cadence. */
	pingIntervalMs?: number;
	/** Silence (no inbound frame and no pong) beyond this window terminates the connection. */
	livenessTimeoutMs?: number;
}

export interface BrowserWsDeps {
	config: ServerConfig;
	registry: MachineRegistry;
	relay: Relay;
	users: UsersRepo;
	logger: Logger;
	options?: BrowserWsOptions;
}

/** Concrete {@link BrowserClient} backed by a `ws` socket. */
class SocketBrowserClient implements BrowserClient {
	readonly subscriptions = new Set<string>();
	alive = true;

	constructor(
		readonly id: string,
		readonly user: AuthUser,
		readonly socket: WebSocket,
		private readonly logger: Logger,
	) {}

	subscribed(machineId: string, sessionId?: string): boolean {
		return isSubscribed(this.subscriptions, machineId, sessionId);
	}

	send(frame: ServerToBrowserFrame): void {
		if (this.socket.readyState !== WebSocket.OPEN) return;
		try {
			this.socket.send(JSON.stringify(frame));
		} catch (error) {
			this.logger.debug({ err: error, clientId: this.id }, "failed to send browser frame");
		}
	}
}

function rawDataToText(data: WebSocket.RawData): string {
	if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
	if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
	return data.toString("utf8");
}

function readSession(request: FastifyRequest, secret: string) {
	const cookies = parseCookies(request.headers.cookie);
	return verifySessionCookie(cookies[SESSION_COOKIE], secret);
}

/**
 * `/ws/browser` — authenticated browser channel.
 *
 * The upgrade requires a valid `cr_session` cookie (HTTP 401 before upgrade otherwise). After
 * upgrade the client receives `welcome` + the current `machines` list and then drives subscribe /
 * command / approval frames, which are handed to the {@link Relay}.
 */
export function createBrowserWsRoutes(deps: BrowserWsDeps): FastifyPluginAsync {
	const { config, registry, relay, users, logger } = deps;
	const options = deps.options ?? {};
	const now = options.now ?? Date.now;
	const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
	const livenessTimeoutMs = options.livenessTimeoutMs ?? DEFAULT_LIVENESS_TIMEOUT_MS;

	return async (app) => {
		app.get(
			"/ws/browser",
			{
				websocket: true,
				preValidation: async (request, reply) => {
					const session = readSession(request, config.sessionSecret);
					const user = session ? users.findById(session.sub) : undefined;
					if (!session || !user || user.disabled) {
						return reply.code(401).send({
							error: "unauthorized",
							message: "Authentication required.",
						});
					}
				},
			},
			(socket, request) => {
				const session = readSession(request, config.sessionSecret);
				const user = session ? users.findById(session.sub) : undefined;
				if (!session || !user || user.disabled) {
					socket.close(WS_CLOSE.unauthorized, "unauthorized");
					return;
				}

				const authUser: AuthUser = { id: user.id, username: user.username, role: user.role };
				const client = new SocketBrowserClient(`b_${randomUUID()}`, authUser, socket, logger);
				client.send({
					t: "welcome",
					protocolVersion: PROTOCOL_VERSION,
					user: authUser,
					epoch: relay.epoch,
				});
				client.send({ t: "machines", machines: registry.listViews() });
				relay.addBrowser(client);

				let lastActivity = now();
				let invalidStreak = 0;

				const registerInvalid = (message: string): void => {
					invalidStreak += 1;
					client.send({ t: "error", code: "invalid_frame", message });
					if (invalidStreak >= MAX_CONSECUTIVE_INVALID_FRAMES) {
						socket.close(INVALID_FRAME_CLOSE_CODE, "invalid_frame");
					}
				};

				socket.on("message", (data) => {
					lastActivity = now();
					client.alive = true;
					let raw: unknown;
					try {
						raw = JSON.parse(rawDataToText(data));
					} catch {
						registerInvalid("Frame is not valid JSON.");
						return;
					}
					let frame: ReturnType<typeof parseBrowserFrame>;
					try {
						frame = parseBrowserFrame(raw);
					} catch (error) {
						registerInvalid(error instanceof Error ? error.message : "Invalid frame.");
						return;
					}
					invalidStreak = 0;
					void relay.handleBrowserFrame(client, frame).catch((error: unknown) => {
						logger.error({ err: error, clientId: client.id }, "browser frame handler failed");
					});
				});

				socket.on("pong", () => {
					lastActivity = now();
					client.alive = true;
				});
				socket.on("error", (error) => {
					logger.debug({ err: error, clientId: client.id }, "browser socket error");
				});

				const pingTimer = setInterval(() => {
					if (now() - lastActivity >= livenessTimeoutMs) {
						logger.warn(
							{ clientId: client.id, livenessTimeoutMs },
							"browser liveness timeout; terminating connection",
						);
						clearInterval(pingTimer);
						socket.terminate();
						return;
					}
					if (socket.readyState === WebSocket.OPEN) socket.ping();
				}, pingIntervalMs);
				pingTimer.unref?.();

				socket.on("close", (code, reason) => {
					clearInterval(pingTimer);
					relay.removeBrowser(client);
					logger.debug(
						{
							clientId: client.id,
							userId: client.user.username,
							code,
							reason: reason.toString(),
						},
						"browser socket closed",
					);
				});
			},
		);
	};
}
