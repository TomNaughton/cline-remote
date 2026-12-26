import { type ZodType, z } from "zod";
import { ChatMessageSchema } from "./chat.js";
import {
	ApprovalRequestViewSchema,
	HubStatusSchema,
	ProviderCatalogDefaultsSchema,
	ProviderCatalogItemSchema,
	ProviderModelViewSchema,
	SendParamsSchema,
	SessionSummarySchema,
	StartSessionParamsSchema,
	WorkspaceCommandsParamsSchema,
	WorkspaceCommandViewSchema,
	WorkspaceDirsParamsSchema,
	WorkspaceDirsResultSchema,
	WorkspaceFilesParamsSchema,
} from "./domain.js";
import { formatIssues, ProtocolError } from "./errors.js";

/** `request` awaits a `rpc.reply`; `dispatch` is fire-and-forget (long-running turns). */
export type RpcMode = "request" | "dispatch";

export interface AgentRpcSpec {
	params: ZodType;
	result: ZodType;
	mode: RpcMode;
	timeoutMs?: number;
}

/**
 * Allow-listed RPC registry shared by the server, the agent and the browser relay.
 * Every method's params and result are validated against these schemas at both ends.
 */
export const AGENT_RPC = {
	"hub.status": {
		params: z.object({}),
		result: HubStatusSchema,
		mode: "request",
		timeoutMs: 10_000,
	},
	"sessions.list": {
		params: z.object({ limit: z.number().int().min(1).max(200).optional() }),
		result: z.object({ sessions: z.array(SessionSummarySchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.get": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ session: SessionSummarySchema.optional() }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.messages": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ messages: z.array(ChatMessageSchema) }),
		mode: "request",
		timeoutMs: 20_000,
	},
	"sessions.create": {
		params: StartSessionParamsSchema,
		result: z.object({ sessionId: z.string() }),
		mode: "request",
		timeoutMs: 60_000,
	},
	"sessions.send": {
		params: SendParamsSchema,
		result: z.object({ accepted: z.literal(true) }),
		mode: "dispatch",
	},
	/**
	 * Adopts a session that another Cline client drives (e.g. the VS Code extension) into the Hub's
	 * session host without sending a prompt, so subsequent web turns and their streaming events
	 * (including reasoning) flow through the Hub. No-op when the Hub already hosts the session.
	 */
	"sessions.takeOver": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 60_000,
	},
	"sessions.abort": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.stop": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.delete": {
		params: z.object({ sessionId: z.string().min(1) }),
		result: z.object({ deleted: z.boolean() }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"sessions.updateMetadata": {
		params: z.object({ sessionId: z.string().min(1), metadata: z.record(z.string(), z.unknown()) }),
		result: z.object({ ok: z.literal(true) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	"providers.catalog": {
		params: z.object({}),
		result: z.object({
			providers: z.array(ProviderCatalogItemSchema),
			lastUsed: z
				.object({ providerId: z.string().optional(), modelId: z.string().optional() })
				.optional(),
			defaults: ProviderCatalogDefaultsSchema.optional(),
		}),
		mode: "request",
		timeoutMs: 30_000,
	},
	"providers.models": {
		params: z.object({ providerId: z.string().min(1) }),
		result: z.object({ models: z.array(ProviderModelViewSchema) }),
		mode: "request",
		timeoutMs: 30_000,
	},
	"approvals.pending": {
		params: z.object({}),
		result: z.object({ approvals: z.array(ApprovalRequestViewSchema) }),
		mode: "request",
		timeoutMs: 10_000,
	},
	/**
	 * Workspace file listing for `@` mention autocomplete. Paths are workspace-relative with POSIX
	 * separators; files whose path contains whitespace are excluded (`@cline/core` parses mentions
	 * as `@\S+`, so they could never resolve).
	 */
	"workspace.files": {
		params: WorkspaceFilesParamsSchema,
		result: z.object({ files: z.array(z.string()) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Runtime slash commands (skills and workflows) configured for a workspace. */
	"workspace.commands": {
		params: WorkspaceCommandsParamsSchema,
		result: z.object({ commands: z.array(WorkspaceCommandViewSchema) }),
		mode: "request",
		timeoutMs: 15_000,
	},
	/** Directory listing on the agent machine (workspace folder picker). Directories only. */
	"workspace.dirs": {
		params: WorkspaceDirsParamsSchema,
		result: WorkspaceDirsResultSchema,
		mode: "request",
		timeoutMs: 15_000,
	},
} as const satisfies Record<string, AgentRpcSpec>;

export type AgentRpcMethod = keyof typeof AGENT_RPC;

/** Inferred params type for a registry method. */
export type AgentRpcParams<M extends AgentRpcMethod> = z.infer<(typeof AGENT_RPC)[M]["params"]>;
/** Inferred result type for a registry method. */
export type AgentRpcResult<M extends AgentRpcMethod> = z.infer<(typeof AGENT_RPC)[M]["result"]>;

export const BROWSER_ALLOWED_METHODS: readonly AgentRpcMethod[] = Object.keys(
	AGENT_RPC,
) as AgentRpcMethod[];

function specFor(method: string): AgentRpcSpec {
	const spec = (AGENT_RPC as unknown as Record<string, AgentRpcSpec | undefined>)[method];
	if (!spec) {
		throw new ProtocolError("unknown_method", `Unknown RPC method: ${method}`);
	}
	return spec;
}

/**
 * Validates params for a registry method.
 * Throws `ProtocolError("unknown_method")` for unregistered methods and
 * `ProtocolError("invalid_params")` when the payload fails the method's schema.
 */
export function validateRpcParams(method: AgentRpcMethod, params: unknown): unknown {
	const parsed = specFor(method).params.safeParse(params);
	if (!parsed.success) {
		throw new ProtocolError(
			"invalid_params",
			`Invalid params for ${method}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}

/**
 * Validates a result returned for a registry method.
 * Throws `ProtocolError("unknown_method")` for unregistered methods and
 * `ProtocolError("rpc_failed")` when the payload fails the method's result schema.
 */
export function validateRpcResult(method: AgentRpcMethod, result: unknown): unknown {
	const parsed = specFor(method).result.safeParse(result);
	if (!parsed.success) {
		throw new ProtocolError(
			"rpc_failed",
			`Invalid result for ${method}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}
