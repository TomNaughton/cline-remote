import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type BrowserToServerFrame,
	parseServerToBrowserFrame,
	type ServerToBrowserFrame,
} from "@cline-remote/protocol";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import type { ServerConfig } from "../src/config.js";
import type { Database } from "../src/db/database.js";
import { openDatabase } from "../src/db/database.js";
import { createLogger, type Logger } from "../src/log.js";
import type { MachineRegistry } from "../src/machines/machine-registry.js";
import type { Relay } from "../src/relay/relay.js";
import { buildServer } from "../src/server.js";
import type { AgentWsOptions } from "../src/ws/agent-ws.js";
import type { BrowserWsOptions } from "../src/ws/browser-ws.js";

export const TEST_ADMIN_PASSWORD = "test-admin-password";
export const TEST_SESSION_SECRET = "test-session-secret-0123456789abcdef";

export interface TestServerOptions {
	config?: Partial<ServerConfig>;
	logger?: Logger;
	/** Agent channel options (tests shorten the hello/liveness timers). */
	agentWs?: AgentWsOptions;
	/** Browser channel options (tests shorten the ping/liveness timers). */
	browserWs?: BrowserWsOptions;
}

export interface TestServer {
	url: string;
	app: FastifyInstance;
	config: ServerConfig;
	db: Database;
	registry: MachineRegistry;
	relay: Relay;
	close(): Promise<void>;
}

/** Base config for tests: silent logging, in-memory DB and a non-existent web dist (placeholder SPA). */
export function createTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
	return {
		port: 0,
		host: "127.0.0.1",
		dataDir: join(tmpdir(), "cline-remote-test-data"),
		adminPassword: TEST_ADMIN_PASSWORD,
		adminPasswordGenerated: false,
		sessionSecret: TEST_SESSION_SECRET,
		cookieSecure: false,
		trustProxy: false,
		approvalTimeoutMs: 600_000,
		logLevel: "silent",
		webDistDir: join(tmpdir(), "cline-remote-test-missing-web-dist"),
		...overrides,
	};
}

/** Boots a real Fastify server on an ephemeral port with a `:memory:` database. */
export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
	const logger = options.logger ?? createLogger("silent");
	const db = openDatabase(":memory:");
	const config = createTestConfig(options.config);
	const built = await buildServer(config, {
		logger,
		db,
		agentWs: options.agentWs,
		browserWs: options.browserWs,
	});
	await built.app.listen({ port: 0, host: "127.0.0.1" });
	const address = built.app.server.address();
	if (address === null || typeof address === "string") {
		await built.close();
		throw new Error("Test server did not bind to a TCP port");
	}
	const url = `http://127.0.0.1:${address.port}`;
	return {
		url,
		app: built.app,
		config,
		db,
		registry: built.registry,
		relay: built.relay,
		close: built.close,
	};
}

/** Logs in over HTTP and returns the `cr_session=…` cookie pair (first `Set-Cookie` segment). */
export async function login(
	baseUrl: string,
	password: string = TEST_ADMIN_PASSWORD,
	username: string = "admin",
): Promise<{ cookie: string; response: Response }> {
	const response = await fetch(`${baseUrl}/api/auth/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ username, password }),
	});
	const setCookie = response.headers.get("set-cookie") ?? "";
	const cookie = setCookie.split(";")[0] ?? "";
	return { cookie, response };
}

export interface CreateUserOptions {
	username: string;
	password: string;
	role: "admin" | "operator" | "viewer";
}

/** Creates a user via the admin API, then logs in as that user and returns its cookie. */
export async function createUserAndLogin(
	baseUrl: string,
	adminCookie: string,
	options: CreateUserOptions,
): Promise<{ id: string; cookie: string }> {
	const response = await fetch(`${baseUrl}/api/users`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie: adminCookie },
		body: JSON.stringify(options),
	});
	if (response.status !== 200) {
		throw new Error(`create user failed with status ${response.status}`);
	}
	const body = (await response.json()) as { user: { id: string } };
	const { cookie } = await login(baseUrl, options.password, options.username);
	return { id: body.user.id, cookie };
}

export interface PairingResponse {
	machineId: string;
	name: string;
	token: string;
	connectCommand: string;
	connectDockerCommand: string;
}

/** Creates a pairing token via the authenticated HTTP API. */
export async function createPairingToken(
	baseUrl: string,
	cookie: string,
	name = "test-box",
): Promise<PairingResponse> {
	const response = await fetch(`${baseUrl}/api/machines/pairing-token`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie },
		body: JSON.stringify({ name }),
	});
	if (response.status !== 200) {
		throw new Error(`pairing-token request failed with status ${response.status}`);
	}
	return (await response.json()) as PairingResponse;
}

type BrowserFrameType = ServerToBrowserFrame["t"];
type BrowserFrameOf<T extends BrowserFrameType> = Extract<ServerToBrowserFrame, { t: T }>;

interface BrowserWaiter {
	match: (frame: ServerToBrowserFrame) => boolean;
	label: string;
	resolve: (frame: ServerToBrowserFrame) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
}

/** Minimal browser-side test double for `/ws/browser`: buffers frames, awaits specific types. */
export class TestBrowserClient {
	readonly socket: WebSocket;
	readonly closed: Promise<{ code: number; reason: string }>;
	private readonly frames: ServerToBrowserFrame[] = [];
	private readonly waiters: BrowserWaiter[] = [];

	constructor(baseUrl: string, cookie: string | null, options: { autoPong?: boolean } = {}) {
		const wsUrl = `${baseUrl.replace(/^http:/, "ws:")}/ws/browser`;
		const headers: Record<string, string> = {};
		if (cookie !== null) headers.cookie = cookie;
		this.socket = new WebSocket(wsUrl, {
			headers,
			...(options.autoPong !== undefined ? { autoPong: options.autoPong } : {}),
		});
		// Failures are asserted through `closed`/`waitOpen`, so swallow the unhandled error event.
		this.socket.on("error", () => {});
		this.socket.on("message", (data) => {
			let frame: ServerToBrowserFrame;
			try {
				frame = parseServerToBrowserFrame(JSON.parse(data.toString()));
			} catch {
				return;
			}
			const index = this.waiters.findIndex((waiter) => waiter.match(frame));
			if (index >= 0) {
				const [waiter] = this.waiters.splice(index, 1);
				if (waiter) {
					clearTimeout(waiter.timer);
					waiter.resolve(frame);
				}
				return;
			}
			this.frames.push(frame);
		});
		this.closed = new Promise((resolve) => {
			this.socket.on("close", (code, reason) => {
				for (const waiter of this.waiters.splice(0)) {
					clearTimeout(waiter.timer);
					waiter.reject(new Error(`socket closed (${code}) before ${waiter.label}`));
				}
				resolve({ code, reason: reason.toString() });
			});
		});
	}

	waitOpen(): Promise<void> {
		if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			this.socket.once("open", () => resolve());
			this.socket.once("error", (error) => reject(error));
			this.socket.once("close", () => reject(new Error("socket closed before open")));
		});
	}

	/** Resolves with the first buffered/incoming frame of `type` matching `predicate` (in order). */
	waitFor<T extends BrowserFrameType>(
		type: T,
		predicate?: (frame: BrowserFrameOf<T>) => boolean,
		timeoutMs = 4000,
	): Promise<BrowserFrameOf<T>> {
		const match = (frame: ServerToBrowserFrame): boolean =>
			frame.t === type && (predicate === undefined || predicate(frame as BrowserFrameOf<T>));
		const existing = this.frames.findIndex(match);
		if (existing >= 0) {
			const [frame] = this.frames.splice(existing, 1);
			return Promise.resolve(frame as BrowserFrameOf<T>);
		}
		return new Promise((resolve, reject) => {
			const waiter: BrowserWaiter = {
				match,
				label: predicate ? `${type} (filtered)` : type,
				resolve: (frame) => resolve(frame as BrowserFrameOf<T>),
				reject,
				timer: setTimeout(() => {
					const index = this.waiters.indexOf(waiter);
					if (index >= 0) this.waiters.splice(index, 1);
					reject(new Error(`timed out waiting for ${type} frame`));
				}, timeoutMs),
			};
			this.waiters.push(waiter);
		});
	}

	send(frame: BrowserToServerFrame | Record<string, unknown>): void {
		this.socket.send(JSON.stringify(frame));
	}

	sendRaw(text: string): void {
		this.socket.send(text);
	}

	close(): void {
		this.socket.close();
	}

	terminate(): void {
		this.socket.terminate();
	}
}
