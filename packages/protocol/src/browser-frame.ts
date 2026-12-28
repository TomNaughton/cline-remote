import { z } from "zod";
import { ChatEventSchema } from "./chat.js";
import {
	ApprovalRequestViewSchema,
	MachineViewSchema,
	QuestionRequestViewSchema,
} from "./domain.js";
import { formatIssues, ProtocolError } from "./errors.js";
import { AuthUserSchema } from "./roles.js";
import { BROWSER_ALLOWED_METHODS } from "./rpc.js";

export const BrowserToServerFrameSchema = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("subscribe"),
		machineId: z.string(),
		sessionId: z.string().optional(),
		since: z.record(z.string(), z.number()).optional(),
	}),
	z.object({
		t: z.literal("unsubscribe"),
		machineId: z.string(),
		sessionId: z.string().optional(),
	}),
	z.object({
		t: z.literal("command"),
		id: z.string(),
		machineId: z.string(),
		method: z.enum(BROWSER_ALLOWED_METHODS),
		params: z.unknown(),
	}),
	z.object({
		t: z.literal("approval.respond"),
		machineId: z.string(),
		approvalId: z.string(),
		approved: z.boolean(),
		reason: z.string().max(2000).optional(),
	}),
	z.object({
		t: z.literal("question.respond"),
		machineId: z.string(),
		questionId: z.string(),
		answer: z.string(),
	}),
	z.object({ t: z.literal("ping"), ts: z.number() }),
]);
export type BrowserToServerFrame = z.infer<typeof BrowserToServerFrameSchema>;

// `reply` has two mutually exclusive shapes (`ok: true` + result / `ok: false` + error) that share
// the same `t` discriminator, which a single-key discriminated union cannot hold (zod rejects
// duplicate discriminator values). The two reply shapes form their own `ok`-discriminated union
// combined with the `t`-discriminated variants; the resulting wire type is identical.
const BrowserFrameByTypeSchema = z.discriminatedUnion("t", [
	z.object({
		t: z.literal("welcome"),
		protocolVersion: z.string(),
		user: AuthUserSchema,
		/**
		 * Server-process epoch. Changes whenever the relay's replay buffer (and therefore its
		 * per-session `seq` namespace) starts over, so clients can drop stale `since` cursors.
		 */
		epoch: z.string().optional(),
	}),
	z.object({ t: z.literal("machines"), machines: z.array(MachineViewSchema) }),
	z.object({
		t: z.literal("session.event"),
		machineId: z.string(),
		sessionId: z.string(),
		seq: z.number().int().nonnegative(),
		event: ChatEventSchema,
	}),
	z.object({
		t: z.literal("approval.requested"),
		machineId: z.string(),
		approvalId: z.string(),
		sessionId: z.string(),
		// Unlike the agent-side frame, the browser frame carries the full request view
		// (including approvalId and sessionId inside `request`).
		request: ApprovalRequestViewSchema,
		requestedAt: z.number(),
		expiresAt: z.number(),
	}),
	z.object({
		t: z.literal("approval.resolved"),
		machineId: z.string(),
		approvalId: z.string(),
		approved: z.boolean(),
		reason: z.string().optional(),
		resolvedBy: z.string().optional(),
	}),
	z.object({
		t: z.literal("question.requested"),
		machineId: z.string(),
		...QuestionRequestViewSchema.shape,
	}),
	z.object({
		t: z.literal("question.resolved"),
		machineId: z.string(),
		questionId: z.string(),
		sessionId: z.string(),
	}),
	z.object({
		t: z.literal("notify"),
		level: z.enum(["info", "warn", "error"]),
		text: z.string(),
	}),
	z.object({ t: z.literal("error"), code: z.string(), message: z.string() }),
	z.object({ t: z.literal("pong"), ts: z.number() }),
]);

const BrowserReplySchema = z.discriminatedUnion("ok", [
	z.object({
		t: z.literal("reply"),
		id: z.string(),
		ok: z.literal(true),
		result: z.unknown(),
	}),
	z.object({
		t: z.literal("reply"),
		id: z.string(),
		ok: z.literal(false),
		error: z.object({ code: z.string(), message: z.string() }),
	}),
]);

export const ServerToBrowserFrameSchema = z.union([BrowserFrameByTypeSchema, BrowserReplySchema]);
export type ServerToBrowserFrame = z.infer<typeof ServerToBrowserFrameSchema>;

function frameType(raw: unknown): string | undefined {
	if (typeof raw !== "object" || raw === null || !("t" in raw)) return undefined;
	const t = (raw as { t?: unknown }).t;
	return typeof t === "string" ? t : undefined;
}

/** Parses a browser→server frame; throws `ProtocolError("invalid_frame")` on malformed input. */
export function parseBrowserFrame(raw: unknown): BrowserToServerFrame {
	const parsed = BrowserToServerFrameSchema.safeParse(raw);
	if (!parsed.success) {
		const t = frameType(raw);
		throw new ProtocolError(
			"invalid_frame",
			`Invalid browser frame${t ? ` (${t})` : ""}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}

/** Parses a server→browser frame; throws `ProtocolError("invalid_frame")` on malformed input. */
export function parseServerToBrowserFrame(raw: unknown): ServerToBrowserFrame {
	const parsed = ServerToBrowserFrameSchema.safeParse(raw);
	if (!parsed.success) {
		const t = frameType(raw);
		throw new ProtocolError(
			"invalid_frame",
			`Invalid server-to-browser frame${t ? ` (${t})` : ""}: ${formatIssues(parsed.error.issues)}`,
		);
	}
	return parsed.data;
}
