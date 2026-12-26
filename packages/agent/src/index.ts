import { hostname as osHostname } from "node:os";
import {
	type AgentRpcMethod,
	type AgentRpcParams,
	type HubStatus,
	ProtocolError,
	type ServerToAgentFrame,
} from "@cline-remote/protocol";
import { ApprovalBroker } from "./approval-broker.js";
import { type AgentConfig, readAgentVersion } from "./config.js";
import { AgentConnectionClient, AgentConnectionError } from "./connection.js";
import { listDirectories } from "./directory-browse.js";
import { type AgentLogger, createAgentLogger } from "./logger.js";
import type { AgentRuntime } from "./runtime.js";

export * from "./approval-broker.js";
export * from "./config.js";
export * from "./connection.js";
export * from "./directory-browse.js";
export * from "./event-normalizer.js";
export * from "./external-session-watcher.js";
export type { ClineHubRuntimeOptions } from "./hub-runtime.js";
export * from "./logger.js";
export * from "./provider-defaults.js";
export * from "./runtime.js";
export * from "./session-input.js";
export * from "./slash-commands.js";
export * from "./transcript.js";
export * from "./workspace-access.js";
export * from "./workspace-files.js";

export interface RunAgentDeps {
	/** Runtime factory override (tests / fake agent); defaults to `ClineHubRuntime`. */
	createRuntime?: (config: AgentConfig) => Promise<AgentRuntime>;
	/** Aborting this signal shuts the agent down cleanly. */
	signal?: AbortSignal;
	/** How often the hub health probe runs (ms). Defaults to 15 s. */
	healthCheckIntervalMs?: number;
}

const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 15_000;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function createHubRuntime(config: AgentConfig, logger: AgentLogger): Promise<AgentRuntime> {
	// Loaded lazily so `@cline/core` (a large bundle) is only imported when a real hub is used.
	const { ClineHubRuntime } = await import("./hub-runtime.js");
	return ClineHubRuntime.create({
		workspaceRoot: config.workspaceRoot,
		workspaces: config.workspaces,
		dataDir: config.dataDir,
		hubOverride: config.hubOverride,
		spawnHub: config.spawnHub,
		displayName: config.name ?? osHostname(),
		logger,
	});
}

function hubStatusFromInfo(runtime: AgentRuntime): HubStatus {
	const info = runtime.info;
	const status: HubStatus = { healthy: info.healthy };
	if (info.hubUrl !== undefined) status.hubUrl = info.hubUrl;
	if (info.coreVersion !== undefined) status.coreVersion = info.coreVersion;
	if (info.clineVersion !== undefined) status.clineVersion = info.clineVersion;
	const [workspaceRoot] = info.workspaces;
	if (workspaceRoot !== undefined) status.workspaceRoot = workspaceRoot;
	return status;
}

/**
 * Builds the agent's RPC method table: every `AGENT_RPC` method maps onto an `AgentRuntime`
 * method, except `hub.status` and `approvals.pending`, which the agent shell answers itself.
 * `sessions.send` is a dispatch: it starts the turn in the background and acknowledges at once;
 * the turn outcome arrives as `session.event` frames (`turn.done` / `turn.error`).
 */
function createRpcHandler(
	runtime: AgentRuntime,
	broker: ApprovalBroker,
	logger: AgentLogger,
): (method: AgentRpcMethod, params: unknown) => Promise<unknown> {
	return async (method, params) => {
		switch (method) {
			case "hub.status": {
				const status = hubStatusFromInfo(runtime);
				if (runtime.healthCheck) {
					status.healthy = await runtime.healthCheck().catch(() => false);
				}
				return status;
			}
			case "approvals.pending":
				return { approvals: broker.pending() };
			case "sessions.list": {
				const p = params as AgentRpcParams<"sessions.list">;
				return { sessions: await runtime.listSessions(p.limit) };
			}
			case "sessions.get": {
				const p = params as AgentRpcParams<"sessions.get">;
				const session = await runtime.getSession(p.sessionId);
				return session !== undefined ? { session } : {};
			}
			case "sessions.messages": {
				const p = params as AgentRpcParams<"sessions.messages">;
				return { messages: await runtime.readMessages(p.sessionId) };
			}
			case "sessions.create": {
				const p = params as AgentRpcParams<"sessions.create">;
				return runtime.startSession(p, {
					notify: (text) => logger.info("session notice", { text }),
				});
			}
			case "sessions.send": {
				const p = params as AgentRpcParams<"sessions.send">;
				void runtime.sendMessage(p).catch((error) => {
					logger.warn("sessions.send failed", {
						sessionId: p.sessionId,
						err: errorMessage(error),
					});
				});
				return { accepted: true };
			}
			case "sessions.takeOver": {
				const p = params as AgentRpcParams<"sessions.takeOver">;
				await runtime.takeOverSession(p.sessionId);
				return { ok: true };
			}
			case "sessions.abort": {
				const p = params as AgentRpcParams<"sessions.abort">;
				await runtime.abort(p.sessionId);
				return { ok: true };
			}
			case "sessions.stop": {
				const p = params as AgentRpcParams<"sessions.stop">;
				await runtime.stopSession(p.sessionId);
				return { ok: true };
			}
			case "sessions.delete": {
				const p = params as AgentRpcParams<"sessions.delete">;
				return { deleted: await runtime.deleteSession(p.sessionId) };
			}
			case "sessions.updateMetadata": {
				const p = params as AgentRpcParams<"sessions.updateMetadata">;
				await runtime.updateSessionMetadata(p.sessionId, p.metadata);
				return { ok: true };
			}
			case "providers.catalog":
				return runtime.providerCatalog();
			case "providers.models": {
				const p = params as AgentRpcParams<"providers.models">;
				return { models: await runtime.providerModels(p.providerId) };
			}
			case "workspace.files": {
				const p = params as AgentRpcParams<"workspace.files">;
				return { files: await runtime.listWorkspaceFiles(p) };
			}
			case "workspace.commands": {
				const p = params as AgentRpcParams<"workspace.commands">;
				return { commands: await runtime.listWorkspaceCommands(p) };
			}
			case "workspace.dirs": {
				// Directory browsing is a plain filesystem operation on the agent machine (no hub
				// dependency), so the shell answers it directly.
				const p = params as AgentRpcParams<"workspace.dirs">;
				return listDirectories(p.path, { workspaces: runtime.info.workspaces });
			}
			default:
				throw new ProtocolError("unknown_method", `Unsupported RPC method: ${String(method)}`);
		}
	};
}

/**
 * Composition root: creates the runtime, wires the approval broker, the event stream and the
 * outbound relay connection, then runs until the signal aborts, the relay says `bye`, or a fatal
 * connection outcome (revoked token / protocol mismatch) occurs.
 */
export async function runAgent(config: AgentConfig, deps: RunAgentDeps = {}): Promise<void> {
	if (deps.signal?.aborted) return;
	const logger = createAgentLogger(config.logLevel);
	if (config.insecure) {
		logger.warn("TLS certificate verification disabled (--insecure); use only for development.");
	}

	const runtime = await (deps.createRuntime
		? deps.createRuntime(config)
		: createHubRuntime(config, logger));
	logger.info("agent runtime ready", {
		workspaceRoot: config.workspaceRoot,
		hubHealthy: runtime.info.healthy,
	});

	let connectionRef: AgentConnectionClient | undefined;
	const broker = new ApprovalBroker((frame) => void connectionRef?.send(frame), {
		timeoutMs: config.approvalTimeoutMs,
		isConnected: () => connectionRef?.connected ?? false,
	});
	const connection = new AgentConnectionClient({
		server: config.server,
		token: config.token,
		insecure: config.insecure,
		logger,
		name: config.name ?? osHostname(),
		info: () => runtime.info,
		agentVersion: readAgentVersion(),
		backoff: config.reconnect,
	});
	connectionRef = connection;

	const seqBySession = new Map<string, number>();
	const nextSeq = (sessionId: string): number => {
		const seq = (seqBySession.get(sessionId) ?? 0) + 1;
		seqBySession.set(sessionId, seq);
		return seq;
	};

	runtime.setApprovalHandler((request) => broker.request(request));
	const unsubscribe = runtime.subscribe((event) => {
		connection.send({
			t: "session.event",
			sessionId: event.sessionId,
			seq: nextSeq(event.sessionId),
			event: event.event,
		});
	});

	let shutdown: (reason: string) => Promise<void>;

	connection.onRpc(createRpcHandler(runtime, broker, logger));
	connection.onFrame((frame: ServerToAgentFrame) => {
		switch (frame.t) {
			case "approval.response":
				if (!broker.resolve(frame.approvalId, frame.approved, frame.reason)) {
					logger.debug("approval response for unknown approval", {
						approvalId: frame.approvalId,
					});
				}
				break;
			case "bye":
				logger.info("relay requested disconnect", { reason: frame.reason });
				void shutdown("relay_bye");
				break;
			default:
				break;
		}
	});
	connection.onDisconnect(() => {
		broker.cancelAll("Agent disconnected from relay.");
	});

	let fatalFailure: { exitCode: number; message: string } | undefined;
	let resolveDone!: () => void;
	const done = new Promise<void>((resolve) => {
		resolveDone = resolve;
	});

	let shutdownPromise: Promise<void> | undefined;
	let healthTimer: NodeJS.Timeout | undefined;
	shutdown = (reason: string): Promise<void> => {
		if (shutdownPromise) return shutdownPromise;
		shutdownPromise = (async () => {
			logger.info("shutting down agent", { reason });
			if (healthTimer) clearInterval(healthTimer);
			try {
				await connection.stop();
			} catch (error) {
				logger.debug("connection stop failed", { err: errorMessage(error) });
			}
			broker.cancelAll("Agent shutting down.");
			unsubscribe();
			try {
				await runtime.dispose();
			} catch (error) {
				logger.warn("runtime dispose failed", { err: errorMessage(error) });
			}
			resolveDone();
		})();
		return shutdownPromise;
	};

	connection.onFatal((failure) => {
		fatalFailure = failure;
		logger.error("fatal connection failure", {
			exitCode: failure.exitCode,
			reason: failure.message,
		});
		broker.cancelAll("Agent disconnected from relay.");
		void shutdown("fatal");
	});

	const onAbort = (): void => {
		void shutdown("aborted");
	};
	deps.signal?.addEventListener("abort", onAbort, { once: true });
	try {
		await runtime.connect();
	} catch (error) {
		deps.signal?.removeEventListener("abort", onAbort);
		unsubscribe();
		broker.cancelAll("Agent shutting down.");
		await runtime.dispose().catch(() => undefined);
		throw error;
	}

	connection.start();
	// Poll the hub and report transitions to the relay so the UI can show a hub-unhealthy banner.
	const healthCheck = runtime.healthCheck?.bind(runtime);
	if (healthCheck) {
		let hubHealthy = runtime.info.healthy;
		healthTimer = setInterval(() => {
			void healthCheck()
				.then((healthy) => {
					if (healthy === hubHealthy) return;
					hubHealthy = healthy;
					logger.warn("hub health changed", { hubHealthy: healthy });
					connection.send({ t: "status", hubHealthy: healthy });
				})
				.catch(() => undefined);
		}, deps.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL_MS);
		healthTimer.unref?.();
	}
	try {
		await done;
	} finally {
		deps.signal?.removeEventListener("abort", onAbort);
	}

	if (fatalFailure) {
		throw new AgentConnectionError(fatalFailure.exitCode, fatalFailure.message, true);
	}
}
