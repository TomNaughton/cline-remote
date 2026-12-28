import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ErrorCode, ProtocolError } from "@cline-remote/protocol";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, {
	type FastifyBaseLogger,
	type FastifyError,
	type FastifyInstance,
	type FastifyReply,
	type FastifyRequest,
} from "fastify";
import { bootstrapAdminUser } from "./auth/bootstrap.js";
import { requireAuth } from "./auth/require-auth.js";
import type { ServerConfig } from "./config.js";
import { AuditRepo } from "./db/audit-repo.js";
import { type Database, openDatabase } from "./db/database.js";
import { MachinesRepo } from "./db/machines-repo.js";
import { PushRepo } from "./db/push-repo.js";
import { UsersRepo } from "./db/users-repo.js";
import { createLogger, type Logger } from "./log.js";
import { MachineRegistry } from "./machines/machine-registry.js";
import { PushService } from "./push/push-service.js";
import { ensureVapidKeys } from "./push/vapid.js";
import { ApprovalStore } from "./relay/approval-store.js";
import { EventBuffer } from "./relay/event-buffer.js";
import { QuestionStore } from "./relay/question-store.js";
import { Relay } from "./relay/relay.js";
import { createAuthRoutes } from "./routes/auth-routes.js";
import { createHealthRoutes } from "./routes/health-routes.js";
import { createMachineRoutes } from "./routes/machine-routes.js";
import { createPushRoutes } from "./routes/push-routes.js";
import { createUserRoutes } from "./routes/user-routes.js";
import { type AgentWsOptions, createAgentWsRoutes } from "./ws/agent-ws.js";
import { type BrowserWsOptions, createBrowserWsRoutes } from "./ws/browser-ws.js";

export interface BuiltServer {
	app: FastifyInstance;
	close(): Promise<void>;
	registry: MachineRegistry;
	relay: Relay;
}

export interface BuildServerDeps {
	logger?: Logger;
	/** Injected database (tests use `openDatabase(":memory:")`); defaults to `<dataDir>/cline-remote.db`. */
	db?: Database;
	/** Agent channel tuning (tests shorten the liveness timers). */
	agentWs?: AgentWsOptions;
	/** Browser channel tuning (tests shorten the ping/liveness timers). */
	browserWs?: BrowserWsOptions;
}

const SESSION_SECRET_META_KEY = "session_secret";

const ERROR_CODE_STATUS: Record<ErrorCode, number> = {
	unauthorized: 401,
	forbidden: 403,
	rate_limited: 429,
	not_found: 404,
	machine_unknown: 404,
	approval_not_found: 404,
	machine_offline: 409,
	machine_replaced: 409,
	approval_expired: 409,
	already_exists: 409,
	not_a_git_repo: 400,
	invalid_name: 400,
	git_failed: 400,
	hub_unavailable: 409,
	internal: 500,
	protocol_mismatch: 400,
	rpc_timeout: 400,
	rpc_failed: 400,
	unknown_method: 400,
	invalid_params: 400,
	invalid_frame: 400,
};

const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob:",
	"font-src 'self' data:",
	"connect-src 'self' ws: wss:",
	"object-src 'none'",
	"base-uri 'self'",
	"frame-ancestors 'none'",
].join("; ");

const PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cline Remote</title>
</head>
<body>
<h1>Cline Remote</h1>
<p>The web UI has not been built yet.</p>
<p>Build it with <code>npm run build -w @cline-remote/web</code>, or run the Vite dev server with <code>npm run dev:web</code>.</p>
<p>Server status: <a href="/healthz">/healthz</a></p>
</body>
</html>
`;

function errorCodeForStatus(statusCode: number): string {
	switch (statusCode) {
		case 400:
			return "bad_request";
		case 401:
			return "unauthorized";
		case 403:
			return "forbidden";
		case 404:
			return "not_found";
		case 409:
			return "conflict";
		case 429:
			return "rate_limited";
		default:
			return "error";
	}
}

/**
 * Registers the SPA host: `@fastify/static` for built files (explicit routes, no wildcard),
 * a built-in placeholder page while `apps/web/dist` is missing, and the not-found handler that
 * serves `index.html` for extension-less `GET` paths (SPA deep links) and JSON 404s for
 * `/api/*`, `/ws/*` and file-like paths.
 */
async function registerStaticHost(
	app: FastifyInstance,
	config: ServerConfig,
	logger: Logger,
): Promise<void> {
	const webDistDir = config.webDistDir;
	const indexPath = join(webDistDir, "index.html");
	const hasWebDist = existsSync(indexPath);

	if (hasWebDist) {
		await app.register(fastifyStatic, {
			root: webDistDir,
			wildcard: false,
			index: ["index.html"],
			cacheControl: false,
			setHeaders(res, filePath) {
				const normalized = filePath.split("\\").join("/");
				if (normalized.includes("/assets/")) {
					res.setHeader("cache-control", "public, max-age=31536000, immutable");
				} else {
					res.setHeader("cache-control", "no-cache");
				}
			},
		});
	} else {
		logger.warn({ webDistDir }, "web dist not found; serving placeholder page");
	}

	const readIndex = (): string | undefined => {
		if (!hasWebDist) return undefined;
		try {
			return readFileSync(indexPath, "utf8");
		} catch (error) {
			logger.error({ err: error, indexPath }, "failed to read index.html");
			return undefined;
		}
	};

	app.setNotFoundHandler((request, reply) => {
		const pathname = request.url.split("?")[0] ?? "/";
		const isApi = pathname === "/api" || pathname.startsWith("/api/");
		const isWs = pathname === "/ws" || pathname.startsWith("/ws/");
		const isReserved = isApi || isWs || pathname === "/healthz";
		const isGet = request.method === "GET" || request.method === "HEAD";

		const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
		const looksLikeFile = lastSegment.includes(".");

		if (isReserved || !isGet || looksLikeFile) {
			return reply
				.code(404)
				.send({ error: "not_found", message: `Route not found: ${request.method} ${pathname}` });
		}

		const html = readIndex() ?? PLACEHOLDER_HTML;
		reply.header("cache-control", "no-cache").type("text/html; charset=utf-8");
		return reply.code(200).send(request.method === "HEAD" ? "" : html);
	});
}

/**
 * Builds the Fastify application: plugins, error handling, auth/health routes, the
 * `requireAuth`-protected `/api/*` scope, static SPA host and security headers.
 */
export async function buildServer(
	config: ServerConfig,
	deps: BuildServerDeps = {},
): Promise<BuiltServer> {
	const logger = deps.logger ?? createLogger(config.logLevel);
	const db = deps.db ?? openDatabase(join(config.dataDir, "cline-remote.db"));

	// Resolve the cookie signing secret once, persisting a generated one so cookies survive restarts.
	if (config.sessionSecret.length === 0) {
		const stored = db.getMeta(SESSION_SECRET_META_KEY);
		if (stored !== undefined && stored.length > 0) {
			config.sessionSecret = stored;
		} else {
			config.sessionSecret = randomBytes(32).toString("base64url");
			db.setMeta(SESSION_SECRET_META_KEY, config.sessionSecret);
		}
	}

	const machinesRepo = new MachinesRepo(db);
	const auditRepo = new AuditRepo(db);
	const usersRepo = new UsersRepo(db);
	// Migration path: first boot with CLINE_REMOTE_ADMIN_PASSWORD creates the `admin` account.
	bootstrapAdminUser(usersRepo, config, logger);
	const registry = new MachineRegistry(machinesRepo, logger, auditRepo);

	// Web Push: persist the VAPID keypair (like the cookie secret) and fan approval/turn
	// events out to subscribed devices. Push failures never affect the browser relay.
	const vapidKeys = ensureVapidKeys(db);
	const pushRepo = new PushRepo(db);
	const pushService = new PushService({
		repo: pushRepo,
		keypair: vapidKeys,
		subject:
			config.publicUrl?.toLowerCase().startsWith("https://") === true
				? config.publicUrl
				: "mailto:admin@localhost",
		logger,
	});

	const relay = new Relay({
		registry,
		buffer: new EventBuffer(),
		approvals: new ApprovalStore(),
		questions: new QuestionStore(),
		audit: auditRepo,
		logger,
		approvalTimeoutMs: config.approvalTimeoutMs,
		push: (payload, options) => {
			void pushService
				.sendToAll(payload, options)
				.catch((error) => logger.warn({ err: error }, "push delivery failed"));
		},
	});

	const https = config.tls
		? { cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile) }
		: undefined;

	const app = Fastify({
		// Widen pino.Logger to FastifyBaseLogger so the instance uses Fastify's default type
		// parameters (`FastifyInstance`) and stays assignable across modules.
		loggerInstance: logger as FastifyBaseLogger,
		trustProxy: config.trustProxy,
		bodyLimit: 1024 * 1024,
		...(https ? { https } : {}),
	});

	/** Base URL shown in agent connect commands: the public URL when configured, else the listener. */
	const resolvePublicUrl = (): string => {
		const configured = config.publicUrl ?? "";
		if (configured.length > 0) return configured;
		const address = app.server.address();
		const port = address !== null && typeof address !== "string" ? address.port : config.port;
		return `http://localhost:${port}`;
	};

	app.addHook("onSend", async (_request, reply, payload) => {
		reply.header("x-content-type-options", "nosniff");
		reply.header("x-frame-options", "DENY");
		reply.header("referrer-policy", "no-referrer");
		reply.header("content-security-policy", CONTENT_SECURITY_POLICY);
		return payload;
	});

	app.setErrorHandler((error: unknown, request: FastifyRequest, reply: FastifyReply) => {
		if (error instanceof ProtocolError) {
			const status = ERROR_CODE_STATUS[error.code] ?? 400;
			if (status >= 500) {
				logger.error({ err: error, url: request.url }, "request failed");
				return reply.code(500).send({ error: "internal", message: "Internal server error." });
			}
			return reply.code(status).send({ error: error.code, message: error.message });
		}
		const fastifyError = error as Partial<FastifyError> | undefined;
		const statusCode = typeof fastifyError?.statusCode === "number" ? fastifyError.statusCode : 500;
		if (statusCode >= 400 && statusCode < 500) {
			return reply.code(statusCode).send({
				error: errorCodeForStatus(statusCode),
				message:
					typeof fastifyError?.message === "string" && fastifyError.message.length > 0
						? fastifyError.message
						: "Bad request.",
			});
		}
		logger.error({ err: error, url: request.url }, "unhandled error");
		return reply.code(500).send({ error: "internal", message: "Internal server error." });
	});

	await app.register(fastifyCookie);
	await app.register(fastifyWebsocket);
	await app.register(createAuthRoutes({ config, audit: auditRepo, users: usersRepo, logger }));
	await app.register(createHealthRoutes({ registry }));

	// Protected API scope: every `/api/*` route registered inside this plugin requires a session.
	await app.register(async (api) => {
		api.addHook("preHandler", requireAuth(config.sessionSecret, usersRepo));
		await api.register(
			createMachineRoutes({
				machines: machinesRepo,
				audit: auditRepo,
				registry,
				publicUrl: resolvePublicUrl,
			}),
		);
		await api.register(createPushRoutes({ repo: pushRepo, keypair: vapidKeys, audit: auditRepo }));
		await api.register(createUserRoutes({ users: usersRepo, audit: auditRepo }));
	});

	// Agent channel: pairing-token auth (not cookie auth), `/ws/agent`. Relay hooks forward
	// session events and approval lifecycle frames to subscribed browsers.
	await app.register(
		createAgentWsRoutes({
			machines: machinesRepo,
			registry,
			audit: auditRepo,
			logger,
			options: {
				...deps.agentWs,
				onAgentFrame: (machineId, frame) => {
					relay.handleAgentFrame(machineId, frame);
					deps.agentWs?.onAgentFrame?.(machineId, frame);
				},
				onAgentConnected: (machineId) => {
					relay.handleAgentConnected(machineId);
					deps.agentWs?.onAgentConnected?.(machineId);
				},
				onAgentClosed: (machineId, reason) => {
					relay.handleAgentClosed(machineId, reason);
					deps.agentWs?.onAgentClosed?.(machineId, reason);
				},
			},
		}),
	);

	// Browser channel: cookie auth, `/ws/browser`.
	await app.register(
		createBrowserWsRoutes({
			config,
			registry,
			relay,
			users: usersRepo,
			logger,
			options: deps.browserWs,
		}),
	);

	await registerStaticHost(app, config, logger);

	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		try {
			await app.close();
		} finally {
			db.close();
		}
	};

	return { app, close, registry, relay };
}
