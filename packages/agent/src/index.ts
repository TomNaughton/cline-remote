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
import { QuestionBroker } from "./question-broker.js";
import type { AgentRuntime } from "./runtime.js";

export * from "./approval-broker.js";
export * from "./config.js";
export * from "./connection.js";
export * from "./connectors.js";
export * from "./directory-browse.js";
export * from "./event-normalizer.js";
export * from "./external-session-watcher.js";
export type { ClineHubRuntimeOptions } from "./hub-runtime.js";
export * from "./local-models.js";
export * from "./logger.js";
export * from "./mcp.js";
export * from "./plugins.js";
export * from "./provider-defaults.js";
export * from "./providers.js";
export * from "./question-broker.js";
export * from "./runtime.js";
export * from "./schedules.js";
export * from "./session-input.js";
export * from "./settings-authoring.js";
export * from "./slash-commands.js";
export * from "./transcript.js";
export * from "./workspace-access.js";
export * from "./workspace-files.js";
export * from "./worktrees.js";

export interface RunAgentDeps {
	onStatus?: (connected: boolean, code?: number) => void;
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
 * method, except `hub.status`, `approvals.pending` and `questions.pending`, which the agent shell
 * answers itself. `sessions.send` is a dispatch: it starts the turn in the background and
 * acknowledges at once; the turn outcome arrives as `session.event` frames (`turn.done` /
 * `turn.error`).
 */
function createRpcHandler(
	runtime: AgentRuntime,
	broker: ApprovalBroker,
	questionBroker: QuestionBroker,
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
			case "questions.pending":
				return { questions: questionBroker.pending() };
			case "sessions.list": {
				const p = params as AgentRpcParams<"sessions.list">;
				return { sessions: await runtime.listSessions(p.limit) };
			}
			case "sessions.get": {
				const p = params as AgentRpcParams<"sessions.get">;
				const session = await runtime.getSession(p.sessionId);
				return session !== undefined ? { session } : {};
			}
			case "sessions.search": {
				const p = params as AgentRpcParams<"sessions.search">;
				return { hits: await runtime.searchSessions(p) };
			}
			case "sessions.messages": {
				const p = params as AgentRpcParams<"sessions.messages">;
				return { messages: await runtime.readMessages(p.sessionId) };
			}
			case "sessions.context": {
				const p = params as AgentRpcParams<"sessions.context">;
				return runtime.sessionContext(p.sessionId);
			}
			case "sessions.setCompaction": {
				const p = params as AgentRpcParams<"sessions.setCompaction">;
				await runtime.setCompaction(p.sessionId, {
					...(p.enabled !== undefined ? { enabled: p.enabled } : {}),
					...(p.strategy !== undefined ? { strategy: p.strategy } : {}),
				});
				return { ok: true };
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
			case "sessions.pendingPrompts": {
				const p = params as AgentRpcParams<"sessions.pendingPrompts">;
				return { prompts: await runtime.listPendingPrompts(p.sessionId) };
			}
			case "sessions.steerPendingPrompt": {
				const p = params as AgentRpcParams<"sessions.steerPendingPrompt">;
				return { prompts: await runtime.steerPendingPrompt(p.sessionId, p.promptId) };
			}
			case "sessions.updatePendingPrompt": {
				const p = params as AgentRpcParams<"sessions.updatePendingPrompt">;
				return {
					prompts: await runtime.updatePendingPrompt(p.sessionId, p.promptId, {
						...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
						...(p.mode !== undefined ? { mode: p.mode } : {}),
						...(p.delivery !== undefined ? { delivery: p.delivery } : {}),
					}),
				};
			}
			case "sessions.removePendingPrompt": {
				const p = params as AgentRpcParams<"sessions.removePendingPrompt">;
				return { prompts: await runtime.removePendingPrompt(p.sessionId, p.promptId) };
			}
			case "sessions.takeOver": {
				const p = params as AgentRpcParams<"sessions.takeOver">;
				await runtime.takeOverSession(p.sessionId);
				return { ok: true };
			}
			case "sessions.abort": {
				const p = params as AgentRpcParams<"sessions.abort">;
				questionBroker.cancelSession(p.sessionId);
				await runtime.abort(p.sessionId);
				return { ok: true };
			}
			case "sessions.stop": {
				const p = params as AgentRpcParams<"sessions.stop">;
				questionBroker.cancelSession(p.sessionId);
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
			case "sessions.fork": {
				const p = params as AgentRpcParams<"sessions.fork">;
				return runtime.forkSession(p.sessionId, p.upToMessageId);
			}
			case "sessions.update": {
				const p = params as AgentRpcParams<"sessions.update">;
				await runtime.updateSession(p.sessionId, {
					...(p.title !== undefined ? { title: p.title } : {}),
					...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
					...(p.metadata !== undefined ? { metadata: p.metadata } : {}),
				});
				return { ok: true };
			}
			case "sessions.compareCheckpoint": {
				const p = params as AgentRpcParams<"sessions.compareCheckpoint">;
				return runtime.compareCheckpoint(p.sessionId, p.runCount);
			}
			case "sessions.restoreCheckpoint": {
				const p = params as AgentRpcParams<"sessions.restoreCheckpoint">;
				return runtime.restoreCheckpoint(p.sessionId, p.runCount, p.restore);
			}
			case "providers.catalog":
				return runtime.providerCatalog();
			case "providers.models": {
				const p = params as AgentRpcParams<"providers.models">;
				return { models: await runtime.providerModels(p.providerId) };
			}
			case "providers.detail": {
				const p = params as AgentRpcParams<"providers.detail">;
				return { provider: await runtime.providerDetail(p.providerId) };
			}
			case "providers.saveSettings": {
				const p = params as AgentRpcParams<"providers.saveSettings">;
				return runtime.saveProviderSettings(p.providerId, p.settings);
			}
			case "providers.add": {
				const p = params as AgentRpcParams<"providers.add">;
				return runtime.addProvider(p.providerId);
			}
			case "providers.updateModels": {
				const p = params as AgentRpcParams<"providers.updateModels">;
				return runtime.updateProviderModels(p.providerId, p.models);
			}
			case "providers.recommended":
				return { recommended: await runtime.recommendedProviderModels() };
			case "account.current":
				return { account: await runtime.accountCurrent() };
			case "local.status": {
				const p = params as AgentRpcParams<"local.status">;
				return { status: await runtime.localModelsStatus(p.runtime) };
			}
			case "local.pull": {
				const p = params as AgentRpcParams<"local.pull">;
				return { progress: await runtime.startLocalModelPull(p.runtime, p.model) };
			}
			case "local.pullProgress": {
				const p = params as AgentRpcParams<"local.pullProgress">;
				return { progress: await runtime.localModelPullProgress(p.runtime, p.model) };
			}
			case "local.cancelPull": {
				const p = params as AgentRpcParams<"local.cancelPull">;
				return runtime.cancelLocalModelPull(p.runtime, p.model);
			}
			case "local.load": {
				const p = params as AgentRpcParams<"local.load">;
				return runtime.loadLocalModel(p.runtime, p.model, p.contextLength);
			}
			case "local.unload": {
				const p = params as AgentRpcParams<"local.unload">;
				return runtime.unloadLocalModel(p.runtime, p.model);
			}
			case "local.delete": {
				const p = params as AgentRpcParams<"local.delete">;
				return runtime.deleteLocalModel(p.runtime, p.model);
			}
			case "local.setServer": {
				const p = params as AgentRpcParams<"local.setServer">;
				return runtime.setLocalModelServer(p.runtime, p.serverUrl, p.apiKey);
			}
			case "workspace.files": {
				const p = params as AgentRpcParams<"workspace.files">;
				return { files: await runtime.listWorkspaceFiles(p) };
			}
			case "workspace.commands": {
				const p = params as AgentRpcParams<"workspace.commands">;
				return { commands: await runtime.listWorkspaceCommands(p) };
			}
			case "workspace.createWorktree": {
				const p = params as AgentRpcParams<"workspace.createWorktree">;
				return runtime.createWorktree(p);
			}
			case "workspace.removeWorktree": {
				const p = params as AgentRpcParams<"workspace.removeWorktree">;
				return runtime.removeWorktree(p);
			}
			case "settings.list": {
				const p = params as AgentRpcParams<"settings.list">;
				return { snapshot: await runtime.listSettings(p.workspaceRoot) };
			}
			case "settings.toggle": {
				const p = params as AgentRpcParams<"settings.toggle">;
				return runtime.toggleSetting(p);
			}
			case "settings.create": {
				const p = params as AgentRpcParams<"settings.create">;
				return runtime.createSetting(p);
			}
			case "plugins.list":
				return { plugins: await runtime.listPlugins() };
			case "plugins.reload": {
				const p = params as AgentRpcParams<"plugins.reload">;
				return { plugins: await runtime.reloadPlugins(p.name) };
			}
			case "plugins.commands": {
				const p = params as AgentRpcParams<"plugins.commands">;
				return runtime.pluginCommands(p.workspaceRoot, p.sessionId);
			}
			case "plugins.runCommand": {
				const p = params as AgentRpcParams<"plugins.runCommand">;
				return runtime.runPluginCommand(p);
			}
			case "mcp.list":
				return runtime.listMcpServers();
			case "mcp.upsert": {
				const p = params as AgentRpcParams<"mcp.upsert">;
				return { servers: await runtime.upsertMcpServer(p.server) };
			}
			case "mcp.setDisabled": {
				const p = params as AgentRpcParams<"mcp.setDisabled">;
				return { servers: await runtime.setMcpServerDisabled(p.name, p.disabled) };
			}
			case "mcp.delete": {
				const p = params as AgentRpcParams<"mcp.delete">;
				return { servers: await runtime.deleteMcpServer(p.name) };
			}
			case "mcp.inspect": {
				const p = params as AgentRpcParams<"mcp.inspect">;
				return { inspection: await runtime.inspectMcpServer(p.name) };
			}
			case "mcp.install": {
				const p = params as AgentRpcParams<"mcp.install">;
				return runtime.installMcpServer(p.args);
			}
			case "mcp.oauthStart": {
				const p = params as AgentRpcParams<"mcp.oauthStart">;
				return runtime.startMcpOAuth(p.name);
			}
			case "mcp.oauthNext": {
				const p = params as AgentRpcParams<"mcp.oauthNext">;
				return runtime.nextMcpOAuth(p.loginId);
			}
			case "mcp.oauthCancel": {
				const p = params as AgentRpcParams<"mcp.oauthCancel">;
				return runtime.cancelMcpOAuth(p.loginId);
			}
			case "connectors.channels":
				return { channels: await runtime.listConnectorChannels() };
			case "connectors.configure": {
				const p = params as AgentRpcParams<"connectors.configure">;
				return { channels: await runtime.configureConnector(p.channel, p.config) };
			}
			case "connectors.delete": {
				const p = params as AgentRpcParams<"connectors.delete">;
				return { channels: await runtime.deleteConnectorConfig(p.channel) };
			}
			case "connectors.start": {
				const p = params as AgentRpcParams<"connectors.start">;
				return runtime.startConnector(p.channel);
			}
			case "connectors.stop": {
				const p = params as AgentRpcParams<"connectors.stop">;
				return { channels: await runtime.stopConnector(p.channel) };
			}
			case "schedules.list": {
				const p = params as AgentRpcParams<"schedules.list">;
				return { schedules: await runtime.listSchedules(p.limit) };
			}
			case "schedules.get": {
				const p = params as AgentRpcParams<"schedules.get">;
				const schedule = await runtime.getSchedule(p.scheduleId);
				return schedule === undefined ? {} : { schedule };
			}
			case "schedules.create": {
				const p = params as AgentRpcParams<"schedules.create">;
				return { schedule: await runtime.createSchedule(p.input) };
			}
			case "schedules.update": {
				const p = params as AgentRpcParams<"schedules.update">;
				return { schedule: await runtime.updateSchedule(p.scheduleId, p.input) };
			}
			case "schedules.delete": {
				const p = params as AgentRpcParams<"schedules.delete">;
				return { deleted: await runtime.deleteSchedule(p.scheduleId) };
			}
			case "schedules.setEnabled": {
				const p = params as AgentRpcParams<"schedules.setEnabled">;
				return { schedule: await runtime.setScheduleEnabled(p.scheduleId, p.enabled) };
			}
			case "schedules.trigger": {
				const p = params as AgentRpcParams<"schedules.trigger">;
				const execution = await runtime.triggerSchedule(p.scheduleId);
				return execution === undefined ? {} : { execution };
			}
			case "schedules.executions": {
				const p = params as AgentRpcParams<"schedules.executions">;
				return { executions: await runtime.listScheduleExecutions(p.scheduleId, p.limit) };
			}
			case "schedules.stats": {
				const p = params as AgentRpcParams<"schedules.stats">;
				return { stats: await runtime.getScheduleStats(p.scheduleId) };
			}
			case "schedules.upcoming": {
				const p = params as AgentRpcParams<"schedules.upcoming">;
				return { runs: await runtime.listUpcomingScheduleRuns(p.limit) };
			}
			case "schedules.active":
				return { executions: await runtime.listActiveScheduledExecutions() };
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
	const questionBroker = new QuestionBroker((frame) => void connectionRef?.send(frame), {
		timeoutMs: config.approvalTimeoutMs,
		isConnected: () => connectionRef?.connected ?? false,
	});
	const connection = new AgentConnectionClient({
		onStatus: deps.onStatus,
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
	runtime.setQuestionHandler((request) =>
		questionBroker.requestQuestion(request.sessionId, request.question, request.options),
	);
	const unsubscribe = runtime.subscribe((event) => {
		connection.send({
			t: "session.event",
			sessionId: event.sessionId,
			seq: nextSeq(event.sessionId),
			event: event.event,
		});
	});

	let shutdown: (reason: string) => Promise<void>;

	connection.onRpc(createRpcHandler(runtime, broker, questionBroker, logger));
	connection.onFrame((frame: ServerToAgentFrame) => {
		switch (frame.t) {
			case "approval.response":
				if (!broker.resolve(frame.approvalId, frame.approved, frame.reason)) {
					logger.debug("approval response for unknown approval", {
						approvalId: frame.approvalId,
					});
				}
				break;
			case "question.response":
				if (!questionBroker.resolve(frame.questionId, frame.answer, frame.answeredBy)) {
					logger.debug("question response for unknown question", {
						questionId: frame.questionId,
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
		questionBroker.cancelAll("Agent disconnected from relay.");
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
			questionBroker.cancelAll("Agent shutting down.");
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
		questionBroker.cancelAll("Agent disconnected from relay.");
		void shutdown("fatal");
	});

	const onAbort = (): void => {
		void shutdown("aborted");
	};
	deps.signal?.addEventListener("abort", onAbort, { once: true });
	if (deps.signal?.aborted) return shutdown("aborted");
	try {
		await runtime.connect();
	} catch (error) {
		deps.signal?.removeEventListener("abort", onAbort);
		unsubscribe();
		broker.cancelAll("Agent shutting down.");
		questionBroker.cancelAll("Agent shutting down.");
		await runtime.dispose().catch(() => undefined);
		throw error;
	}

	if (deps.signal?.aborted) return shutdown("aborted");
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
