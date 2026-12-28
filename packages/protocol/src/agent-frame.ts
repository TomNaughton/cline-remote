import { z } from "zod";
import { ChatEventSchema } from "./chat.js";
import { ApprovalRequestViewSchema, QuestionRequestViewSchema } from "./domain.js";
import { formatIssues, ProtocolError } from "./errors.js";
import { AGENT_RPC, type AgentRpcMethod } from "./rpc.js";

export const AgentHelloSchema = z.object({
	t: z.literal("hello"),
	protocolVersion: z.string(),
	agentVersion: z.string(),
	name: z.string().min(1).max(80),
	hostname: z.string(),
	platform: z.string(),
	arch: z.string(),
	clineVersion: z.string().optional(),
	workspaces: z.array(z.string()),
	hub: z.object({
		url: z.string().optional(),
		coreVersion: z.string().optional(),
		healthy: z.boolean(),
	}),
});
export type AgentHello = z.infer<typeof AgentHelloSchema>;

// `rpc.reply` has two mutually exclusive shapes (`ok: true` + result / `ok: false` + error) that
// share the same `t` discriminator, which a single-key discriminated union cannot hold (zod
// rejects duplicate discriminator values). The two reply shapes form their own `ok`-discriminated
// union that is combined with the `t`-discriminated variants; the resulting wire type is identical.
const AgentFrameByTypeSchema = z.discriminatedUnion("t", [
	AgentHelloSchema,
	z.object({ t: z.literal("heartbeat"), ts: z.number() }),
	z.object({
		t: z.literal("session.event"),
		sessionId: z.string(),
		seq: z.number().int().nonnegative(),
		event: ChatEventSchema,
	}),
	z.object({
		t: z.literal("approval.requested"),
		approvalId: z.string(),
		sessionId: z.string(),
		// approvalId/sessionId are already top-level on the agent frame, so they are omitted here.
		request: ApprovalRequestViewSchema.omit({ approvalId: true, sessionId: true }),
	}),
	z.object({
		t: z.literal("approval.resolved"),
		approvalId: z.string(),
		approved: z.boolean(),
		reason: z.string().optional(),
	}),
	// The agent's `question.request` carries the QuestionRequestView fields flat, plus the
	// `question.request` discriminator (the view's own `questionId` is the frame's id).
	z.object({
		t: z.literal("question.request"),
		...QuestionRequestViewSchema.shape,
	}),
	z.object({
		t: z.literal("status"),
		hubHealthy: z.boolean(),
		clineVersion: z.string().optional(),
	}),
	z.object({ t: z.literal("pong"), ts: z.number() }),
]);

const AgentRpcReplySchema = z.discriminatedUnion("ok", [
	z.object({
		t: z.literal("rpc.reply"),
		id: z.string(),
		ok: z.literal(true),
		result: z.unknown(),
	}),
	z.object({
		t: z.literal("rpc.reply"),
		id: z.string(),
		ok: z.literal(false),
		error: z.object({ code: z.string(), message: z.string() }),
	}),
]);

export const AgentToServerFrameSchema = z.union([AgentFrameByTypeSchema, AgentRpcReplySchema]);
export type AgentToServerFrame = z.infer<typeof AgentToServerFrameSchema>;

const AGENT_RPC_METHODS = Object.keys(AGENT_RPC) as [AgentRpcMethod, ...AgentRpcMethod[]];

export const ServerToAgentFrameSchema = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("welcome"),
		protocolVersion: z.string(),
		machineId: z.string(),
		serverTime: z.number(),
	}),
	z.object({
		t: z.literal("rpc"),
		id: z.string(),
		method: z.enum(AGENT_RPC_METHODS),
		params: z.unknown(),
	}),
	z.object({
		t: z.literal("approval.response"),
		approvalId: z.string(),
		approved: z.boolean(),
		reason: z.string().optional(),
	}),
	z.object({
		t: z.literal("question.response"),
		questionId: z.string(),
		sessionId: z.string(),
		answer: z.string(),
		answeredBy: z.string().optional(),
	}),
	z.object({ t: z.literal("ping"), ts: z.number() }),
	z.object({ t: z.literal("pong"), ts: z.number() }),
	z.object({ t: z.literal("bye"), reason: z.string() }),
]);
export type ServerToAgentFrame = z.infer<typeof ServerToAgentFrameSchema>;

function frameType(raw: unknown): string | undefined {
	if (typeof raw !== "object" || raw === null || !("t" in raw)) return undefined;
	const t = (raw as { t?: unknown }).t;
	return typeof t === "string" ? t : undefined;
}

/** Parses an agent→server frame; throws `ProtocolError("invalid_frame")` on malformed input. */
export function parseAgentFrame(raw: unknown): AgentToServerFrame {
	const parsed = AgentToServerFrameSchema.safeParse(raw);
	if (!parsed.success) {
		const t = frameType(raw);
		throw new ProtocolError(
			"invalid_frame",
			`Invalid agent frame${t ? ` (${t})` : ""}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}

/** Parses a server→agent frame; throws `ProtocolError("invalid_frame")` on malformed input. */
export function parseServerFrame(raw: unknown): ServerToAgentFrame {
	const parsed = ServerToAgentFrameSchema.safeParse(raw);
	if (!parsed.success) {
		const t = frameType(raw);
		throw new ProtocolError(
			"invalid_frame",
			`Invalid server frame${t ? ` (${t})` : ""}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}
