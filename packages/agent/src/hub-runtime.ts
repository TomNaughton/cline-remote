import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	ClineCoreStartInput,
	ProviderListItem,
	ProviderModel,
	ToolApprovalRequest,
	ToolApprovalResult,
} from "@cline/core";
import {
	ClineCore,
	CORE_BUILD_VERSION,
	ensureDetachedHubServer,
	getFileIndex,
	getLocalProviderModels,
	HubUIClient,
	listLocalProviders,
	normalizeHubWebSocketUrl,
	ProviderSettingsManager,
	probeHubServer,
	readHubDiscovery,
	resolveCompatibleLocalHubUrl,
	resolveProductionHubOwnerContext,
	resolveSharedHubOwnerContext,
} from "@cline/core";
import {
	type ChatMessage,
	ProtocolError,
	type ProviderCatalogDefaults,
	type ProviderCatalogItem,
	type ProviderModelView,
	type ProviderReasoningSettings,
	type ReasonLevel,
	type SendParams,
	type SessionSummary,
	type StartSessionParams,
	type Usage,
	type WorkspaceCommandsParams,
	type WorkspaceCommandView,
	type WorkspaceFilesParams,
} from "@cline-remote/protocol";
import { AGENT_EXIT } from "./connection.js";
import { normalizeCoreSessionEvent } from "./event-normalizer.js";
import { ExternalSessionWatcher } from "./external-session-watcher.js";
import type { AgentLogger } from "./logger.js";
import {
	buildProviderDefaults,
	defaultClineDataDir,
	normalizeReasonEffort,
	type ProviderSettingsSlice,
	readGlobalState,
} from "./provider-defaults.js";
import type { AgentRuntime, AgentRuntimeInfo, NormalizedSessionEvent } from "./runtime.js";
import {
	buildSessionStartInput,
	MISSION_LOG_INTERVAL_MS,
	MISSION_LOG_INTERVAL_STEPS,
	reasoningConfigFor,
} from "./session-input.js";
import { emptySlashCommandMessage, resolveSlashCommand } from "./slash-commands.js";
import { mapHistoryToChatMessages } from "./transcript.js";
import { resolveWorkspaceRoot } from "./workspace-access.js";
import { listWorkspaceCommands as discoverWorkspaceCommands } from "./workspace-commands.js";
import { filterWorkspaceFiles } from "./workspace-files.js";

/** Raised when no local Cline Hub can be discovered or spawned (CLI exit code 5). */
export class HubUnavailableError extends Error {
	readonly exitCode = AGENT_EXIT.hubUnavailable;

	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "HubUnavailableError";
	}
}

export interface ClineHubRuntimeOptions {
	/** Primary workspace (used for hub discovery/spawn, default sessions, and adoption fallback). */
	workspaceRoot: string;
	/**
	 * All workspaces this agent advertises (`--workspace` flags); defaults to `[workspaceRoot]`.
	 * Sessions may target any of these, plus custom absolute directories validated at start.
	 */
	workspaces?: string[];
	/** Assigned to `process.env.CLINE_DATA_DIR` **before** the hub daemon is ensured/spawned. */
	dataDir?: string;
	/** Attach to an existing hub instead of discovering/spawning one. */
	hubOverride?: { url: string; authToken: string };
	/** `false` → discover an already running hub only (never spawn a daemon). */
	spawnHub: boolean;
	displayName: string;
	logger: AgentLogger;
	/** Overrides how a local hub daemon is spawned (tests). Defaults to the shipped entrypoint. */
	launcher?: LocalHubDaemonLauncher;
	/** Poll sessions run by other clients (VS Code extension). Defaults to `true`. */
	watchExternalSessions?: boolean;
	/** Poll cadence for {@link watchExternalSessions} (ms). Defaults to 1500. */
	externalSessionPollMs?: number;
}

/**
 * Seam for starting the local Cline hub daemon.
 *
 * `@cline/core@0.2.3`'s `ensureDetachedHubServer` spawns `dist/entry.js` next to its
 * `dist/index.js`, but the published npm tarball only ships the daemon at
 * `dist/hub/daemon/entry.js` (`@cline/core/hub/daemon-entry`), so the built-in spawner fails
 * with `MODULE_NOT_FOUND` (agent exit 5). When the built-in entrypoint is missing we spawn the
 * shipped daemon ourselves with the same arguments and env marker, then wait for its discovery
 * record and `/status` probe.
 */
export interface LocalHubDaemonLauncher {
	/** `true` when `@cline/core`'s own `ensureDetachedHubServer` can spawn a daemon here. */
	builtInSpawnAvailable(): boolean;
	/** Spawns the shipped hub daemon as a detached process (returns once spawned). */
	spawn(workspaceRoot: string): Promise<void>;
}

const HUB_DAEMON_ENV = "CLINE_RUN_AS_HUB_DAEMON";
const HUB_DAEMON_START_TIMEOUT_MS = 45_000;
const HUB_DAEMON_POLL_INTERVAL_MS = 250;

/** Resolves the directory holding `@cline/core`'s compiled JavaScript. */
function coreDistDir(): string {
	return dirname(fileURLToPath(import.meta.resolve("@cline/core")));
}

/** Default launcher: spawns `@cline/core`'s shipped daemon entrypoint with `process.execPath`. */
export const defaultLocalHubDaemonLauncher: LocalHubDaemonLauncher = {
	builtInSpawnAvailable(): boolean {
		try {
			return existsSync(join(coreDistDir(), "entry.js"));
		} catch {
			// Cannot resolve the package layout — let `ensureDetachedHubServer` try first.
			return true;
		}
	},
	async spawn(workspaceRoot: string): Promise<void> {
		const daemonEntry = join(coreDistDir(), "hub", "daemon", "entry.js");
		const child = spawn(process.execPath, [daemonEntry, "--cwd", workspaceRoot], {
			detached: true,
			stdio: "ignore",
			cwd: workspaceRoot,
			windowsHide: true,
			env: { ...process.env, CLINE_NO_INTERACTIVE: "1", [HUB_DAEMON_ENV]: "1" },
		});
		child.unref();
	},
};

interface HubEndpoint {
	url: string;
	authToken: string;
	source: "override" | "spawned" | "discovered";
}

interface SessionRecordLike {
	sessionId: string;
	status?: string;
	provider?: string;
	model?: string;
	source?: string;
	cwd?: string;
	workspaceRoot?: string;
	startedAt?: string;
	updatedAt?: string;
	prompt?: string;
	metadata?: Record<string, unknown>;
}

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_TITLE_LENGTH = 80;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function titleFromPrompt(prompt: string | undefined): string | undefined {
	if (typeof prompt !== "string") return undefined;
	const firstLine = prompt.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
	if (firstLine.length === 0) return undefined;
	return firstLine.slice(0, MAX_TITLE_LENGTH);
}

function mapUsageMetadata(raw: unknown): Usage | undefined {
	if (!isRecord(raw)) return undefined;
	const usage: Usage = {};
	if (typeof raw.inputTokens === "number") usage.inputTokens = raw.inputTokens;
	if (typeof raw.outputTokens === "number") usage.outputTokens = raw.outputTokens;
	if (typeof raw.cacheReadTokens === "number") usage.cacheReadTokens = raw.cacheReadTokens;
	if (typeof raw.cacheWriteTokens === "number") usage.cacheWriteTokens = raw.cacheWriteTokens;
	if (typeof raw.totalCost === "number") usage.totalCost = raw.totalCost;
	return Object.keys(usage).length > 0 ? usage : undefined;
}

/** Maps a Cline core session record (history or live) to the protocol `SessionSummary`. */
export function mapSessionRecordToSummary(record: SessionRecordLike): SessionSummary {
	const summary: SessionSummary = { sessionId: record.sessionId };
	const metadata = record.metadata;
	const title =
		typeof metadata?.title === "string" && metadata.title.trim().length > 0
			? metadata.title
			: titleFromPrompt(record.prompt);
	if (title !== undefined) summary.title = title;
	if (typeof record.status === "string") summary.status = record.status;
	if (typeof record.provider === "string" && record.provider.length > 0) {
		summary.providerId = record.provider;
	}
	if (typeof record.model === "string" && record.model.length > 0) summary.modelId = record.model;
	if (typeof record.source === "string" && record.source.length > 0) summary.source = record.source;
	if (metadata?.mode === "act" || metadata?.mode === "plan") summary.mode = metadata.mode;
	const reasonLevel = normalizeReasonEffort(metadata?.reasonLevel);
	if (reasonLevel !== undefined) summary.reasonLevel = reasonLevel;
	if (typeof record.workspaceRoot === "string" && record.workspaceRoot.length > 0) {
		summary.workspaceRoot = record.workspaceRoot;
	}
	const createdAt =
		typeof record.startedAt === "string" ? Date.parse(record.startedAt) : Number.NaN;
	if (Number.isFinite(createdAt)) summary.createdAt = createdAt;
	const updatedAt =
		typeof record.updatedAt === "string" ? Date.parse(record.updatedAt) : Number.NaN;
	if (Number.isFinite(updatedAt)) summary.updatedAt = updatedAt;
	const usage = mapUsageMetadata(metadata?.usage);
	if (usage !== undefined) summary.usage = usage;
	return summary;
}

/** True when a hub error means "the hub does not host a live session with this id". */
function isHubSessionNotFound(error: unknown): boolean {
	if (typeof error !== "object" || error === null) return false;
	const candidate = error as { code?: unknown; message?: unknown; name?: unknown };
	if (candidate.code === "session_not_found") return true;
	if (candidate.name === "SessionNotFoundError") return true;
	const message = typeof candidate.message === "string" ? candidate.message : "";
	return (
		/unknown session/i.test(message) ||
		/session not found/i.test(message) ||
		/session_not_found/i.test(message)
	);
}

interface ConnectionOverrides {
	providerId?: string;
	modelId?: string;
	reasonLevel?: ReasonLevel;
}

interface ResumeSessionInput {
	sessionId: string;
	providerId?: string;
	modelId?: string;
	reasonLevel?: ReasonLevel;
	mode?: "act" | "plan";
	/** Pre-fetched session record (skips the redundant `cline.get` when the caller already has it). */
	record?: SessionRecordLike;
	/**
	 * Keep the session's recorded auto-approve policy (mode-switch rebuilds of hub-hosted
	 * sessions); adopting a session owned by another client always forces approvals on.
	 */
	preserveToolPolicy?: boolean;
}

function connectionOverridesOf(params: SendParams): ConnectionOverrides | undefined {
	const overrides: ConnectionOverrides = {};
	if (params.providerId !== undefined) overrides.providerId = params.providerId;
	if (params.modelId !== undefined) overrides.modelId = params.modelId;
	if (params.reasonLevel !== undefined) overrides.reasonLevel = params.reasonLevel;
	return Object.keys(overrides).length > 0 ? overrides : undefined;
}

type SendInput = {
	sessionId: string;
	prompt: string;
	mode: "act" | "plan";
	userImages?: string[];
};

/** Builds the `cline.send` input, omitting an empty/absent `userImages` field. */
function sendInputOf(params: SendParams): SendInput {
	const input: SendInput = {
		sessionId: params.sessionId,
		prompt: params.prompt,
		mode: params.mode,
	};
	if (params.userImages !== undefined && params.userImages.length > 0) {
		input.userImages = params.userImages;
	}
	return input;
}

/** Maps provider `reasoning` settings onto the protocol's compact view. */
function mapProviderReasoningSettings(raw: unknown): ProviderReasoningSettings | undefined {
	if (!isRecord(raw)) return undefined;
	const view: ProviderReasoningSettings = {};
	if (typeof raw.enabled === "boolean") view.enabled = raw.enabled;
	if (typeof raw.effort === "string" && raw.effort.trim().length > 0)
		view.effort = raw.effort.trim();
	return Object.keys(view).length > 0 ? view : undefined;
}

/** Extracts the default-relevant slice (`model` / `reasoning`) from a provider's settings. */
function providerSettingsSlice(raw: unknown): ProviderSettingsSlice | undefined {
	if (!isRecord(raw)) return undefined;
	const slice: ProviderSettingsSlice = {};
	if (typeof raw.model === "string" && raw.model.trim().length > 0) slice.model = raw.model;
	if (isRecord(raw.reasoning)) slice.reasoning = raw.reasoning;
	return Object.keys(slice).length > 0 ? slice : undefined;
}

export function mapProviderModel(model: ProviderModel): ProviderModelView {
	const view: ProviderModelView = { id: model.id, name: model.name || model.id };
	if (model.supportsReasoning !== undefined) view.supportsReasoning = model.supportsReasoning;
	return view;
}

export function mapProviderCatalogItem(item: ProviderListItem): ProviderCatalogItem {
	const view: ProviderCatalogItem = { id: item.id, name: item.name || item.id };
	if (item.configured !== undefined) view.configured = item.configured;
	if (Array.isArray(item.modelList)) view.models = item.modelList.map(mapProviderModel);
	return view;
}
function sameHubUrl(a: string, b: string): boolean {
	try {
		return normalizeHubWebSocketUrl(a) === normalizeHubWebSocketUrl(b);
	} catch {
		return a === b;
	}
}

/** Finds the auth token of an already-running local hub via the discovery records. */
async function findDiscoveredHubToken(url: string): Promise<string | undefined> {
	const contexts = [resolveProductionHubOwnerContext(), resolveSharedHubOwnerContext()];
	for (const context of contexts) {
		try {
			const record = await readHubDiscovery(context.discoveryPath);
			if (record?.authToken && sameHubUrl(record.url, url)) return record.authToken;
		} catch {
			// ignore unreadable discovery records and keep looking
		}
	}
	return undefined;
}

/** Finds a discoverable local hub whose `/status` probe answers. */
async function findProbeableHub(): Promise<{ url: string; authToken: string } | undefined> {
	for (const context of [resolveProductionHubOwnerContext(), resolveSharedHubOwnerContext()]) {
		const record = await readHubDiscovery(context.discoveryPath).catch(() => undefined);
		if (record?.url === undefined || record.authToken === undefined) continue;
		const probed = await probeHubServer(record.url, { authToken: record.authToken }).catch(
			() => undefined,
		);
		if (probed !== undefined) return { url: record.url, authToken: record.authToken };
	}
	return undefined;
}

/**
 * Ensures a local hub daemon through the shipped entrypoint: reuses a running hub when its
 * discovery record answers, otherwise spawns the daemon and waits for the discovery record and
 * `/status` probe (cold starts on Windows can take well over 15 s).
 */
async function ensureHubDaemonFromEntrypoint(
	opts: ClineHubRuntimeOptions,
	launcher: LocalHubDaemonLauncher,
): Promise<HubEndpoint> {
	const running = await findProbeableHub();
	if (running !== undefined) {
		opts.logger.info("attached to the running local Cline hub", { hubUrl: running.url });
		return { url: running.url, authToken: running.authToken, source: "discovered" };
	}
	await launcher.spawn(opts.workspaceRoot);
	opts.logger.info("spawned the Cline hub daemon entrypoint", {
		workspaceRoot: opts.workspaceRoot,
	});
	const discoveryPath = resolveProductionHubOwnerContext().discoveryPath;
	const deadline = Date.now() + HUB_DAEMON_START_TIMEOUT_MS;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, HUB_DAEMON_POLL_INTERVAL_MS));
		const record = await readHubDiscovery(discoveryPath).catch(() => undefined);
		if (record?.url === undefined || record.authToken === undefined) continue;
		const probed = await probeHubServer(record.url, { authToken: record.authToken }).catch(
			() => undefined,
		);
		if (probed !== undefined) {
			opts.logger.info("Cline hub daemon is ready", { hubUrl: record.url });
			return { url: record.url, authToken: record.authToken, source: "spawned" };
		}
	}
	throw new HubUnavailableError(
		`Timed out after ${HUB_DAEMON_START_TIMEOUT_MS}ms waiting for the spawned Cline hub daemon to publish its discovery record.`,
	);
}

async function resolveHubEndpoint(opts: ClineHubRuntimeOptions): Promise<HubEndpoint> {
	if (opts.hubOverride !== undefined) {
		return { url: opts.hubOverride.url, authToken: opts.hubOverride.authToken, source: "override" };
	}
	if (opts.spawnHub) {
		const launcher = opts.launcher ?? defaultLocalHubDaemonLauncher;
		let builtInError: unknown;
		if (launcher.builtInSpawnAvailable()) {
			try {
				const resolved = await ensureDetachedHubServer(opts.workspaceRoot);
				return { url: resolved.url, authToken: resolved.authToken, source: "spawned" };
			} catch (error) {
				builtInError = error;
				opts.logger.warn(
					"ensureDetachedHubServer failed; falling back to the hub daemon entrypoint",
					{
						err: messageOf(error),
					},
				);
			}
		}
		try {
			return await ensureHubDaemonFromEntrypoint(opts, launcher);
		} catch (error) {
			const detail =
				builtInError === undefined
					? messageOf(error)
					: `${messageOf(builtInError)}; fallback: ${messageOf(error)}`;
			throw new HubUnavailableError(
				`Failed to start or find a local Cline Hub: ${detail}. Run \`cline hub ensure\` and check your Cline login.`,
				{ cause: error },
			);
		}
	}
	let url: string | undefined;
	try {
		url = await resolveCompatibleLocalHubUrl({ workspaceRoot: opts.workspaceRoot });
	} catch (error) {
		throw new HubUnavailableError(
			`Failed to discover a local Cline Hub: ${messageOf(error)}. Run \`cline hub ensure\`.`,
			{ cause: error },
		);
	}
	if (url === undefined) {
		throw new HubUnavailableError(
			"No running local Cline Hub was found (--no-spawn-hub). Start one with `cline hub ensure`, or pass --hub-url/--hub-token.",
		);
	}
	const authToken = await findDiscoveredHubToken(url);
	if (authToken === undefined) {
		throw new HubUnavailableError(
			`A Cline Hub is running at ${url}, but its discovery record has no auth token. Run \`cline hub ensure\`, or pass --hub-url/--hub-token.`,
		);
	}
	return { url, authToken, source: "discovered" };
}

/**
 * `AgentRuntime` backed by a local Cline **Hub** daemon (`@cline/core` hub mode).
 *
 * `create()` ensures/spawns (or attaches to) the hub, creates the `ClineCore` client with the
 * `requestToolApproval` capability that routes approvals to the browser via the agent shell,
 * normalizes core session events into the single chat vocabulary, and exposes the RPC backing
 * methods. The hub daemon is shared with the user's CLI/desktop and is never stopped by
 * {@link ClineHubRuntime.dispose}.
 */
export class ClineHubRuntime implements AgentRuntime {
	info: AgentRuntimeInfo;

	private readonly opts: ClineHubRuntimeOptions;
	private endpoint: HubEndpoint;
	private readonly workspaceRoot: string;
	private readonly workspaces: string[];
	private readonly logger: AgentLogger;
	private readonly listeners = new Set<(event: NormalizedSessionEvent) => void>();

	private cline: ClineCore | undefined;
	private uiClient: HubUIClient | undefined;
	private providerSettings: ProviderSettingsManager | undefined;
	private unsubscribeCline: (() => void) | undefined;
	private unsubscribeUi: (() => void) | undefined;
	private approvalHandler:
		| ((request: ToolApprovalRequest) => Promise<ToolApprovalResult>)
		| undefined;
	private disposed = false;
	/** Sessions the hub hosts (live events stream from Hub); everything else is mirrored. */
	private readonly hubManagedSessions = new Set<string>();
	private watcher: ExternalSessionWatcher | undefined;

	private constructor(opts: ClineHubRuntimeOptions, endpoint: HubEndpoint) {
		this.opts = opts;
		this.endpoint = endpoint;
		this.workspaceRoot = opts.workspaceRoot;
		this.workspaces =
			opts.workspaces !== undefined && opts.workspaces.length > 0
				? [...opts.workspaces]
				: [opts.workspaceRoot];
		this.logger = opts.logger;
		this.info = { hubUrl: endpoint.url, healthy: true, workspaces: [...this.workspaces] };
	}

	/** Resolves the hub endpoint and attaches a `ClineHubRuntime`. */
	static async create(opts: ClineHubRuntimeOptions): Promise<ClineHubRuntime> {
		// The hub daemon is spawned as a child process and inherits env, so this must happen first.
		if (opts.dataDir !== undefined) {
			process.env.CLINE_DATA_DIR = opts.dataDir;
		}
		const endpoint = await resolveHubEndpoint(opts);
		opts.logger.info("resolved Cline hub endpoint", {
			hubUrl: endpoint.url,
			source: endpoint.source,
		});
		const runtime = new ClineHubRuntime(opts, endpoint);
		await runtime.initialize();
		return runtime;
	}
	private async initialize(): Promise<void> {
		const { displayName, workspaceRoot } = this.opts;
		const { url, authToken } = this.endpoint;

		const cline = await ClineCore.create({
			clientName: "cline-remote-agent",
			backendMode: "hub",
			capabilities: {
				requestToolApproval: (request) => this.handleApprovalRequest(request),
			},
			hub: {
				endpoint: url,
				authToken,
				clientType: "cline-remote-agent",
				displayName,
				workspaceRoot,
			},
		});
		this.cline = cline;
		this.unsubscribeCline = cline.subscribe((event) => {
			const normalized = normalizeCoreSessionEvent(event);
			if (!normalized) return;
			// Hub-hosted sessions stream their own events; the mirror watcher skips them. `ended`
			// means the hub released the runtime (stop/shutdown) — a session resumed by an external
			// client afterwards is mirrored again.
			if (normalized.event.type === "session.ended") {
				this.hubManagedSessions.delete(normalized.sessionId);
			} else {
				this.hubManagedSessions.add(normalized.sessionId);
			}
			this.emit(normalized);
		});

		const uiClient = new HubUIClient({
			address: url,
			authToken,
			clientType: "cline-remote-agent",
			displayName,
		});
		this.uiClient = uiClient;
		await uiClient.connect();
		this.unsubscribeUi = uiClient.subscribeUI({
			onNotify: (payload) => {
				const text =
					payload.title.length > 0 && payload.body.length > 0
						? `${payload.title}: ${payload.body}`
						: payload.title || payload.body;
				if (typeof payload.sessionId === "string" && payload.sessionId.length > 0) {
					this.emit({ sessionId: payload.sessionId, event: { type: "notice", text } });
				} else {
					this.logger.info("hub notification", { title: payload.title });
				}
			},
			onClientRegistered: (payload) => this.logger.debug("hub client registered", payload),
			onClientDisconnected: (payload) => this.logger.debug("hub client disconnected", payload),
			onSessionCreated: (payload) => this.logger.debug("hub session created", payload),
			onSessionUpdated: (payload) => this.logger.debug("hub session updated", payload),
			onSessionDetached: (payload) => this.logger.debug("hub session detached", payload),
		});

		this.providerSettings = new ProviderSettingsManager(
			this.opts.dataDir !== undefined ? { dataDir: this.opts.dataDir } : undefined,
		);
		if (this.opts.watchExternalSessions !== false) {
			this.watcher = new ExternalSessionWatcher({
				listSessions: (limit) => this.listSessions(limit),
				readMessages: (sessionId) => this.readMessages(sessionId),
				emit: (event) => this.emit(event),
				isHubManaged: (sessionId) => this.hubManagedSessions.has(sessionId),
				logger: this.logger,
				watchDir: join(this.resolveDataDir(), "sessions"),
				...(this.opts.externalSessionPollMs !== undefined
					? { pollIntervalMs: this.opts.externalSessionPollMs }
					: {}),
			});
			this.watcher.start();
		}
		this.info = {
			hubUrl: url,
			coreVersion: CORE_BUILD_VERSION,
			healthy: true,
			workspaces: [...this.workspaces],
		};
		this.logger.info("attached to Cline hub", {
			hubUrl: url,
			coreVersion: CORE_BUILD_VERSION,
		});
	}

	/** Already attached during {@link ClineHubRuntime.create}; idempotent. */
	async connect(): Promise<void> {
		// The connection is established by `create()` (hub endpoint + ClineCore + HubUIClient).
	}

	/**
	 * Probes the hub's authenticated `/status` endpoint; `false` when the hub is down.
	 *
	 * A restarted hub daemon issues a **new** auth token for the same URL, which would leave the
	 * old client permanently unauthenticated. When the current token is rejected we re-read the
	 * discovery records, and if the new token answers we adopt it and re-attach ClineCore +
	 * HubUIClient so the agent recovers without a restart.
	 */
	async healthCheck(): Promise<boolean> {
		const { url, authToken } = this.endpoint;
		const probed = await probeHubServer(url, { authToken }).catch(() => undefined);
		if (probed !== undefined) return true;
		const refreshed = await findDiscoveredHubToken(url);
		if (refreshed === undefined || refreshed === authToken) return false;
		const reprobed = await probeHubServer(url, { authToken: refreshed }).catch(() => undefined);
		if (reprobed === undefined) return false;
		this.endpoint = { ...this.endpoint, authToken: refreshed };
		this.logger.warn("hub restarted with a new auth token; re-attaching", { hubUrl: url });
		await this.reattach().catch((error) => {
			this.logger.warn("failed to re-attach to the restarted hub", { err: messageOf(error) });
		});
		return true;
	}

	/** Closes the current hub clients and re-runs {@link initialize} against the current endpoint. */
	private async reattach(): Promise<void> {
		this.watcher?.stop();
		this.watcher = undefined;
		this.hubManagedSessions.clear();
		this.unsubscribeCline?.();
		this.unsubscribeCline = undefined;
		this.unsubscribeUi?.();
		this.unsubscribeUi = undefined;
		try {
			this.uiClient?.close();
		} catch (error) {
			this.logger.debug("failed to close hub UI client", { err: messageOf(error) });
		}
		this.uiClient = undefined;
		const previous = this.cline;
		this.cline = undefined;
		if (previous) {
			await previous.dispose().catch((error) => {
				this.logger.debug("failed to dispose stale ClineCore", { err: messageOf(error) });
			});
		}
		await this.initialize();
	}

	subscribe(listener: (event: NormalizedSessionEvent) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** Closes the client connections; the shared hub daemon is deliberately left running. */
	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		this.watcher?.stop();
		this.watcher = undefined;
		this.hubManagedSessions.clear();
		this.unsubscribeCline?.();
		this.unsubscribeCline = undefined;
		this.unsubscribeUi?.();
		this.unsubscribeUi = undefined;
		this.listeners.clear();
		try {
			this.uiClient?.close();
		} catch (error) {
			this.logger.debug("failed to close hub UI client", { err: messageOf(error) });
		}
		this.uiClient = undefined;
		const cline = this.cline;
		this.cline = undefined;
		if (cline) {
			try {
				await cline.dispose();
			} catch (error) {
				this.logger.warn("failed to dispose ClineCore", { err: messageOf(error) });
			}
		}
	}

	private emit(event: NormalizedSessionEvent): void {
		for (const listener of [...this.listeners]) {
			try {
				listener(event);
			} catch (error) {
				this.logger.error("session event listener failed", { err: messageOf(error) });
			}
		}
	}

	private requireCline(): ClineCore {
		if (!this.cline) {
			throw new ProtocolError("hub_unavailable", "Cline hub runtime is not connected.");
		}
		return this.cline;
	}

	private requireProviderSettings(): ProviderSettingsManager {
		if (!this.providerSettings) {
			throw new ProtocolError("hub_unavailable", "Cline hub runtime is not connected.");
		}
		return this.providerSettings;
	}

	/** The Cline data dir in effect: `--data-dir`, then `CLINE_DATA_DIR`, then `~/.cline/data`. */
	private resolveDataDir(): string {
		const envDataDir = (process.env.CLINE_DATA_DIR ?? "").trim();
		return this.opts.dataDir ?? (envDataDir.length > 0 ? envDataDir : defaultClineDataDir());
	}

	private async handleApprovalRequest(request: ToolApprovalRequest): Promise<ToolApprovalResult> {
		const handler = this.approvalHandler;
		if (!handler) return { approved: false, reason: "No approver configured." };
		try {
			return await handler(request);
		} catch (error) {
			return { approved: false, reason: `Approval handler failed: ${messageOf(error)}` };
		}
	}
	async listSessions(limit?: number): Promise<SessionSummary[]> {
		const records = await this.requireCline().listHistory({
			limit: limit ?? DEFAULT_HISTORY_LIMIT,
		});
		return records.map((record) => mapSessionRecordToSummary(record));
	}

	async getSession(sessionId: string): Promise<SessionSummary | undefined> {
		const record = await this.requireCline().get(sessionId);
		return record ? mapSessionRecordToSummary(record) : undefined;
	}

	async readMessages(sessionId: string): Promise<ChatMessage[]> {
		const messages = await this.requireCline().readMessages(sessionId);
		return mapHistoryToChatMessages(messages);
	}

	async startSession(
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
	): Promise<{ sessionId: string }> {
		const cline = this.requireCline();
		const workspaceRoot = await resolveWorkspaceRoot(params.workspaceRoot, {
			configured: this.workspaces,
		});
		const resolved = resolveSlashCommand({ prompt: params.prompt, mode: params.mode });
		if (resolved.command !== undefined && resolved.prompt.trim().length === 0) {
			throw new ProtocolError("invalid_params", emptySlashCommandMessage(resolved.command));
		}
		const startParams: StartSessionParams = {
			...params,
			prompt: resolved.prompt,
			mode: resolved.mode,
			workspaceRoot,
		};
		const input = buildSessionStartInput(startParams, {
			workspaceRoot,
			teamName: "cline-remote",
		});
		let sessionId: string;
		try {
			const result = await cline.start(input);
			sessionId = result.sessionId;
		} catch (error) {
			ctx.notify(`Failed to start session: ${messageOf(error)}`);
			throw error;
		}
		this.hubManagedSessions.add(sessionId);
		// The initial turn runs in the background; its events stream through `subscribe`.
		void this.sendTurn(cline, {
			sessionId,
			prompt: startParams.prompt,
			mode: startParams.mode,
		}).catch(() => {
			// `sendTurn` already emitted a `turn.error` event for subscribers.
		});
		return { sessionId };
	}

	async sendMessage(params: SendParams): Promise<void> {
		const cline = this.requireCline();
		const resolved = resolveSlashCommand({ prompt: params.prompt, mode: params.mode });
		if (resolved.command !== undefined && resolved.prompt.trim().length === 0) {
			const error = new ProtocolError("invalid_params", emptySlashCommandMessage(resolved.command));
			this.emitTurnError(params.sessionId, error, "slash command without a message");
			throw error;
		}
		const effective: SendParams = { ...params, prompt: resolved.prompt, mode: resolved.mode };
		const record = await this.fetchSessionRecord(cline, effective.sessionId);
		await this.switchSessionModeIfNeeded(cline, effective, record);
		const overrides = connectionOverridesOf(effective);
		if (overrides !== undefined) {
			await this.applyConnectionOverrides(cline, effective.sessionId, overrides);
		}
		try {
			await cline.send(sendInputOf(effective));
		} catch (error) {
			if (!isHubSessionNotFound(error)) {
				this.emitTurnError(effective.sessionId, error, "turn failed");
				throw error;
			}
			// The hub does not host this session (e.g. it is owned by the VS Code extension's
			// in-process controller). Adopt it into the hub host — seeded from its persisted
			// transcript — and retry the send so the web can drive it.
			try {
				await this.resumeSessionInHub(cline, {
					sessionId: effective.sessionId,
					...(effective.providerId !== undefined ? { providerId: effective.providerId } : {}),
					...(effective.modelId !== undefined ? { modelId: effective.modelId } : {}),
					...(effective.reasonLevel !== undefined ? { reasonLevel: effective.reasonLevel } : {}),
					mode: effective.mode,
					...(record !== undefined ? { record } : {}),
				});
			} catch (adoptError) {
				this.emitTurnError(effective.sessionId, adoptError, "failed to adopt session");
				throw adoptError;
			}
			try {
				await cline.send(sendInputOf(effective));
			} catch (retryError) {
				this.emitTurnError(effective.sessionId, retryError, "turn failed after adopting session");
				throw retryError;
			}
		}
		this.hubManagedSessions.add(effective.sessionId);
		if (effective.reasonLevel !== undefined) {
			await this.updateSessionMetadata(effective.sessionId, {
				reasonLevel: effective.reasonLevel,
			}).catch((error) => {
				this.logger.debug("failed to persist reasonLevel on session metadata", {
					sessionId: effective.sessionId,
					err: messageOf(error),
				});
			});
		}
	}

	private async sendTurn(cline: ClineCore, params: SendParams): Promise<void> {
		try {
			await cline.send({
				sessionId: params.sessionId,
				prompt: params.prompt,
				mode: params.mode,
				...(params.userImages !== undefined && params.userImages.length > 0
					? { userImages: params.userImages }
					: {}),
			});
		} catch (error) {
			const message = messageOf(error);
			this.logger.warn("turn failed", { sessionId: params.sessionId, err: message });
			this.emit({ sessionId: params.sessionId, event: { type: "turn.error", message } });
			throw error;
		}
	}

	private emitTurnError(sessionId: string, error: unknown, context: string): void {
		const message = messageOf(error);
		this.logger.warn(context, { sessionId, err: message });
		this.emit({ sessionId, event: { type: "turn.error", message } });
	}

	/** Applies provider/model/reasoning overrides to a hub-hosted session (no-op when unhosted). */
	private async applyConnectionOverrides(
		cline: ClineCore,
		sessionId: string,
		overrides: ConnectionOverrides,
	): Promise<void> {
		const update: {
			providerId?: string;
			modelId?: string;
			thinking?: boolean;
			reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | null;
		} = {};
		if (overrides.providerId !== undefined) update.providerId = overrides.providerId;
		if (overrides.modelId !== undefined) update.modelId = overrides.modelId;
		if (overrides.reasonLevel === "none") {
			update.thinking = false;
			update.reasoningEffort = null;
		} else if (overrides.reasonLevel !== undefined) {
			update.thinking = true;
			update.reasoningEffort = overrides.reasonLevel;
		}
		try {
			await cline.updateSessionConnection(sessionId, update);
		} catch (error) {
			if (isHubSessionNotFound(error)) {
				// Not hosted yet: the adoption path below applies the same values to the start config.
				this.logger.debug("session not hosted; connection overrides deferred to adoption", {
					sessionId,
				});
				return;
			}
			throw error;
		}
	}

	/** Reads a session record, tolerating hub errors (treated as "no record"). */
	private async fetchSessionRecord(
		cline: ClineCore,
		sessionId: string,
	): Promise<SessionRecordLike | undefined> {
		return (await cline.get(sessionId).catch(() => undefined)) as SessionRecordLike | undefined;
	}

	/**
	 * `@cline/core` bakes `mode` into the session runtime when it is built (system prompt with
	 * the plan/act instructions plus the mode's tool set — plan mode disables the editor tool and
	 * installs the read-only `run_commands` guard). The per-turn `mode` on `run.start` only wraps
	 * the user message in `<user_input mode="…">`, so switching the mode of a hosted session
	 * requires rebuilding its runtime under the same session id, seeded with the live transcript.
	 */
	private async switchSessionModeIfNeeded(
		cline: ClineCore,
		params: SendParams,
		record: SessionRecordLike | undefined,
	): Promise<void> {
		if (record === undefined) return;
		const existingMetadata = isRecord(record.metadata) ? record.metadata : {};
		const currentMode = existingMetadata.mode === "plan" ? "plan" : "act";
		if (currentMode === params.mode) return;
		try {
			await this.resumeSessionInHub(cline, {
				sessionId: params.sessionId,
				mode: params.mode,
				record,
				preserveToolPolicy: true,
				...(params.providerId !== undefined ? { providerId: params.providerId } : {}),
				...(params.modelId !== undefined ? { modelId: params.modelId } : {}),
				...(params.reasonLevel !== undefined ? { reasonLevel: params.reasonLevel } : {}),
			});
		} catch (error) {
			this.emitTurnError(params.sessionId, error, "failed to switch session mode");
			throw error;
		}
		await this.updateSessionMetadata(params.sessionId, { mode: params.mode }).catch((error) => {
			this.logger.debug("failed to persist mode on session metadata", {
				sessionId: params.sessionId,
				err: messageOf(error),
			});
		});
	}

	/**
	 * Reads the transcript used to seed a rebuilt session: prefers the live in-memory conversation
	 * (so a session whose persisted transcript lags behind is not truncated), falling back to the
	 * persisted transcript.
	 */
	private async readResumableMessages(
		cline: ClineCore,
		sessionId: string,
	): Promise<Awaited<ReturnType<ClineCore["readMessages"]>>> {
		const live = cline.readLiveMessages;
		if (typeof live === "function") {
			const messages = await live.call(cline, sessionId).catch(() => undefined);
			if (Array.isArray(messages) && messages.length > 0) return messages;
		}
		return cline.readMessages(sessionId);
	}

	/**
	 * Rebuilds the session runtime under the same session id in the hub's session host, seeded
	 * with its transcript. Used to adopt a persisted session (created by another client, e.g. the
	 * VS Code extension) so subsequent `send`/`abort`/`stop`/connection updates and approval
	 * routing work exactly like for hub-created sessions, and to switch the mode of a hosted
	 * session (see {@link switchSessionModeIfNeeded}).
	 */
	private async resumeSessionInHub(cline: ClineCore, input: ResumeSessionInput): Promise<void> {
		const sessionId = input.sessionId;
		const record = input.record ?? (await this.fetchSessionRecord(cline, sessionId));
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		const messages = await this.readResumableMessages(cline, sessionId);
		if (!Array.isArray(messages) || messages.length === 0) {
			throw new ProtocolError(
				"rpc_failed",
				`Session ${sessionId} has no persisted transcript to resume in the hub.`,
			);
		}
		const providerId =
			input.providerId ??
			(typeof record.provider === "string" && record.provider.length > 0
				? record.provider
				: undefined);
		const modelId =
			input.modelId ??
			(typeof record.model === "string" && record.model.length > 0 ? record.model : undefined);
		if (providerId === undefined || modelId === undefined) {
			throw new ProtocolError(
				"rpc_failed",
				`Session ${sessionId} has no recorded provider/model to resume with.`,
			);
		}
		const existingMetadata = isRecord(record.metadata) ? record.metadata : {};
		const workspaceRoot =
			typeof record.workspaceRoot === "string" && record.workspaceRoot.length > 0
				? record.workspaceRoot
				: this.workspaceRoot;
		const cwd =
			typeof record.cwd === "string" && record.cwd.length > 0 ? record.cwd : workspaceRoot;
		const source =
			typeof record.source === "string" && record.source.length > 0 ? record.source : "web";
		const mode = input.mode ?? (existingMetadata.mode === "plan" ? "plan" : "act");
		const reasonLevel = input.reasonLevel ?? normalizeReasonEffort(existingMetadata.reasonLevel);
		// Mode-switch rebuilds keep the session's own auto-approve policy; adopting a session
		// owned by another client always requires browser approval.
		const autoApproveTools =
			input.preserveToolPolicy === true && existingMetadata.autoApproveTools === true;
		const config: ClineCoreStartInput["config"] = {
			sessionId,
			workspaceRoot,
			cwd,
			providerId,
			modelId,
			mode,
			systemPrompt:
				typeof existingMetadata.systemPrompt === "string" ? existingMetadata.systemPrompt : "",
			...reasoningConfigFor(reasonLevel),
			enableTools: true,
			enableSpawnAgent: true,
			enableAgentTeams: false,
			teamName: "cline-remote",
			missionLogIntervalSteps: MISSION_LOG_INTERVAL_STEPS,
			missionLogIntervalMs: MISSION_LOG_INTERVAL_MS,
			checkpoint: { enabled: true },
		};
		if (typeof existingMetadata.maxIterations === "number") {
			config.maxIterations = existingMetadata.maxIterations;
		}
		this.logger.info("resuming session in the Cline hub", {
			sessionId,
			providerId,
			modelId,
			mode,
			source,
			messages: messages.length,
		});
		const result = await cline.start({
			source,
			interactive: true,
			initialMessages: messages,
			config,
			toolPolicies: { "*": { autoApprove: autoApproveTools } },
			sessionMetadata: {
				...existingMetadata,
				source,
				mode,
				autoApproveTools,
				...(reasonLevel !== undefined ? { reasonLevel } : {}),
			},
		});
		this.hubManagedSessions.add(result?.sessionId ?? sessionId);
	}

	/**
	 * Adopts a session another Cline client runs (e.g. the VS Code extension) into the Hub without
	 * sending a prompt, so subsequent web turns stream their events (including reasoning) through
	 * the Hub. No-op when the Hub already hosts the session; refuses while another client is
	 * mid-turn to avoid two writers.
	 */
	async takeOverSession(sessionId: string): Promise<void> {
		const cline = this.requireCline();
		try {
			// An empty connection update succeeds only for sessions the hub's host owns.
			await cline.updateSessionConnection(sessionId, {});
			this.hubManagedSessions.add(sessionId);
			return;
		} catch (error) {
			if (!isHubSessionNotFound(error)) throw error;
		}
		const record = (await cline.get(sessionId).catch(() => undefined)) as
			| SessionRecordLike
			| undefined;
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		if (record.status === "running") {
			throw new ProtocolError(
				"rpc_failed",
				`Session ${sessionId} is running in another client; wait for the current turn to finish before taking it over.`,
			);
		}
		await this.resumeSessionInHub(cline, { sessionId, record });
	}

	async abort(sessionId: string): Promise<void> {
		try {
			await this.requireCline().abort(sessionId);
		} catch (error) {
			if (isHubSessionNotFound(error)) {
				this.logger.debug("ignoring abort for unhosted session", { sessionId });
				return;
			}
			throw error;
		}
	}

	async stopSession(sessionId: string): Promise<void> {
		try {
			await this.requireCline().stop(sessionId);
		} catch (error) {
			if (!isHubSessionNotFound(error)) throw error;
			this.logger.debug("ignoring stop for unhosted session", { sessionId });
		}
		// The hub released the runtime: an external client may resume this session, so let the
		// watcher mirror it again.
		this.hubManagedSessions.delete(sessionId);
	}

	async deleteSession(sessionId: string): Promise<boolean> {
		return this.requireCline().delete(sessionId);
	}

	async updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void> {
		const cline = this.requireCline();
		const existing = await cline.get(sessionId);
		const current =
			existing?.metadata !== undefined && isRecord(existing.metadata) ? existing.metadata : {};
		await cline.update(sessionId, { metadata: { ...current, ...metadata } });
	}

	async providerCatalog(): Promise<{
		providers: ProviderCatalogItem[];
		lastUsed?: { providerId?: string; modelId?: string };
		defaults?: ProviderCatalogDefaults;
	}> {
		const settings = this.requireProviderSettings();
		const catalog = await listLocalProviders(settings);
		const settingsByProvider: Record<string, ProviderSettingsSlice | undefined> = {};
		const providers = catalog.providers.map((item) => {
			const view = mapProviderCatalogItem(item);
			// Per-provider model/reasoning currently configured in providers.json (where the VS Code
			// extension stores its selection).
			const slice = providerSettingsSlice(settings.getProviderSettings(item.id));
			if (slice !== undefined) settingsByProvider[item.id] = slice;
			if (typeof slice?.model === "string") view.currentModelId = slice.model;
			const reasoning = mapProviderReasoningSettings(slice?.reasoning);
			if (reasoning !== undefined) view.currentReasoning = reasoning;
			return view;
		});
		const result: {
			providers: ProviderCatalogItem[];
			lastUsed?: { providerId?: string; modelId?: string };
			defaults?: ProviderCatalogDefaults;
		} = { providers };
		const last = settings.getLastUsedProviderSettings();
		let lastUsed: { providerId?: string; modelId?: string } | undefined;
		if (last !== undefined) {
			lastUsed = {};
			if (typeof last.provider === "string" && last.provider.length > 0) {
				lastUsed.providerId = last.provider;
			}
			if (typeof last.model === "string" && last.model.length > 0) {
				lastUsed.modelId = last.model;
			}
			result.lastUsed = lastUsed;
		}
		const defaults = buildProviderDefaults({
			globalState: readGlobalState(this.resolveDataDir()),
			providerSettings: settingsByProvider,
			...(lastUsed !== undefined ? { lastUsed } : {}),
		});
		if (defaults !== undefined) result.defaults = defaults;
		return result;
	}

	async providerModels(providerId: string): Promise<ProviderModelView[]> {
		const settings = this.requireProviderSettings();
		const config = settings.getProviderConfig(providerId);
		const { models } = await getLocalProviderModels(providerId, config);
		return models.map(mapProviderModel);
	}

	async listWorkspaceFiles(params: WorkspaceFilesParams): Promise<string[]> {
		const workspaceRoot = await resolveWorkspaceRoot(params.workspaceRoot, {
			configured: this.workspaces,
		});
		let files: Set<string>;
		try {
			// Cline's own file index (`rg --files --hidden` with a walk fallback, 15 s cache) so
			// `@` suggestions match exactly the files Core will resolve mentions against.
			files = await getFileIndex(workspaceRoot);
		} catch (error) {
			this.logger.debug("failed to index workspace files", {
				workspaceRoot,
				err: messageOf(error),
			});
			return [];
		}
		return filterWorkspaceFiles(files, params.query, params.limit);
	}

	async listWorkspaceCommands(params: WorkspaceCommandsParams): Promise<WorkspaceCommandView[]> {
		const workspaceRoot = await resolveWorkspaceRoot(params.workspaceRoot, {
			configured: this.workspaces,
		});
		return discoverWorkspaceCommands(workspaceRoot);
	}

	setApprovalHandler(handler: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>): void {
		this.approvalHandler = handler;
	}
}
