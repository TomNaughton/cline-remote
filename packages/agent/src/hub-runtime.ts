import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
	ClineCoreStartInput,
	CoreSettingsItem as CoreSettingsItemCore,
	CoreSettingsSnapshot as CoreSettingsSnapshotCore,
	CoreSettingsToggleInput,
	ProviderListItem,
	ProviderModel,
	ToolApprovalRequest,
	ToolApprovalResult,
} from "@cline/core";
import {
	ClineCore,
	CORE_BUILD_VERSION,
	cancelLocalModelPull,
	createForkSessionMetadata,
	createHubMcpApi,
	createHubProvidersApi,
	ensureDetachedHubServer,
	getFileIndex,
	getLocalModelsStatus,
	getLocalProviderModels,
	HubUIClient,
	LOCAL_RUNTIME_BACKENDS,
	listLocalProviders,
	NodeHubClient,
	normalizeHubWebSocketUrl,
	ProviderSettingsManager,
	probeHubServer,
	readHubDiscovery,
	resolveCompatibleLocalHubUrl,
	resolveProductionHubOwnerContext,
	resolveSharedHubOwnerContext,
	startLocalModelPull,
} from "@cline/core";
import {
	type AccountInfo,
	type AgentRpcParams,
	type AgentRpcResult,
	type ChatMessage,
	type CheckpointView,
	type CompactionSettings,
	type ConnectorChannel,
	type ConnectorStartResult,
	type CorePluginContributions,
	type CoreSettingsItem,
	type CoreSettingsMutationResult,
	type CoreSettingsSnapshot,
	type CoreSettingsType,
	type LocalActionResult,
	type LocalModelsStatusView,
	type LocalPullProgress,
	type LocalRuntimeId,
	type McpServerInput,
	type McpServerTransportView,
	type McpServerView,
	type PendingPromptView,
	type PluginCommandResult,
	type PluginCommandView,
	type PluginStatusView,
	ProtocolError,
	type ProviderCatalogDefaults,
	type ProviderCatalogItem,
	type ProviderModelView,
	type ProviderReasoningSettings,
	type ProviderSettingsView,
	type ReasonLevel,
	type RecommendedModels,
	type ScheduleExecutionView,
	type ScheduleInput,
	type ScheduleStats,
	type ScheduleUpcomingRun,
	type ScheduleUpdateInput,
	type ScheduleView,
	type SendParams,
	type SessionCheckpoints,
	type SessionPluginIssue,
	type SessionSearchHit,
	type SessionSearchParams,
	type SessionSummary,
	type StartSessionParams,
	type Usage,
	type WorkspaceCommandsParams,
	type WorkspaceCommandView,
	type WorkspaceFilesParams,
} from "@cline-remote/protocol";
import { AGENT_EXIT } from "./connection.js";
import {
	asConnectorsHubCommandClient,
	type ConnectorsManager,
	createConnectorsManager,
} from "./connectors.js";
import { mapPendingPrompts, normalizeCoreSessionEvent } from "./event-normalizer.js";
import { ExternalSessionWatcher } from "./external-session-watcher.js";
import {
	createLocalModelsManager,
	type LocalModelsCoreApi,
	type LocalModelsManager,
} from "./local-models.js";
import type { AgentLogger } from "./logger.js";
import { createHubMcpAuthorize, createMcpManager, type McpManager } from "./mcp.js";
import {
	asPluginsHubCommandClient,
	createPluginsManager,
	type PluginsManager,
	toPluginCommandCatalog,
	toPluginCommandResult,
	toSessionPluginIssues,
} from "./plugins.js";
import {
	buildProviderDefaults,
	defaultClineDataDir,
	normalizeReasonEffort,
	type ProviderSettingsSlice,
	readGlobalState,
} from "./provider-defaults.js";
import {
	asProvidersHubCommandClient,
	createProvidersManager,
	fetchAccountInfo,
	type ProvidersHubApi,
	type ProvidersManager,
} from "./providers.js";
import type {
	AgentRuntime,
	AgentRuntimeInfo,
	AskQuestionRequest,
	NormalizedSessionEvent,
} from "./runtime.js";
import {
	asScheduleHubCommandClient,
	createHubScheduleApi,
	createSchedulesManager,
	type SchedulesManager,
} from "./schedules.js";
import {
	buildSessionStartInput,
	MISSION_LOG_INTERVAL_MS,
	MISSION_LOG_INTERVAL_STEPS,
	reasoningConfigFor,
} from "./session-input.js";
import { createSettingEntry } from "./settings-authoring.js";
import { emptySlashCommandMessage, resolveSlashCommand } from "./slash-commands.js";
import { mapHistoryToChatMessages } from "./transcript.js";
import { resolveWorkspaceRoot } from "./workspace-access.js";
import { listWorkspaceCommands as discoverWorkspaceCommands } from "./workspace-commands.js";
import { filterWorkspaceFiles } from "./workspace-files.js";
import {
	createWorktree as createGitWorktree,
	removeWorktree as removeGitWorktree,
} from "./worktrees.js";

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
	 * Advertised shortcuts. An explicit empty list leaves workspace selection to each session.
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
const MAX_SEARCH_SNIPPET_LENGTH = 300;
/** Cap checkpoint history on the wire (the agent keeps the most recent entries). */
const MAX_CHECKPOINT_HISTORY = 50;
/** Compare caps: at most 50 files and 200 KiB per side keep a single RPC frame bounded. */
const MAX_COMPARE_FILES = 50;
const MAX_COMPARE_CONTENT_BYTES = 200 * 1024;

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

/** Maps one `CheckpointEntry`-like record to the protocol `CheckpointView`. */
function mapCheckpointView(raw: unknown): CheckpointView | undefined {
	if (!isRecord(raw)) return undefined;
	const runCount = raw.runCount;
	const createdAt = raw.createdAt;
	if (typeof runCount !== "number" || !Number.isInteger(runCount) || runCount < 1) return undefined;
	if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) return undefined;
	const view: CheckpointView = { runCount, createdAt };
	if (raw.kind === "stash" || raw.kind === "commit") view.kind = raw.kind;
	return view;
}

/** Extracts compaction settings (`{ enabled?, strategy? }`) from untrusted metadata. */
function compactionSettingsOf(raw: unknown): CompactionSettings | undefined {
	if (!isRecord(raw)) return undefined;
	const settings: CompactionSettings = {};
	if (typeof raw.enabled === "boolean") settings.enabled = raw.enabled;
	if (raw.strategy === "basic" || raw.strategy === "agentic") settings.strategy = raw.strategy;
	return Object.keys(settings).length > 0 ? settings : undefined;
}

function sameCompaction(
	a: CompactionSettings | undefined,
	b: CompactionSettings | undefined,
): boolean {
	return a?.enabled === b?.enabled && a?.strategy === b?.strategy;
}

/** Maps `session.metadata.checkpoint` to the protocol `SessionCheckpoints`, capped at 50. */
export function mapSessionCheckpoints(raw: unknown): SessionCheckpoints | undefined {
	if (!isRecord(raw)) return undefined;
	const history = Array.isArray(raw.history)
		? raw.history
				.map(mapCheckpointView)
				.filter((entry): entry is CheckpointView => entry !== undefined)
				.slice(-MAX_CHECKPOINT_HISTORY)
		: [];
	const latest = mapCheckpointView(raw.latest);
	if (latest === undefined && history.length === 0) return undefined;
	return {
		...(latest !== undefined ? { latest } : {}),
		history,
	};
}

/** Resolves the workspace directory a session's checkpoints live in. */
function sessionCwdOf(record: SessionRecordLike, fallback: string): string {
	if (typeof record.cwd === "string" && record.cwd.trim().length > 0) return record.cwd.trim();
	if (typeof record.workspaceRoot === "string" && record.workspaceRoot.trim().length > 0) {
		return record.workspaceRoot.trim();
	}
	return fallback;
}

/** Cuts a string to at most `maxBytes` UTF-8 bytes without splitting a code point. */
function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
	if (text.length === 0 || Buffer.byteLength(text, "utf8") <= maxBytes) {
		return { text, truncated: false };
	}
	const bytes = Buffer.from(text, "utf8");
	let end = maxBytes;
	// Back off over UTF-8 continuation bytes (10xxxxxx) so the cut never splits a character.
	while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
	return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

/**
 * Maps a Cline core session record (history or live) to the protocol `SessionSummary`.
 * `includeDetails` adds the original prompt and raw metadata (used by `sessions.get`; list
 * summaries stay lean by omitting them).
 */
export function mapSessionRecordToSummary(
	record: SessionRecordLike,
	options: { includeDetails?: boolean } = {},
): SessionSummary {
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
	if (typeof metadata?.autoApproveTools === "boolean") {
		summary.autoApproveTools = metadata.autoApproveTools;
	}
	if (typeof metadata?.enableTeams === "boolean") summary.enableTeams = metadata.enableTeams;
	if (typeof metadata?.enableSubagents === "boolean") {
		summary.enableSubagents = metadata.enableSubagents;
	}
	const reasonLevel = normalizeReasonEffort(metadata?.reasonLevel);
	if (reasonLevel !== undefined) summary.reasonLevel = reasonLevel;
	const compaction = compactionSettingsOf(metadata?.compaction);
	if (compaction !== undefined) summary.compaction = compaction;
	if (typeof record.workspaceRoot === "string" && record.workspaceRoot.length > 0) {
		summary.workspaceRoot = record.workspaceRoot;
	}
	if (typeof metadata?.worktreeOf === "string" && metadata.worktreeOf.length > 0) {
		summary.worktreeOf = metadata.worktreeOf;
	}
	const createdAt =
		typeof record.startedAt === "string" ? Date.parse(record.startedAt) : Number.NaN;
	if (Number.isFinite(createdAt)) summary.createdAt = createdAt;
	const updatedAt =
		typeof record.updatedAt === "string" ? Date.parse(record.updatedAt) : Number.NaN;
	if (Number.isFinite(updatedAt)) summary.updatedAt = updatedAt;
	const usage = mapUsageMetadata(metadata?.usage);
	if (usage !== undefined) summary.usage = usage;
	const checkpoints = mapSessionCheckpoints(metadata?.checkpoint);
	if (checkpoints !== undefined) summary.checkpoints = checkpoints;
	if (options.includeDetails === true) {
		if (typeof record.prompt === "string") summary.prompt = record.prompt;
		if (isRecord(record.metadata)) summary.metadata = record.metadata;
	}
	return summary;
}

function clampSearchSnippet(snippet: string): string {
	const trimmed = snippet.trim();
	if (trimmed.length <= MAX_SEARCH_SNIPPET_LENGTH) return trimmed;
	return `${trimmed.slice(0, MAX_SEARCH_SNIPPET_LENGTH - 1).trimEnd()}…`;
}

/**
 * Maps a hub `session.search` hit onto the protocol shape: the hub's internal `documentId` is
 * dropped, snippets are clamped to a readable excerpt, and malformed hits are ignored.
 */
export function mapSessionSearchHit(raw: unknown): SessionSearchHit | undefined {
	if (!isRecord(raw)) return undefined;
	const sessionId = raw.sessionId;
	if (typeof sessionId !== "string" || sessionId.length === 0) return undefined;
	const hit: SessionSearchHit = {
		sessionId,
		snippet: clampSearchSnippet(typeof raw.snippet === "string" ? raw.snippet : ""),
		role: typeof raw.role === "string" ? raw.role : "",
		ordinal: typeof raw.ordinal === "number" && Number.isFinite(raw.ordinal) ? raw.ordinal : 0,
		score: typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : 0,
	};
	if (typeof raw.title === "string" && raw.title.trim().length > 0) hit.title = raw.title.trim();
	if (typeof raw.workspaceRoot === "string" && raw.workspaceRoot.trim().length > 0) {
		hit.workspaceRoot = raw.workspaceRoot.trim();
	}
	if (typeof raw.startedAt === "string" && raw.startedAt.trim().length > 0) {
		hit.startedAt = raw.startedAt;
	}
	return hit;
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
	 * Explicit auto-approve policy for the rebuilt runtime. Callers that rebuild to switch mode
	 * or policy pass the effective value; adopting a session owned by another client omits it,
	 * which forces approvals on.
	 */
	autoApproveTools?: boolean;
	/** Explicit agent-teams flag for the rebuilt runtime; defaults to `metadata.enableTeams`. */
	enableTeams?: boolean;
	/** Explicit subagent flag for the rebuilt runtime; defaults to `metadata.enableSubagents`. */
	enableSubagents?: boolean;
	/** Explicit compaction config for the rebuilt runtime; defaults to `metadata.compaction`. */
	compaction?: CompactionSettings;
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
	delivery?: "queue" | "steer";
};

/** Builds the `cline.send` input, omitting empty/absent optional fields. */
function sendInputOf(params: SendParams): SendInput {
	const input: SendInput = {
		sessionId: params.sessionId,
		prompt: params.prompt,
		mode: params.mode,
	};
	if (params.userImages !== undefined && params.userImages.length > 0) {
		input.userImages = params.userImages;
	}
	if (params.delivery !== undefined) {
		input.delivery = params.delivery;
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
	if (typeof model.contextWindow === "number" && Number.isFinite(model.contextWindow)) {
		view.contextWindow = model.contextWindow;
	}
	// `ProviderModel` omits `maxInputTokens`, but `getLocalProviderModels` attaches it at runtime
	// for providers that report an explicit input limit.
	const raw = model as ProviderModel & { maxInputTokens?: unknown };
	if (typeof raw.maxInputTokens === "number" && Number.isFinite(raw.maxInputTokens)) {
		view.maxInputTokens = raw.maxInputTokens;
	}
	return view;
}

export function mapProviderCatalogItem(item: ProviderListItem): ProviderCatalogItem {
	const view: ProviderCatalogItem = { id: item.id, name: item.name || item.id };
	if (item.configured !== undefined) view.configured = item.configured;
	if (Array.isArray(item.modelList)) view.models = item.modelList.map(mapProviderModel);
	return view;
}

const CORE_SETTINGS_TYPES: readonly CoreSettingsType[] = [
	"skills",
	"workflows",
	"rules",
	"plugins",
	"tools",
	"mcp",
];

function isCoreSettingsType(value: unknown): value is CoreSettingsType {
	return typeof value === "string" && (CORE_SETTINGS_TYPES as readonly string[]).includes(value);
}

function mapPluginContributions(raw: unknown): CorePluginContributions | undefined {
	if (!isRecord(raw)) return undefined;
	const strings = (value: unknown): string[] =>
		Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
	const status =
		raw.inspectionStatus === "available" ||
		raw.inspectionStatus === "disabled" ||
		raw.inspectionStatus === "failed"
			? raw.inspectionStatus
			: "failed";
	return {
		inspectionStatus: status,
		capabilities: strings(raw.capabilities),
		tools: strings(raw.tools),
		skills: strings(raw.skills),
		rules: strings(raw.rules),
		hooks: strings(raw.hooks),
		commands: strings(raw.commands),
		mcpServers: strings(raw.mcpServers),
		providers: strings(raw.providers),
	};
}

/** Maps one core `CoreSettingsItem` onto the protocol shape (drops host-only fields). */
export function mapCoreSettingsItem(item: CoreSettingsItemCore): CoreSettingsItem {
	const view: CoreSettingsItem = {
		id: item.id,
		name: item.name,
		path: item.path,
		kind: item.kind,
		source: item.source,
	};
	if (typeof item.enabled === "boolean") view.enabled = item.enabled;
	if (typeof item.description === "string") view.description = item.description;
	if (typeof item.toggleable === "boolean") view.toggleable = item.toggleable;
	if (typeof item.pluginName === "string") view.pluginName = item.pluginName;
	if (typeof item.loadError === "string") view.loadError = item.loadError;
	const contributions = mapPluginContributions(item.contributions);
	if (contributions !== undefined) view.contributions = contributions;
	return view;
}

/** Maps a core `CoreSettingsSnapshot` onto the protocol snapshot shape. */
export function mapCoreSettingsSnapshot(snapshot: CoreSettingsSnapshotCore): CoreSettingsSnapshot {
	const mapList = (items: CoreSettingsItemCore[] | undefined): CoreSettingsItem[] =>
		(items ?? []).map(mapCoreSettingsItem);
	return {
		workflows: mapList(snapshot.workflows),
		rules: mapList(snapshot.rules),
		plugins: mapList(snapshot.plugins),
		skills: mapList(snapshot.skills),
		tools: mapList(snapshot.tools),
		mcp: mapList(snapshot.mcp),
	};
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
	/** Lazily-attached hub command client for Hub-only commands (`session.search`, …). */
	private nodeHub: NodeHubClient | undefined;
	private nodeHubPromise: Promise<NodeHubClient> | undefined;
	/** Lazily-created MCP management surface (hub `mcp.*` admin commands). */
	private mcpManager: McpManager | undefined;
	/** Lazily-created schedule management surface (hub `schedule.*` commands). */
	private schedulesManager: SchedulesManager | undefined;
	/** Lazily-created plugin lifecycle surface (hub `plugins.*` commands). */
	private pluginsManager: PluginsManager | undefined;
	/** Lazily-created chat connector management surface (hub `connector.*` commands). */
	private connectorsManager: ConnectorsManager | undefined;
	/** Lazily-created provider configuration surface (hub `providers.*` commands). */
	private providersManager: ProvidersManager | undefined;
	private localModelsManager: LocalModelsManager | undefined;
	private providerSettings: ProviderSettingsManager | undefined;
	private unsubscribeCline: (() => void) | undefined;
	private unsubscribeUi: (() => void) | undefined;
	private approvalHandler:
		| ((request: ToolApprovalRequest) => Promise<ToolApprovalResult>)
		| undefined;
	private questionHandler: ((request: AskQuestionRequest) => Promise<string>) | undefined;
	private disposed = false;
	/** Sessions the hub hosts (live events stream from Hub); everything else is mirrored. */
	private readonly hubManagedSessions = new Set<string>();
	/**
	 * Request-level input tokens from the latest `usage.updated` per session — the approximation
	 * of the current context size shown by the context meter and attached to `turn.done`.
	 */
	private readonly lastInputTokensBySession = new Map<string, number>();
	/** Usable input budget resolved per session (from model metadata in `sessionContext`). */
	private readonly maxInputTokensBySession = new Map<string, number>();
	/** Compaction settings each hosted runtime was last built with (drives the rebuild sync). */
	private readonly appliedCompactionBySession = new Map<string, CompactionSettings>();
	private watcher: ExternalSessionWatcher | undefined;

	private constructor(opts: ClineHubRuntimeOptions, endpoint: HubEndpoint) {
		this.opts = opts;
		this.endpoint = endpoint;
		this.workspaceRoot = opts.workspaceRoot;
		this.workspaces = opts.workspaces !== undefined ? [...opts.workspaces] : [opts.workspaceRoot];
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
				toolExecutors: {
					askQuestion: (question, options, context) =>
						this.handleAskQuestion(question, options, context),
				},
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
			// Cline emits a per-request `usage` agent event before the turn's `done` event; its
			// `inputTokens` is the full request size (the context actually sent to the model).
			if (event.type === "agent_event" && event.payload.event.type === "usage") {
				const usage = event.payload.event;
				if (typeof usage.inputTokens === "number" && usage.inputTokens > 0) {
					this.lastInputTokensBySession.set(event.payload.sessionId, usage.inputTokens);
				}
			}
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
			if (normalized.event.type === "turn.done") {
				const usedTokens = this.lastInputTokensBySession.get(normalized.sessionId);
				if (usedTokens !== undefined) {
					const maxInputTokens = this.maxInputTokensBySession.get(normalized.sessionId);
					normalized.event.context = {
						usedTokens,
						...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
					};
				}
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

	/**
	 * Attaches (lazily) the hub command client used for Hub-only commands the `ClineCore` surface
	 * does not wrap (`session.search`, and future admin commands). Connect failures are not cached
	 * so a later call can retry once the hub is reachable again.
	 */
	private async getNodeHub(): Promise<NodeHubClient> {
		if (this.nodeHub) return this.nodeHub;
		if (this.nodeHubPromise) return this.nodeHubPromise;
		const { url, authToken } = this.endpoint;
		const client = new NodeHubClient({
			url,
			authToken,
			clientType: "cline-remote-agent",
			displayName: this.opts.displayName,
			workspaceRoot: this.workspaceRoot,
		});
		this.nodeHubPromise = client
			.connect()
			.then(() => {
				this.nodeHub = client;
				return client;
			})
			.catch((error) => {
				this.nodeHubPromise = undefined;
				try {
					client.close();
				} catch (closeError) {
					this.logger.debug("failed to close hub command client", { err: messageOf(closeError) });
				}
				throw error;
			});
		return this.nodeHubPromise;
	}

	/**
	 * Lazily-created MCP management service, backed by the shared hub command client
	 * (plan 18) and the hub's `mcp.servers.*` / `mcp.oauth.*` commands.
	 */
	private async getMcp(): Promise<McpManager> {
		if (this.mcpManager) return this.mcpManager;
		const nodeHub = await this.getNodeHub();
		// A concurrent caller may have created it while we awaited the hub connection.
		if (this.mcpManager) return this.mcpManager;
		const manager = createMcpManager({
			api: createHubMcpApi(nodeHub),
			authorize: createHubMcpAuthorize(nodeHub),
		});
		this.mcpManager = manager;
		return manager;
	}

	/**
	 * Lazily-created schedule management service, backed by the shared hub command client
	 * (plan 18) and the hub's `schedule.*` commands.
	 */
	private async getSchedules(): Promise<SchedulesManager> {
		if (this.schedulesManager) return this.schedulesManager;
		const nodeHub = await this.getNodeHub();
		if (this.schedulesManager) return this.schedulesManager;
		const manager = createSchedulesManager({
			api: createHubScheduleApi(asScheduleHubCommandClient(nodeHub)),
		});
		this.schedulesManager = manager;
		return manager;
	}

	/**
	 * Lazily-created plugin lifecycle service, backed by the shared hub command client
	 * (`plugins.list` / `plugins.reload`).
	 */
	private async getPlugins(): Promise<PluginsManager> {
		if (this.pluginsManager) return this.pluginsManager;
		const nodeHub = await this.getNodeHub();
		if (this.pluginsManager) return this.pluginsManager;
		const manager = createPluginsManager({ client: asPluginsHubCommandClient(nodeHub) });
		this.pluginsManager = manager;
		return manager;
	}

	/**
	 * Lazily-created chat connector management service, backed by the shared hub command client
	 * (`connector.channels` / `connector.configure` / `connector.delete_config` / start / stop).
	 */
	private async getConnectors(): Promise<ConnectorsManager> {
		if (this.connectorsManager) return this.connectorsManager;
		const nodeHub = await this.getNodeHub();
		if (this.connectorsManager) return this.connectorsManager;
		const manager = createConnectorsManager({
			client: asConnectorsHubCommandClient(nodeHub),
		});
		this.connectorsManager = manager;
		return manager;
	}

	/**
	 * Lazily-created provider configuration service, backed by the shared hub command client
	 * (`providers.list` / `providers.settings.save` / `providers.add` / `providers.models.*`).
	 */
	private async getProviders(): Promise<ProvidersManager> {
		if (this.providersManager) return this.providersManager;
		const nodeHub = await this.getNodeHub();
		if (this.providersManager) return this.providersManager;
		const manager = createProvidersManager(
			createHubProvidersApi(nodeHub) as unknown as ProvidersHubApi,
		);
		this.providersManager = manager;
		return manager;
	}

	/**
	 * Lazily-created local model manager: probes Ollama / LM Studio via `@cline/core`, tracks
	 * pull progress in memory and uses the core runtime backends for load/unload/delete.
	 * Survives hub reconnects (pull progress lives in the agent process).
	 */
	private getLocalModels(): LocalModelsManager {
		if (this.localModelsManager) return this.localModelsManager;
		const core: LocalModelsCoreApi = {
			getLocalModelsStatus,
			startLocalModelPull,
			cancelLocalModelPull,
			backends: LOCAL_RUNTIME_BACKENDS,
		};
		const manager = createLocalModelsManager({
			core,
			saveSettings: async (providerId, settings) => {
				await (await this.getProviders()).saveSettings(providerId, settings);
			},
		});
		this.localModelsManager = manager;
		return manager;
	}

	private closeNodeHub(): void {
		this.nodeHubPromise = undefined;
		this.mcpManager?.dispose();
		this.mcpManager = undefined;
		this.schedulesManager = undefined;
		this.pluginsManager = undefined;
		this.connectorsManager = undefined;
		this.providersManager = undefined;
		const client = this.nodeHub;
		this.nodeHub = undefined;
		if (!client) return;
		try {
			client.close();
		} catch (error) {
			this.logger.debug("failed to close hub command client", { err: messageOf(error) });
		}
	}

	/** Closes the current hub clients and re-runs {@link initialize} against the current endpoint. */
	private async reattach(): Promise<void> {
		this.watcher?.stop();
		this.watcher = undefined;
		this.hubManagedSessions.clear();
		this.closeNodeHub();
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
		this.closeNodeHub();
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

	/**
	 * Capability adapter for Cline's `ask_question` tool. A missing or failing handler resolves with
	 * a blank answer, which the runtime reports to the model as "the user did not answer".
	 */
	private async handleAskQuestion(
		question: string,
		options: string[],
		context: { sessionId?: string },
	): Promise<string> {
		const handler = this.questionHandler;
		if (!handler) return "";
		try {
			return await handler({
				sessionId: context.sessionId ?? "",
				question,
				options,
			});
		} catch (error) {
			this.logger.debug("question handler failed", { err: messageOf(error) });
			return "";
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
		return record ? mapSessionRecordToSummary(record, { includeDetails: true }) : undefined;
	}

	/**
	 * Ranked transcript-content search through the hub's session index (`session.search`).
	 * Any hub error (no index, older hub, disconnected) surfaces as `rpc_failed` with "search
	 * unavailable" so the web falls back to its local sidebar filter.
	 */
	async searchSessions(params: SessionSearchParams): Promise<SessionSearchHit[]> {
		const payload: Record<string, unknown> = { query: params.query };
		if (params.limit !== undefined) payload.limit = params.limit;
		if (params.workspaceRoot !== undefined && params.workspaceRoot.length > 0) {
			payload.workspaceRoot = params.workspaceRoot;
		}
		let rawHits: unknown;
		try {
			const nodeHub = await this.getNodeHub();
			const reply = await nodeHub.command("session.search", payload);
			rawHits = reply.payload?.hits;
		} catch (error) {
			this.logger.debug("hub session search failed", {
				query: params.query,
				err: messageOf(error),
			});
			throw new ProtocolError("rpc_failed", "Session search unavailable on this hub.");
		}
		if (!Array.isArray(rawHits)) return [];
		const hits: SessionSearchHit[] = [];
		for (const raw of rawHits) {
			const hit = mapSessionSearchHit(raw);
			if (hit !== undefined) hits.push(hit);
		}
		return hits;
	}

	async readMessages(sessionId: string): Promise<ChatMessage[]> {
		const messages = await this.requireCline().readMessages(sessionId);
		return mapHistoryToChatMessages(messages);
	}

	async startSession(
		params: StartSessionParams,
		ctx: { notify: (text: string) => void },
	): Promise<{ sessionId: string; pluginIssues?: SessionPluginIssue[] }> {
		const cline = this.requireCline();
		const requestedWorkspaceRoot = await resolveWorkspaceRoot(params.workspaceRoot, {
			configured: this.workspaces,
		});
		const resolved = resolveSlashCommand({ prompt: params.prompt, mode: params.mode });
		if (resolved.command !== undefined && resolved.prompt.trim().length === 0) {
			throw new ProtocolError("invalid_params", emptySlashCommandMessage(resolved.command));
		}
		// `worktree: true` creates a detached worktree from the requested workspace and runs the
		// session there, leaving the main checkout untouched (CLI `--worktree` equivalent).
		let workspaceRoot = requestedWorkspaceRoot;
		let worktreeOf: string | undefined;
		if (params.worktree === true) {
			try {
				const created = await createGitWorktree(requestedWorkspaceRoot, params.worktreeName, {
					dataDir: this.resolveDataDir(),
				});
				workspaceRoot = created.path;
				worktreeOf = requestedWorkspaceRoot;
			} catch (error) {
				ctx.notify(`Failed to create worktree: ${messageOf(error)}`);
				throw error;
			}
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
			...(worktreeOf !== undefined ? { worktreeOf } : {}),
		});
		let sessionId: string;
		let pluginIssues: SessionPluginIssue[] = [];
		try {
			const result = await cline.start(input);
			sessionId = result.sessionId;
			pluginIssues = toSessionPluginIssues(result.pluginIssues);
		} catch (error) {
			const message = messageOf(error);
			if (worktreeOf !== undefined && /trust/i.test(message)) {
				const wrapped = new ProtocolError(
					"rpc_failed",
					`${message} — worktree ${workspaceRoot} (from ${worktreeOf}) must be trusted by Cline before tools can run in it: add that path to ~/.cline/data/settings/trusted-workspaces.json.`,
				);
				ctx.notify(`Failed to start session: ${wrapped.message}`);
				throw wrapped;
			}
			ctx.notify(`Failed to start session: ${message}`);
			throw error;
		}
		this.hubManagedSessions.add(sessionId);
		this.recordAppliedCompaction(sessionId, params.compaction);
		// The initial turn runs in the background; its events stream through `subscribe`.
		void this.sendTurn(cline, {
			sessionId,
			prompt: startParams.prompt,
			mode: startParams.mode,
			...(startParams.userImages !== undefined && startParams.userImages.length > 0
				? { userImages: startParams.userImages }
				: {}),
		}).catch(() => {
			// `sendTurn` already emitted a `turn.error` event for subscribers.
		});
		return {
			sessionId,
			...(pluginIssues.length > 0 ? { pluginIssues } : {}),
		};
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
		await this.syncSessionRuntimeIfNeeded(cline, effective, record);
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
					...(effective.autoApproveTools !== undefined
						? { autoApproveTools: effective.autoApproveTools }
						: {}),
					...(effective.enableTeams !== undefined ? { enableTeams: effective.enableTeams } : {}),
					...(effective.enableSubagents !== undefined
						? { enableSubagents: effective.enableSubagents }
						: {}),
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

	/**
	 * The hub's pending-prompt service (`cline.pendingPrompts`). Older core builds do not expose
	 * it, which surfaces as a clear `rpc_failed` the web can degrade on.
	 */
	private requirePendingPrompts(cline: ClineCore): ClineCore["pendingPrompts"] {
		const api = cline.pendingPrompts as ClineCore["pendingPrompts"] | undefined;
		if (!api || typeof api.list !== "function" || typeof api.steerFirst !== "function") {
			throw new ProtocolError(
				"rpc_failed",
				"Pending prompts are not supported by this hub runtime.",
			);
		}
		return api;
	}

	async listPendingPrompts(sessionId: string): Promise<PendingPromptView[]> {
		const api = this.requirePendingPrompts(this.requireCline());
		const prompts = await api.list({ sessionId });
		return mapPendingPrompts(prompts);
	}

	async steerPendingPrompt(sessionId: string, promptId?: string): Promise<PendingPromptView[]> {
		const api = this.requirePendingPrompts(this.requireCline());
		if (promptId === undefined) {
			const result = await api.steerFirst({ sessionId });
			return mapPendingPrompts(result.prompts);
		}
		// `steerFirst` atomically steers the queue head; a non-head prompt is promoted by marking
		// its delivery as `steer` (the runtime decides when the current step yields).
		const prompts = await api.list({ sessionId });
		const head = prompts[0];
		if (head === undefined || head.id === promptId) {
			const result = await api.steerFirst({ sessionId });
			return mapPendingPrompts(result.prompts);
		}
		const result = await api.update({ sessionId, promptId, delivery: "steer" });
		return mapPendingPrompts(result.prompts);
	}

	async updatePendingPrompt(
		sessionId: string,
		promptId: string,
		updates: { prompt?: string; mode?: "act" | "plan"; delivery?: "queue" | "steer" },
	): Promise<PendingPromptView[]> {
		const api = this.requirePendingPrompts(this.requireCline());
		const result = await api.update({
			sessionId,
			promptId,
			...(updates.prompt !== undefined ? { prompt: updates.prompt } : {}),
			...(updates.mode !== undefined ? { mode: updates.mode } : {}),
			...(updates.delivery !== undefined ? { delivery: updates.delivery } : {}),
		});
		return mapPendingPrompts(result.prompts);
	}

	async removePendingPrompt(sessionId: string, promptId: string): Promise<PendingPromptView[]> {
		const api = this.requirePendingPrompts(this.requireCline());
		const result = await api.delete({ sessionId, promptId });
		return mapPendingPrompts(result.prompts);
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
	 * `@cline/core` bakes `mode` and the tool policy into the session runtime when it is built
	 * (system prompt with the plan/act instructions plus the mode's tool set — plan mode
	 * disables the editor tool and installs the read-only `run_commands` guard; tool approvals
	 * follow `toolPolicies`). The per-turn `mode` on `run.start` only wraps the user message in
	 * `<user_input mode="…">`, and `session.update_connection` has no policy fields, so
	 * switching the mode or the auto-approve policy of a hosted session requires rebuilding its
	 * runtime under the same session id, seeded with the live transcript.
	 */
	private async syncSessionRuntimeIfNeeded(
		cline: ClineCore,
		params: SendParams,
		record: SessionRecordLike | undefined,
	): Promise<void> {
		if (record === undefined) return;
		const existingMetadata = isRecord(record.metadata) ? record.metadata : {};
		const currentMode = existingMetadata.mode === "plan" ? "plan" : "act";
		const modeChanged = currentMode !== params.mode;
		const currentAutoApprove = existingMetadata.autoApproveTools === true;
		const policyChanged =
			params.autoApproveTools !== undefined && params.autoApproveTools !== currentAutoApprove;
		// Agent teams / subagent flags are baked into the runtime config at start too.
		const currentEnableTeams = existingMetadata.enableTeams === true;
		const teamsChanged =
			params.enableTeams !== undefined && params.enableTeams !== currentEnableTeams;
		const currentEnableSubagents = existingMetadata.enableSubagents === true;
		const subagentsChanged =
			params.enableSubagents !== undefined && params.enableSubagents !== currentEnableSubagents;
		// `setCompaction` persists `metadata.compaction` before the next turn; the hosted runtime
		// keeps the config it was built with, so a mismatch triggers the one-time rebuild.
		const desiredCompaction = compactionSettingsOf(existingMetadata.compaction);
		const compactionChanged = !sameCompaction(
			this.appliedCompactionBySession.get(params.sessionId),
			desiredCompaction,
		);
		if (
			!modeChanged &&
			!policyChanged &&
			!compactionChanged &&
			!teamsChanged &&
			!subagentsChanged
		) {
			return;
		}
		const nextAutoApprove = params.autoApproveTools ?? currentAutoApprove;
		const nextEnableTeams = params.enableTeams ?? currentEnableTeams;
		const nextEnableSubagents = params.enableSubagents ?? currentEnableSubagents;
		try {
			await this.resumeSessionInHub(cline, {
				sessionId: params.sessionId,
				mode: params.mode,
				autoApproveTools: nextAutoApprove,
				enableTeams: nextEnableTeams,
				enableSubagents: nextEnableSubagents,
				record,
				...(params.providerId !== undefined ? { providerId: params.providerId } : {}),
				...(params.modelId !== undefined ? { modelId: params.modelId } : {}),
				...(params.reasonLevel !== undefined ? { reasonLevel: params.reasonLevel } : {}),
			});
		} catch (error) {
			this.emitTurnError(params.sessionId, error, "failed to sync session runtime");
			throw error;
		}
		const metadataUpdate: Record<string, unknown> = {};
		if (modeChanged) metadataUpdate.mode = params.mode;
		if (policyChanged) metadataUpdate.autoApproveTools = nextAutoApprove;
		if (teamsChanged) metadataUpdate.enableTeams = nextEnableTeams;
		if (subagentsChanged) metadataUpdate.enableSubagents = nextEnableSubagents;
		if (Object.keys(metadataUpdate).length === 0) return;
		await this.updateSessionMetadata(params.sessionId, metadataUpdate).catch((error) => {
			this.logger.debug("failed to persist session runtime metadata", {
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
	 * True when a persisted user message carries a real prompt (a text or image block) rather
	 * than only tool results. Used to approximate the run count for fork metadata.
	 */
	private isUserPromptMessage(message: unknown): boolean {
		if (!isRecord(message) || message.role !== "user") return false;
		const content = message.content;
		if (typeof content === "string") return content.trim().length > 0;
		if (!Array.isArray(content)) return false;
		return content.some((block) => {
			if (typeof block === "string") return block.trim().length > 0;
			if (!isRecord(block)) return false;
			if (block.type === "image" || block.type === "image_url") return true;
			return (
				block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0
			);
		});
	}

	/**
	 * Slices a transcript up to and including the message identified by `upToMessageId`. Accepts
	 * Cline message ids and the UI's `m_<index>` fallback ids (raw messages without an id).
	 */
	private sliceTranscriptForFork<T extends { id?: unknown }>(
		messages: readonly T[],
		upToMessageId: string | undefined,
	): T[] {
		if (upToMessageId === undefined) return [...messages];
		let index = messages.findIndex((message) => message.id === upToMessageId);
		if (index === -1) {
			const fallback = /^m_(\d+)$/.exec(upToMessageId);
			if (fallback !== null) {
				const parsed = Number(fallback[1]);
				if (Number.isInteger(parsed) && parsed >= 0 && parsed < messages.length) index = parsed;
			}
		}
		if (index === -1) {
			throw new ProtocolError(
				"invalid_params",
				`Message ${upToMessageId} was not found in the session transcript.`,
			);
		}
		return messages.slice(0, index + 1);
	}

	/** Builds the `cline.start` config shared by session resume and transcript-clone forks. */
	private buildSessionStartConfig(
		record: SessionRecordLike,
		input: {
			providerId: string;
			modelId: string;
			mode: "act" | "plan";
			reasonLevel: ReasonLevel | undefined;
			compaction: CompactionSettings | undefined;
			enableTeams: boolean;
			enableSubagents: boolean;
			existingMetadata: Record<string, unknown>;
			sessionId?: string;
		},
	): ClineCoreStartInput["config"] {
		const workspaceRoot =
			typeof record.workspaceRoot === "string" && record.workspaceRoot.length > 0
				? record.workspaceRoot
				: this.workspaceRoot;
		const cwd =
			typeof record.cwd === "string" && record.cwd.length > 0 ? record.cwd : workspaceRoot;
		const config: ClineCoreStartInput["config"] = {
			...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
			workspaceRoot,
			cwd,
			providerId: input.providerId,
			modelId: input.modelId,
			mode: input.mode,
			systemPrompt:
				typeof input.existingMetadata.systemPrompt === "string"
					? input.existingMetadata.systemPrompt
					: "",
			...reasoningConfigFor(input.reasonLevel),
			enableTools: true,
			enableSpawnAgent: input.enableSubagents,
			enableAgentTeams: input.enableTeams,
			teamName: "cline-remote",
			missionLogIntervalSteps: MISSION_LOG_INTERVAL_STEPS,
			missionLogIntervalMs: MISSION_LOG_INTERVAL_MS,
			checkpoint: { enabled: true },
			...(input.compaction !== undefined ? { compaction: { ...input.compaction } } : {}),
		};
		if (typeof input.existingMetadata.maxIterations === "number") {
			config.maxIterations = input.existingMetadata.maxIterations;
		}
		return config;
	}

	/**
	 * Rebuilds the session runtime under the same session id in the hub's session host, seeded
	 * with its transcript. Used to adopt a persisted session (created by another client, e.g. the
	 * VS Code extension) so subsequent `send`/`abort`/`stop`/connection updates and approval
	 * routing work exactly like for hub-created sessions, and to switch the mode or auto-approve
	 * policy of a hosted session (see {@link syncSessionRuntimeIfNeeded}).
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
		const source =
			typeof record.source === "string" && record.source.length > 0 ? record.source : "web";
		const mode = input.mode ?? (existingMetadata.mode === "plan" ? "plan" : "act");
		const reasonLevel = input.reasonLevel ?? normalizeReasonEffort(existingMetadata.reasonLevel);
		// Rebuilds for a mode/policy switch pass the explicit policy; adopting a session owned by
		// another client keeps its recorded policy (approval required when the field is absent).
		const autoApproveTools = input.autoApproveTools ?? existingMetadata.autoApproveTools === true;
		const enableTeams = input.enableTeams ?? existingMetadata.enableTeams === true;
		const enableSubagents = input.enableSubagents ?? existingMetadata.enableSubagents === true;
		const compaction = input.compaction ?? compactionSettingsOf(existingMetadata.compaction);
		const config = this.buildSessionStartConfig(record, {
			sessionId,
			providerId,
			modelId,
			mode,
			reasonLevel,
			compaction,
			enableTeams,
			enableSubagents,
			existingMetadata,
		});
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
				enableTeams,
				enableSubagents,
				...(reasonLevel !== undefined ? { reasonLevel } : {}),
				...(compaction !== undefined ? { compaction } : {}),
			},
		});
		const hostedSessionId = result?.sessionId ?? sessionId;
		this.hubManagedSessions.add(hostedSessionId);
		this.recordAppliedCompaction(hostedSessionId, compaction);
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

	/**
	 * Tries the Hub's own `session.fork` command. Hubs that do not implement the handler (or
	 * reject the payload) return `undefined` so the caller falls back to cloning the transcript.
	 */
	private async forkSessionViaHub(
		sessionId: string,
		beforeRunCount: number | undefined,
	): Promise<string | undefined> {
		try {
			const nodeHub = await this.getNodeHub();
			const payload: Record<string, unknown> = { sessionId };
			if (beforeRunCount !== undefined) payload.beforeRunCount = beforeRunCount;
			const reply = await nodeHub.command("session.fork", payload);
			if (reply.ok === false) return undefined;
			const replyPayload = isRecord(reply.payload) ? reply.payload : {};
			const nested = isRecord(replyPayload.session) ? replyPayload.session : {};
			const candidate =
				typeof replyPayload.sessionId === "string" && replyPayload.sessionId.length > 0
					? replyPayload.sessionId
					: typeof nested.sessionId === "string" && nested.sessionId.length > 0
						? nested.sessionId
						: undefined;
			if (candidate === undefined) return undefined;
			this.hubManagedSessions.add(candidate);
			return candidate;
		} catch (error) {
			this.logger.debug("hub session.fork unavailable; using transcript clone", {
				sessionId,
				err: messageOf(error),
			});
			return undefined;
		}
	}

	/**
	 * Forks a session: the hub's `session.fork` command is tried first; otherwise a fresh
	 * session is started in the same workspace with the same provider/model/mode/reasoning and
	 * the transcript sliced up to `upToMessageId` (inclusive) as `initialMessages`, tagged with
	 * Cline's fork metadata. Workspace files are not copied — both sessions share the workspace.
	 */
	async forkSession(sessionId: string, upToMessageId?: string): Promise<{ sessionId: string }> {
		const cline = this.requireCline();
		const record = await this.fetchSessionRecord(cline, sessionId);
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		const fullMessages = await this.readResumableMessages(cline, sessionId);
		if (!Array.isArray(fullMessages) || fullMessages.length === 0) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} has no transcript to fork.`);
		}
		const messages = this.sliceTranscriptForFork(fullMessages, upToMessageId);
		const runs = messages.filter((message) => this.isUserPromptMessage(message)).length;
		const beforeRunCount = runs > 0 ? runs : undefined;

		const viaHub = await this.forkSessionViaHub(sessionId, beforeRunCount);
		if (viaHub !== undefined) {
			return { sessionId: viaHub };
		}

		const existingMetadata = isRecord(record.metadata) ? record.metadata : {};
		const providerId =
			typeof record.provider === "string" && record.provider.length > 0
				? record.provider
				: undefined;
		const modelId =
			typeof record.model === "string" && record.model.length > 0 ? record.model : undefined;
		if (providerId === undefined || modelId === undefined) {
			throw new ProtocolError(
				"rpc_failed",
				`Session ${sessionId} has no recorded provider/model to fork with.`,
			);
		}
		const source =
			typeof record.source === "string" && record.source.length > 0 ? record.source : "web";
		const mode = existingMetadata.mode === "plan" ? "plan" : "act";
		const reasonLevel = normalizeReasonEffort(existingMetadata.reasonLevel);
		const autoApproveTools = existingMetadata.autoApproveTools === true;
		const enableTeams = existingMetadata.enableTeams === true;
		const enableSubagents = existingMetadata.enableSubagents === true;
		const compaction = compactionSettingsOf(existingMetadata.compaction);
		const config = this.buildSessionStartConfig(record, {
			providerId,
			modelId,
			mode,
			reasonLevel,
			compaction,
			enableTeams,
			enableSubagents,
			existingMetadata,
		});
		const sessionMetadata = createForkSessionMetadata({
			metadata: {
				...existingMetadata,
				source,
				mode,
				autoApproveTools,
				enableTeams,
				enableSubagents,
				...(reasonLevel !== undefined ? { reasonLevel } : {}),
				...(compaction !== undefined ? { compaction } : {}),
			},
			forkedFromSessionId: sessionId,
			forkedAt: new Date().toISOString(),
			source,
			...(beforeRunCount !== undefined ? { beforeRunCount } : {}),
		});
		this.logger.info("forking session in the Cline hub via transcript clone", {
			sessionId,
			upToMessageId,
			messages: messages.length,
			beforeRunCount,
		});
		const result = await cline.start({
			source,
			interactive: true,
			initialMessages: messages,
			config,
			toolPolicies: { "*": { autoApprove: autoApproveTools } },
			sessionMetadata,
		});
		const forkedId =
			typeof result?.sessionId === "string" && result.sessionId.length > 0
				? result.sessionId
				: undefined;
		if (forkedId === undefined) {
			throw new ProtocolError("rpc_failed", "The hub returned no session id for the fork.");
		}
		this.hubManagedSessions.add(forkedId);
		this.recordAppliedCompaction(forkedId, compaction);
		return { sessionId: forkedId };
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
		const deleted = await this.requireCline().delete(sessionId);
		if (deleted) {
			this.lastInputTokensBySession.delete(sessionId);
			this.maxInputTokensBySession.delete(sessionId);
			this.appliedCompactionBySession.delete(sessionId);
		}
		return deleted;
	}

	/**
	 * Remembers the compaction settings a hosted runtime was built with; absence means the
	 * runtime was built with no explicit compaction config.
	 */
	private recordAppliedCompaction(
		sessionId: string,
		compaction: CompactionSettings | undefined,
	): void {
		if (compaction === undefined) {
			this.appliedCompactionBySession.delete(sessionId);
			return;
		}
		this.appliedCompactionBySession.set(sessionId, { ...compaction });
	}

	/**
	 * Resolves the usable input-token budget for a session's model from the local provider model
	 * list, mirroring core's `resolveEffectiveMaxInputTokens`: an explicit `maxInputTokens` is
	 * authoritative (clamped by the context window); a context window alone reserves a 10%
	 * request-overhead margin.
	 */
	private async resolveSessionMaxInputTokens(
		record: SessionRecordLike,
	): Promise<number | undefined> {
		const providerId =
			typeof record.provider === "string" && record.provider.length > 0
				? record.provider
				: undefined;
		const modelId =
			typeof record.model === "string" && record.model.length > 0 ? record.model : undefined;
		if (providerId === undefined || modelId === undefined || !this.providerSettings) {
			return undefined;
		}
		try {
			const config = this.providerSettings.getProviderConfig(providerId);
			const { models } = await getLocalProviderModels(providerId, config);
			const model = models.find((item) => item.id === modelId);
			if (model === undefined) return undefined;
			const raw = model as ProviderModel & { maxInputTokens?: unknown };
			const maxInputTokens =
				typeof raw.maxInputTokens === "number" &&
				Number.isFinite(raw.maxInputTokens) &&
				raw.maxInputTokens > 0
					? raw.maxInputTokens
					: undefined;
			const contextWindow =
				typeof model.contextWindow === "number" &&
				Number.isFinite(model.contextWindow) &&
				model.contextWindow > 0
					? model.contextWindow
					: undefined;
			if (maxInputTokens !== undefined) {
				return contextWindow !== undefined
					? Math.min(maxInputTokens, contextWindow)
					: maxInputTokens;
			}
			return contextWindow !== undefined ? Math.floor(contextWindow * 0.9) : undefined;
		} catch (error) {
			this.logger.debug("failed to resolve session model context window", {
				sessionId: record.sessionId,
				err: messageOf(error),
			});
			return undefined;
		}
	}

	/**
	 * Context-window meter data for a session: the last request's input tokens, the model's
	 * input budget, accumulated usage (aggregate includes teammates/subagents) and the persisted
	 * compaction sidecar summary. Every source is best effort — absent data stays omitted.
	 */
	async sessionContext(sessionId: string): Promise<AgentRpcResult<"sessions.context">> {
		const cline = this.requireCline();
		const result: AgentRpcResult<"sessions.context"> = {};
		const usedTokens = this.lastInputTokensBySession.get(sessionId);
		if (usedTokens !== undefined) result.usedTokens = usedTokens;

		const record = await this.fetchSessionRecord(cline, sessionId);
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		const maxInputTokens = await this.resolveSessionMaxInputTokens(record);
		if (maxInputTokens !== undefined) {
			result.maxInputTokens = maxInputTokens;
			this.maxInputTokensBySession.set(sessionId, maxInputTokens);
		}

		const getAccumulatedUsage = cline.getAccumulatedUsage as
			| ClineCore["getAccumulatedUsage"]
			| undefined;
		if (typeof getAccumulatedUsage === "function") {
			const summary = await getAccumulatedUsage.call(cline, sessionId).catch(() => undefined);
			const aggregateUsage = mapUsageMetadata(summary?.aggregateUsage ?? summary?.usage);
			if (aggregateUsage !== undefined) result.aggregateUsage = aggregateUsage;
		}

		const readCompactionState = cline.readSessionCompactionState as
			| ClineCore["readSessionCompactionState"]
			| undefined;
		if (typeof readCompactionState === "function") {
			const state = await readCompactionState.call(cline, sessionId).catch(() => undefined);
			if (state !== undefined) {
				const compaction: NonNullable<AgentRpcResult<"sessions.context">["compaction"]> = {};
				if (typeof state.updated_at === "string" && state.updated_at.length > 0) {
					compaction.updatedAt = state.updated_at;
				}
				if (
					typeof state.source_message_count === "number" &&
					Number.isFinite(state.source_message_count)
				) {
					compaction.sourceMessageCount = state.source_message_count;
				}
				if (Object.keys(compaction).length > 0) result.compaction = compaction;
			}
		}
		return result;
	}

	/**
	 * Persists compaction settings in `metadata.compaction` (merging with recorded values). The
	 * existing runtime keeps its config until {@link syncSessionRuntimeIfNeeded} rebuilds it
	 * before the next turn.
	 */
	async setCompaction(sessionId: string, settings: CompactionSettings): Promise<void> {
		const cline = this.requireCline();
		const record = await this.fetchSessionRecord(cline, sessionId);
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		const existingMetadata = isRecord(record.metadata) ? record.metadata : {};
		const next: CompactionSettings = {
			...(compactionSettingsOf(existingMetadata.compaction) ?? {}),
		};
		if (settings.enabled !== undefined) next.enabled = settings.enabled;
		if (settings.strategy !== undefined) next.strategy = settings.strategy;
		await this.updateSessionMetadata(sessionId, { compaction: next });
		this.logger.debug("persisted compaction settings; next turn rebuilds the runtime", {
			sessionId,
			compaction: next,
		});
	}

	/**
	 * Edits a session via `cline.update`: title/prompt pass through (null clears), metadata is
	 * merged into the existing metadata so partial updates never drop recorded fields.
	 */
	async updateSession(
		sessionId: string,
		fields: {
			title?: string | null;
			prompt?: string | null;
			metadata?: Record<string, unknown> | null;
		},
	): Promise<void> {
		const cline = this.requireCline();
		const update: {
			title?: string | null;
			prompt?: string | null;
			metadata?: Record<string, unknown> | null;
		} = {};
		if (fields.title !== undefined) update.title = fields.title;
		if (fields.prompt !== undefined) update.prompt = fields.prompt;
		if (fields.metadata !== undefined) {
			if (fields.metadata === null) {
				update.metadata = null;
			} else {
				const existing = await cline.get(sessionId);
				const current =
					existing?.metadata !== undefined && isRecord(existing.metadata) ? existing.metadata : {};
				update.metadata = { ...current, ...fields.metadata };
			}
		}
		await cline.update(sessionId, update);
	}

	async updateSessionMetadata(sessionId: string, metadata: Record<string, unknown>): Promise<void> {
		await this.updateSession(sessionId, { metadata });
	}

	/**
	 * Compares the workspace against `runCount`'s checkpoint via `cline.compareCheckpoint`, applying
	 * the wire caps (≤ 50 files, ≤ 200 KiB per side) and reporting `truncated` when anything was
	 * cut. Requires git + a trusted workspace on the agent machine (Cline's own constraint).
	 */
	async compareCheckpoint(
		sessionId: string,
		runCount: number,
	): Promise<AgentRpcResult<"sessions.compareCheckpoint">> {
		const cline = this.requireCline();
		const record = await this.fetchSessionRecord(cline, sessionId);
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		const cwd = sessionCwdOf(record, this.workspaceRoot);
		let result: Awaited<ReturnType<ClineCore["compareCheckpoint"]>>;
		try {
			result = await cline.compareCheckpoint({ sessionId, checkpointRunCount: runCount, cwd });
		} catch (error) {
			throw new ProtocolError("rpc_failed", `Checkpoint compare failed: ${messageOf(error)}`);
		}
		const checkpoint = mapCheckpointView(result.checkpoint);
		if (checkpoint === undefined) {
			throw new ProtocolError("rpc_failed", "Checkpoint compare returned no checkpoint.");
		}
		const allDiffs = Array.isArray(result.diffs) ? result.diffs : [];
		let truncated = allDiffs.length > MAX_COMPARE_FILES;
		const diffs = allDiffs.slice(0, MAX_COMPARE_FILES).map((diff) => {
			const left = truncateUtf8(
				typeof diff.leftContent === "string" ? diff.leftContent : "",
				MAX_COMPARE_CONTENT_BYTES,
			);
			const right = truncateUtf8(
				typeof diff.rightContent === "string" ? diff.rightContent : "",
				MAX_COMPARE_CONTENT_BYTES,
			);
			if (left.truncated || right.truncated) truncated = true;
			return {
				filePath: diff.filePath,
				leftContent: left.text,
				rightContent: right.text,
			};
		});
		return {
			checkpoint,
			cwd: typeof result.cwd === "string" && result.cwd.length > 0 ? result.cwd : cwd,
			diffs,
			truncated,
		};
	}

	/**
	 * Restores files and/or messages from a checkpoint via `cline.restore`. A messages restore
	 * forks a new session (`sessionId` in the result) so the web can navigate to it; the local
	 * hub-managed session set is refreshed for the restored/forked id.
	 */
	async restoreCheckpoint(
		sessionId: string,
		runCount: number,
		restore: { messages?: boolean; workspace?: boolean },
	): Promise<AgentRpcResult<"sessions.restoreCheckpoint">> {
		const cline = this.requireCline();
		const record = await this.fetchSessionRecord(cline, sessionId);
		if (record === undefined) {
			throw new ProtocolError("rpc_failed", `Session ${sessionId} was not found.`);
		}
		const cwd = sessionCwdOf(record, this.workspaceRoot);
		let result: Awaited<ReturnType<ClineCore["restore"]>>;
		try {
			result = await cline.restore({
				sessionId,
				checkpointRunCount: runCount,
				restore,
				cwd,
			});
		} catch (error) {
			throw new ProtocolError("rpc_failed", `Checkpoint restore failed: ${messageOf(error)}`);
		}
		const resultSessionId =
			typeof result.sessionId === "string" && result.sessionId.length > 0
				? result.sessionId
				: undefined;
		this.hubManagedSessions.add(resultSessionId ?? sessionId);
		const response: AgentRpcResult<"sessions.restoreCheckpoint"> = { restored: true };
		if (resultSessionId !== undefined) response.sessionId = resultSessionId;
		if (Array.isArray(result.messages)) {
			response.messages = mapHistoryToChatMessages(result.messages);
		}
		return response;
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

	async providerDetail(providerId: string): Promise<ProviderSettingsView> {
		return (await this.getProviders()).detail(providerId);
	}

	async saveProviderSettings(
		providerId: string,
		settings: Record<string, unknown>,
	): Promise<{ saved: boolean; enabled: boolean }> {
		return (await this.getProviders()).saveSettings(providerId, settings);
	}

	async addProvider(providerId: string): Promise<{ providerId: string; modelsCount: number }> {
		return (await this.getProviders()).add(providerId);
	}

	async updateProviderModels(
		providerId: string,
		models: string[],
	): Promise<{ providerId: string; modelsCount: number }> {
		return (await this.getProviders()).updateModels(providerId, models);
	}

	async recommendedProviderModels(): Promise<RecommendedModels> {
		return (await this.getProviders()).recommendedModels();
	}

	async accountCurrent(): Promise<AccountInfo> {
		const nodeHub = await this.getNodeHub();
		return fetchAccountInfo(asProvidersHubCommandClient(nodeHub));
	}

	async localModelsStatus(runtime?: LocalRuntimeId): Promise<LocalModelsStatusView> {
		return this.getLocalModels().status(runtime);
	}

	async startLocalModelPull(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress> {
		return this.getLocalModels().pull(runtime, model);
	}

	async localModelPullProgress(runtime: LocalRuntimeId, model: string): Promise<LocalPullProgress> {
		return this.getLocalModels().pullProgress(runtime, model);
	}

	async cancelLocalModelPull(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		return this.getLocalModels().cancelPull(runtime, model);
	}

	async loadLocalModel(
		runtime: LocalRuntimeId,
		model: string,
		contextLength?: number,
	): Promise<LocalActionResult> {
		return this.getLocalModels().load(runtime, model, contextLength);
	}

	async unloadLocalModel(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		return this.getLocalModels().unload(runtime, model);
	}

	async deleteLocalModel(runtime: LocalRuntimeId, model: string): Promise<LocalActionResult> {
		return this.getLocalModels().delete(runtime, model);
	}

	async setLocalModelServer(
		runtime: LocalRuntimeId,
		serverUrl?: string,
		apiKey?: string,
	): Promise<LocalActionResult> {
		return this.getLocalModels().setServer(runtime, serverUrl, apiKey);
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

	/** Creates a detached worktree under `~/.cline/worktrees/` from the repo at `workspaceRoot`. */
	async createWorktree(
		params: AgentRpcParams<"workspace.createWorktree">,
	): Promise<AgentRpcResult<"workspace.createWorktree">> {
		const repoRoot = await resolveWorkspaceRoot(params.workspaceRoot, {
			configured: this.workspaces,
		});
		return createGitWorktree(repoRoot, params.name, { dataDir: this.resolveDataDir() });
	}

	/** Removes a worktree under `~/.cline/worktrees/` (refuses paths outside it). */
	async removeWorktree(
		params: AgentRpcParams<"workspace.removeWorktree">,
	): Promise<AgentRpcResult<"workspace.removeWorktree">> {
		const repoRoot = await resolveWorkspaceRoot(params.workspaceRoot, {
			configured: this.workspaces,
		});
		await removeGitWorktree(repoRoot, params.path, params.force === true, {
			dataDir: this.resolveDataDir(),
		});
		return { ok: true };
	}

	async listSettings(workspaceRoot?: string): Promise<CoreSettingsSnapshot> {
		const resolved = await resolveWorkspaceRoot(workspaceRoot, { configured: this.workspaces });
		const snapshot = await this.requireCline().settings.list({ workspaceRoot: resolved });
		return mapCoreSettingsSnapshot(snapshot);
	}

	async toggleSetting(
		input: AgentRpcParams<"settings.toggle">,
	): Promise<CoreSettingsMutationResult> {
		const workspaceRoot = await resolveWorkspaceRoot(input.workspaceRoot, {
			configured: this.workspaces,
		});
		const request: CoreSettingsToggleInput = { type: input.type, workspaceRoot };
		if (input.id !== undefined) request.id = input.id;
		if (input.path !== undefined) request.path = input.path;
		if (input.name !== undefined) request.name = input.name;
		if (input.enabled !== undefined) request.enabled = input.enabled;
		const result = await this.requireCline().settings.toggle(request);
		return {
			snapshot: mapCoreSettingsSnapshot(result.snapshot),
			changedTypes: (result.changedTypes ?? []).filter(isCoreSettingsType),
		};
	}

	async createSetting(input: AgentRpcParams<"settings.create">): Promise<{ path: string }> {
		const workspaceRoot = await resolveWorkspaceRoot(input.workspaceRoot, {
			configured: this.workspaces,
		});
		return createSettingEntry({
			workspaceRoot,
			type: input.type,
			name: input.name,
			...(input.description !== undefined ? { description: input.description } : {}),
			...(input.content !== undefined ? { content: input.content } : {}),
		});
	}

	async listPlugins(): Promise<PluginStatusView[]> {
		return (await this.getPlugins()).list();
	}

	async reloadPlugins(name?: string): Promise<PluginStatusView[]> {
		return (await this.getPlugins()).reload(name);
	}

	async listConnectorChannels(): Promise<ConnectorChannel[]> {
		return (await this.getConnectors()).channels();
	}

	async configureConnector(
		channel: string,
		config: Record<string, string>,
	): Promise<ConnectorChannel[]> {
		return (await this.getConnectors()).configure(channel, config);
	}

	async deleteConnectorConfig(channel: string): Promise<ConnectorChannel[]> {
		return (await this.getConnectors()).deleteConfig(channel);
	}

	async startConnector(
		channel: string,
	): Promise<{ result: ConnectorStartResult; channels: ConnectorChannel[] }> {
		return (await this.getConnectors()).start(channel);
	}

	async stopConnector(channel: string): Promise<ConnectorChannel[]> {
		return (await this.getConnectors()).stop(channel);
	}

	async pluginCommands(
		workspaceRoot: string | undefined,
		sessionId?: string,
	): Promise<{ status: "ready" | "error"; commands: PluginCommandView[]; error?: string }> {
		const resolved = await resolveWorkspaceRoot(workspaceRoot, { configured: this.workspaces });
		const api = this.requireCline().pluginCommands;
		if (!api || typeof api.list !== "function") {
			throw new ProtocolError("rpc_failed", "Plugin commands are not available on this hub.");
		}
		const catalog = await api.list({
			workspacePath: resolved,
			...(sessionId !== undefined ? { sessionId } : {}),
		});
		return toPluginCommandCatalog(catalog);
	}

	async runPluginCommand(
		input: AgentRpcParams<"plugins.runCommand">,
	): Promise<PluginCommandResult> {
		const resolved = await resolveWorkspaceRoot(input.workspaceRoot, {
			configured: this.workspaces,
		});
		const api = this.requireCline().pluginCommands;
		if (!api || typeof api.run !== "function") {
			throw new ProtocolError("rpc_failed", "Plugin commands are not available on this hub.");
		}
		const result = await api.run({
			workspacePath: resolved,
			...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
			prompt: input.prompt,
		});
		return toPluginCommandResult(result);
	}

	async listMcpServers(): Promise<{ servers: McpServerView[]; settingsPath?: string }> {
		return (await this.getMcp()).list();
	}

	async upsertMcpServer(input: McpServerInput): Promise<McpServerView[]> {
		return (await this.getMcp()).upsert(input);
	}

	async setMcpServerDisabled(name: string, disabled: boolean): Promise<McpServerView[]> {
		return (await this.getMcp()).setDisabled(name, disabled);
	}

	async deleteMcpServer(name: string): Promise<McpServerView[]> {
		return (await this.getMcp()).delete(name);
	}

	async inspectMcpServer(name: string): Promise<unknown> {
		return (await this.getMcp()).inspect(name);
	}

	async installMcpServer(
		args: string[],
	): Promise<{ name: string; transport: McpServerTransportView; warnings: string[] }> {
		return (await this.getMcp()).install(args);
	}

	async startMcpOAuth(name: string): Promise<{ loginId: string; url?: string }> {
		return (await this.getMcp()).oauthStart(name);
	}

	async nextMcpOAuth(loginId: string): Promise<{ snapshot: unknown; done: boolean }> {
		return (await this.getMcp()).oauthNext(loginId);
	}

	async cancelMcpOAuth(loginId: string): Promise<{ cancelled: boolean }> {
		return (await this.getMcp()).oauthCancel(loginId);
	}

	async listSchedules(limit?: number): Promise<ScheduleView[]> {
		return (await this.getSchedules()).list(limit);
	}

	async getSchedule(scheduleId: string): Promise<ScheduleView | undefined> {
		return (await this.getSchedules()).get(scheduleId);
	}

	async createSchedule(input: ScheduleInput): Promise<ScheduleView> {
		return (await this.getSchedules()).create(input);
	}

	async updateSchedule(scheduleId: string, input: ScheduleUpdateInput): Promise<ScheduleView> {
		return (await this.getSchedules()).update(scheduleId, input);
	}

	async deleteSchedule(scheduleId: string): Promise<boolean> {
		return (await this.getSchedules()).delete(scheduleId);
	}

	async setScheduleEnabled(scheduleId: string, enabled: boolean): Promise<ScheduleView> {
		return (await this.getSchedules()).setEnabled(scheduleId, enabled);
	}

	async triggerSchedule(scheduleId: string): Promise<ScheduleExecutionView | undefined> {
		return (await this.getSchedules()).trigger(scheduleId);
	}

	async listScheduleExecutions(
		scheduleId: string,
		limit?: number,
	): Promise<ScheduleExecutionView[]> {
		return (await this.getSchedules()).executions(scheduleId, limit);
	}

	async getScheduleStats(scheduleId: string): Promise<ScheduleStats> {
		return (await this.getSchedules()).stats(scheduleId);
	}

	async listUpcomingScheduleRuns(limit?: number): Promise<ScheduleUpcomingRun[]> {
		return (await this.getSchedules()).upcoming(limit);
	}

	async listActiveScheduledExecutions(): Promise<ScheduleExecutionView[]> {
		return (await this.getSchedules()).active();
	}

	setApprovalHandler(handler: (request: ToolApprovalRequest) => Promise<ToolApprovalResult>): void {
		this.approvalHandler = handler;
	}

	setQuestionHandler(handler: (request: AskQuestionRequest) => Promise<string>): void {
		this.questionHandler = handler;
	}
}
