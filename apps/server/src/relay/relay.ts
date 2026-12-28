import { randomUUID } from "node:crypto";
import {
	AGENT_RPC,
	type AgentRpcMethod,
	type AgentRpcResult,
	type AgentToServerFrame,
	type ApprovalRequestView,
	type AuthUser,
	BROWSER_ALLOWED_METHODS,
	type BrowserToServerFrame,
	type MachineView,
	ProtocolError,
	type QuestionRequestView,
	type ServerToBrowserFrame,
	validateRpcParams,
} from "@cline-remote/protocol";
import type WebSocket from "ws";
import { canRespond, canUseRpc } from "../auth/permissions.js";
import type { AuditRepo } from "../db/audit-repo.js";
import type { Logger } from "../log.js";
import type { PushPayload, PushSendOptions } from "../push/push-service.js";
import type { ApprovalStore, PendingApproval } from "./approval-store.js";
import type { EventBuffer } from "./event-buffer.js";
import { type PendingQuestion, QuestionStore } from "./question-store.js";

/** Subscription key for every session on a machine (`sub:<machineId>`). */
export function machineSubKey(machineId: string): string {
	return `sub:${machineId}`;
}

/** Subscription key for a single session (`sub:<machineId>:<sessionId>`). */
export function sessionSubKey(machineId: string, sessionId: string): string {
	return `sub:${machineId}:${sessionId}`;
}

/**
 * Whether a set of subscription keys covers a machine (optionally narrowed to one session).
 * A machine-wide subscription covers every session; a session subscription only covers itself.
 */
export function isSubscribed(
	subscriptions: ReadonlySet<string>,
	machineId: string,
	sessionId?: string,
): boolean {
	if (subscriptions.has(machineSubKey(machineId))) return true;
	return sessionId !== undefined && subscriptions.has(sessionSubKey(machineId, sessionId));
}

/** A single connected browser socket as seen by the relay. */
export interface BrowserClient {
	readonly id: string;
	readonly user: AuthUser;
	readonly socket: WebSocket;
	/** Subscription keys (`sub:<machineId>` / `sub:<machineId>:<sessionId>`). */
	readonly subscriptions: Set<string>;
	alive: boolean;
	send(frame: ServerToBrowserFrame): void;
	subscribed(machineId: string, sessionId?: string): boolean;
}

/** The subset of `AgentConnection` the relay needs (lets tests supply a lightweight fake). */
export interface RelayAgentConnection {
	readonly isOpen: boolean;
	request<M extends AgentRpcMethod>(method: M, params: unknown): Promise<AgentRpcResult<M>>;
	dispatch(
		method: AgentRpcMethod,
		params: unknown,
		opts?: { onError?: (error: ProtocolError) => void },
	): void;
	sendApprovalResponse(approvalId: string, approved: boolean, reason?: string): void;
	sendQuestionResponse?(
		questionId: string,
		sessionId: string,
		answer: string,
		answeredBy?: string,
	): void;
}

/** The subset of `MachineRegistry` the relay needs. */
export interface RelayRegistry {
	connectionFor(machineId: string): RelayAgentConnection;
	getConnection(machineId: string): RelayAgentConnection | undefined;
	isOnline(machineId: string): boolean;
	listViews(): MachineView[];
	onChange(cb: (views: MachineView[]) => void): () => void;
}

export interface RelayDeps {
	registry: RelayRegistry;
	buffer: EventBuffer;
	approvals: ApprovalStore;
	/** Pending `ask_question` requests; a private store is created when omitted. */
	questions?: QuestionStore;
	audit: AuditRepo;
	logger: Logger;
	approvalTimeoutMs: number;
	now?: () => number;
	/** Optional Web Push hook: fired for approval requests and finished turns. */
	push?: (payload: PushPayload, options?: PushSendOptions) => void;
}

type BrowserFrame<T extends BrowserToServerFrame["t"]> = Extract<BrowserToServerFrame, { t: T }>;

/** Commands that mutate state (or start work) and therefore append an audit entry. */
const AUDITED_COMMANDS: ReadonlySet<AgentRpcMethod> = new Set<AgentRpcMethod>([
	"sessions.create",
	"sessions.send",
	"workspace.createWorktree",
	"workspace.removeWorktree",
	"sessions.abort",
	"sessions.stop",
	"sessions.delete",
	"sessions.updateMetadata",
	"sessions.update",
	"sessions.fork",
	"sessions.restoreCheckpoint",
	"settings.toggle",
	"settings.create",
	"mcp.upsert",
	"mcp.setDisabled",
	"mcp.delete",
	"mcp.install",
	"mcp.oauthStart",
	"mcp.oauthCancel",
	"schedules.create",
	"schedules.update",
	"schedules.delete",
	"schedules.setEnabled",
	"schedules.trigger",
]);

/**
 * Browser ↔ agent relay.
 *
 * - Routes agent `session.event`s into the replay buffer and fans them out to subscribed browsers.
 * - Forwards allow-listed RPC `command`s from browsers to the machine's agent (`request` awaits a
 *   reply, `dispatch` replies `{accepted:true}` immediately).
 * - Drives the tool-approval lifecycle: first decision wins, expiry auto-rejects, agent disconnect
 *   rejects, and pending approvals survive browser disconnects and are re-sent on subscribe.
 */
export class Relay {
	/**
	 * Identity of this relay's replay-buffer epoch. Browsers receive it in `welcome`; when it
	 * changes (server restart) their per-session `since` cursors are reset.
	 */
	readonly epoch = randomUUID();

	private readonly browsers = new Set<BrowserClient>();
	private readonly unsubscribeRegistry = new Map<BrowserClient, () => void>();
	/** Last agent-supplied `seq` per machine+session for the *current* agent connection epoch. */
	private readonly agentLastSeq = new Map<string, number>();
	private readonly questions: QuestionStore;
	private readonly now: () => number;

	constructor(private readonly deps: RelayDeps) {
		this.questions = deps.questions ?? new QuestionStore(deps.now);
		this.now = deps.now ?? Date.now;
	}

	private agentKey(machineId: string, sessionId: string): string {
		return `${machineId}\u0000${sessionId}`;
	}

	private clearAgentSeqs(machineId: string): void {
		const prefix = `${machineId}\u0000`;
		for (const key of [...this.agentLastSeq.keys()]) {
			if (key.startsWith(prefix)) this.agentLastSeq.delete(key);
		}
	}

	/**
	 * Called when an agent connection registers. The agent numbers events per session with an
	 * in-memory counter that restarts at 1 when the agent process restarts, so dedupe state is
	 * scoped to the connection epoch (the relay's own browser-visible sequence keeps counting).
	 */
	handleAgentConnected(machineId: string): void {
		this.clearAgentSeqs(machineId);
	}

	/** Registers a browser and starts pushing `machines` frames on every registry change. */
	addBrowser(client: BrowserClient): void {
		if (this.browsers.has(client)) return;
		this.browsers.add(client);
		const off = this.deps.registry.onChange((views) => {
			client.send({ t: "machines", machines: views });
		});
		this.unsubscribeRegistry.set(client, off);
	}

	/** Unregisters a browser. Pending approvals are intentionally left untouched. */
	removeBrowser(client: BrowserClient): void {
		this.browsers.delete(client);
		const off = this.unsubscribeRegistry.get(client);
		if (off) {
			this.unsubscribeRegistry.delete(client);
			off();
		}
	}

	/** Sends a frame to browsers matching `filter` (all browsers when omitted). */
	broadcast(frame: ServerToBrowserFrame, filter?: (client: BrowserClient) => boolean): void {
		for (const client of [...this.browsers]) {
			if (filter && !filter(client)) continue;
			client.send(frame);
		}
	}

	async handleBrowserFrame(client: BrowserClient, frame: BrowserToServerFrame): Promise<void> {
		switch (frame.t) {
			case "subscribe":
				this.handleSubscribe(client, frame);
				return;
			case "unsubscribe":
				this.handleUnsubscribe(client, frame);
				return;
			case "command":
				await this.handleCommand(client, frame);
				return;
			case "approval.respond":
				this.handleApprovalRespond(client, frame);
				return;
			case "question.respond":
				this.handleQuestionRespond(client, frame);
				return;
			case "ping":
				client.send({ t: "pong", ts: frame.ts });
				return;
		}
	}

	/** Handles the agent-side frames that belong to the relay (events + approval lifecycle). */
	handleAgentFrame(machineId: string, frame: AgentToServerFrame): void {
		switch (frame.t) {
			case "session.event":
				this.handleSessionEvent(machineId, frame);
				return;
			case "approval.requested":
				this.handleApprovalRequested(machineId, frame);
				return;
			case "approval.resolved":
				this.handleAgentApprovalResolved(machineId, frame);
				return;
			case "question.request":
				this.handleQuestionRequested(machineId, frame);
				return;
			default:
				return;
		}
	}

	/**
	 * Called when an agent socket closes. Pending approvals for the machine are rejected unless a
	 * replacement connection is already online (agent reconnect/replacement keeps approvals alive).
	 */
	handleAgentClosed(machineId: string, reason: string): void {
		this.clearAgentSeqs(machineId);
		if (this.deps.registry.isOnline(machineId)) return;
		const resolved = this.deps.approvals.resolveAllForMachine(machineId);
		for (const pending of resolved) {
			this.broadcast(
				{
					t: "approval.resolved",
					machineId,
					approvalId: pending.approvalId,
					approved: false,
					reason: "Agent disconnected.",
				},
				(c) => c.subscribed(machineId, pending.sessionId),
			);
			this.deps.audit.append({
				actor: "system",
				machineId,
				sessionId: pending.sessionId,
				action: "approval.rejected",
				detail: { approvalId: pending.approvalId, reason: "Agent disconnected.", cause: reason },
			});
		}
		const questions = this.questions.resolveAllForMachine(machineId);
		for (const pending of questions) {
			this.broadcast(
				{
					t: "question.resolved",
					machineId,
					questionId: pending.questionId,
					sessionId: pending.sessionId,
				},
				(c) => c.subscribed(machineId, pending.sessionId),
			);
			this.deps.audit.append({
				actor: "system",
				machineId,
				sessionId: pending.sessionId,
				action: "question.expired",
				detail: { questionId: pending.questionId, reason: "Agent disconnected.", cause: reason },
			});
		}
	}

	private handleSubscribe(client: BrowserClient, frame: BrowserFrame<"subscribe">): void {
		const { machineId, sessionId } = frame;
		if (sessionId !== undefined) {
			client.subscriptions.add(sessionSubKey(machineId, sessionId));
		} else {
			client.subscriptions.add(machineSubKey(machineId));
		}

		if (frame.since) {
			for (const [sid, lastSeq] of Object.entries(frame.since)) {
				if (sessionId !== undefined && sid !== sessionId) continue;
				if (!Number.isFinite(lastSeq)) continue;
				for (const entry of this.deps.buffer.since(machineId, sid, lastSeq)) {
					client.send({
						t: "session.event",
						machineId,
						sessionId: sid,
						seq: entry.seq,
						event: entry.event,
					});
				}
			}
		}

		// Re-send still-pending approvals for the scope so a reconnecting browser sees them.
		for (const pending of this.deps.approvals.pendingFor(machineId, sessionId)) {
			client.send(this.approvalRequestedFrame(pending));
		}
		for (const pending of this.questions.pendingFor(machineId, sessionId)) {
			client.send(this.questionRequestedFrame(pending));
		}
	}

	private handleUnsubscribe(client: BrowserClient, frame: BrowserFrame<"unsubscribe">): void {
		const { machineId, sessionId } = frame;
		if (sessionId !== undefined) {
			client.subscriptions.delete(sessionSubKey(machineId, sessionId));
			return;
		}
		const machinePrefix = `${machineSubKey(machineId)}:`;
		for (const key of [...client.subscriptions]) {
			if (key === machineSubKey(machineId) || key.startsWith(machinePrefix)) {
				client.subscriptions.delete(key);
			}
		}
	}

	private async handleCommand(
		client: BrowserClient,
		frame: BrowserFrame<"command">,
	): Promise<void> {
		const { id, machineId, method, params } = frame;
		const replyError = (code: string, message: string): void => {
			client.send({ t: "reply", id, ok: false, error: { code, message } });
		};

		if (!BROWSER_ALLOWED_METHODS.includes(method)) {
			replyError("unknown_method", `Unknown RPC method: ${String(method)}`);
			return;
		}

		if (!canUseRpc(client.user.role, method)) {
			this.deps.audit.append({
				actor: client.user.username,
				machineId,
				action: "auth.forbidden",
				detail: { method, role: client.user.role },
			});
			replyError("forbidden", `Your role (${client.user.role}) may not run ${method}.`);
			return;
		}

		let validated: unknown;
		try {
			validated = validateRpcParams(method, params);
		} catch (error) {
			const code = error instanceof ProtocolError ? error.code : "invalid_params";
			replyError(code, error instanceof Error ? error.message : "Invalid params.");
			return;
		}

		let connection: RelayAgentConnection;
		try {
			connection = this.deps.registry.connectionFor(machineId);
		} catch (error) {
			const code = error instanceof ProtocolError ? error.code : "machine_offline";
			replyError(code, error instanceof Error ? error.message : `Machine ${machineId} is offline.`);
			return;
		}

		const paramsObject = (
			typeof validated === "object" && validated !== null ? validated : {}
		) as Record<string, unknown>;
		let sessionId = typeof paramsObject.sessionId === "string" ? paramsObject.sessionId : undefined;
		const actor = client.user.username;
		const shouldAudit = AUDITED_COMMANDS.has(method);
		const spec = AGENT_RPC[method];

		if (spec.mode === "dispatch") {
			try {
				connection.dispatch(method, validated, {
					onError: (error) => {
						this.deps.audit.append({
							actor,
							machineId,
							sessionId,
							action: method,
							detail: { accepted: true, ok: false, code: error.code, message: error.message },
						});
						this.broadcast(
							{ t: "notify", level: "error", text: `${method} failed: ${error.message}` },
							(c) => c.subscribed(machineId, sessionId),
						);
					},
				});
			} catch (error) {
				const code = error instanceof ProtocolError ? error.code : "machine_offline";
				replyError(code, error instanceof Error ? error.message : `Failed to dispatch ${method}.`);
				return;
			}
			if (shouldAudit) {
				this.deps.audit.append({
					actor,
					machineId,
					sessionId,
					action: method,
					detail: { accepted: true },
				});
			}
			client.send({ t: "reply", id, ok: true, result: { accepted: true } });
			return;
		}

		try {
			const result = await connection.request(method, validated);
			const resultObject = (typeof result === "object" && result !== null ? result : {}) as Record<
				string,
				unknown
			>;
			if (
				(method === "sessions.create" ||
					method === "sessions.restoreCheckpoint" ||
					method === "sessions.fork") &&
				typeof resultObject.sessionId === "string"
			) {
				sessionId = resultObject.sessionId;
			}
			if (shouldAudit) {
				this.deps.audit.append({
					actor,
					machineId,
					sessionId,
					action: method,
					detail: { ok: true },
				});
			}
			client.send({ t: "reply", id, ok: true, result });
		} catch (error) {
			const code = error instanceof ProtocolError ? error.code : "internal";
			if (shouldAudit) {
				this.deps.audit.append({
					actor,
					machineId,
					sessionId,
					action: method,
					detail: { ok: false, code },
				});
			}
			replyError(code, error instanceof Error ? error.message : `RPC ${method} failed.`);
		}
	}

	private handleSessionEvent(
		machineId: string,
		frame: Extract<AgentToServerFrame, { t: "session.event" }>,
	): void {
		const { sessionId, seq, event } = frame;
		// The agent's `seq` is only meaningful within one agent connection: it dedupes duplicate
		// frames from the same connection and restarts at 1 when the agent restarts. The relay owns
		// the browser-visible sequence instead — strictly monotonic per session for the lifetime of
		// this server process — so fresh events after an agent restart are never mistaken for stale
		// ones by the replay buffer, subscribed browsers or their `since` cursors.
		const agentKey = this.agentKey(machineId, sessionId);
		const agentLast = this.agentLastSeq.get(agentKey) ?? 0;
		if (seq <= agentLast) {
			this.deps.logger.debug(
				{ machineId, sessionId, seq, agentLastSeq: agentLast },
				"dropping duplicate or stale session event",
			);
			return;
		}
		this.agentLastSeq.set(agentKey, seq);
		const nextSeq = this.deps.buffer.lastSeq(machineId, sessionId) + 1;
		this.deps.buffer.push(machineId, sessionId, nextSeq, event, this.now());
		this.broadcast({ t: "session.event", machineId, sessionId, seq: nextSeq, event }, (c) =>
			c.subscribed(machineId, sessionId),
		);
		if (event.type === "turn.done" || event.type === "turn.error") {
			this.notifyTurnFinished(
				machineId,
				sessionId,
				event.type,
				event.type === "turn.error" ? event.message : undefined,
			);
		}
	}

	/** Resolves a machine's display name for notification payloads (falls back to its id). */
	private machineName(machineId: string): string {
		const view = this.deps.registry.listViews().find((machine) => machine.id === machineId);
		return view?.name ?? machineId;
	}

	/**
	 * Web Push for a completed/failed turn. Only subscriptions that opted into
	 * `notify_on_done` receive it; the payload carries ids/names plus the error text (if any).
	 */
	private notifyTurnFinished(
		machineId: string,
		sessionId: string,
		kind: "turn.done" | "turn.error",
		text?: string,
	): void {
		const trimmed = text?.trim();
		this.deps.push?.(
			{
				kind,
				machineId,
				machineName: this.machineName(machineId),
				sessionId,
				...(trimmed !== undefined && trimmed.length > 0 ? { text: trimmed.slice(0, 200) } : {}),
			},
			{ requireNotifyOnDone: true },
		);
	}

	private handleApprovalRequested(
		machineId: string,
		frame: Extract<AgentToServerFrame, { t: "approval.requested" }>,
	): void {
		const now = this.now();
		const request: ApprovalRequestView = {
			...frame.request,
			approvalId: frame.approvalId,
			sessionId: frame.sessionId,
		};
		const pending = this.deps.approvals.add(
			{
				approvalId: frame.approvalId,
				machineId,
				sessionId: frame.sessionId,
				request,
				requestedAt: now,
				expiresAt: now + this.deps.approvalTimeoutMs,
			},
			(expired) => this.handleApprovalExpired(expired),
		);
		this.broadcast(this.approvalRequestedFrame(pending), (c) =>
			c.subscribed(machineId, frame.sessionId),
		);
		this.deps.audit.append({
			actor: "agent",
			machineId,
			sessionId: frame.sessionId,
			action: "approval.requested",
			detail: { approvalId: frame.approvalId, toolName: request.toolName },
		});
		// Notify every subscribed device; approval details (tool input) never leave the app.
		this.deps.push?.(
			{
				kind: "approval",
				machineId,
				machineName: this.machineName(machineId),
				sessionId: frame.sessionId,
				approvalId: frame.approvalId,
				text: `${request.toolName} wants to run`,
			},
			{ ttlSec: 600 },
		);
	}

	private handleApprovalExpired(pending: PendingApproval): void {
		const connection = this.deps.registry.getConnection(pending.machineId);
		if (connection?.isOpen) {
			connection.sendApprovalResponse(pending.approvalId, false, "Approval request timed out.");
		}
		this.broadcast(
			{
				t: "approval.resolved",
				machineId: pending.machineId,
				approvalId: pending.approvalId,
				approved: false,
				reason: "expired",
			},
			(c) => c.subscribed(pending.machineId, pending.sessionId),
		);
		this.deps.audit.append({
			actor: "system",
			machineId: pending.machineId,
			sessionId: pending.sessionId,
			action: "approval.expired",
			detail: { approvalId: pending.approvalId },
		});
	}

	private handleApprovalRespond(
		client: BrowserClient,
		frame: BrowserFrame<"approval.respond">,
	): void {
		if (!canRespond(client.user.role)) {
			this.deps.audit.append({
				actor: client.user.username,
				machineId: frame.machineId,
				action: "auth.forbidden",
				detail: { method: "approval.respond", role: client.user.role },
			});
			client.send({
				t: "error",
				code: "forbidden",
				message: `Your role (${client.user.role}) may not respond to approvals.`,
			});
			return;
		}
		const { machineId, approvalId, approved, reason } = frame;
		const pending = this.deps.approvals.get(approvalId);
		if (!pending) {
			const expired = this.deps.approvals.wasExpired(approvalId);
			client.send({
				t: "error",
				code: expired ? "approval_expired" : "approval_not_found",
				message: expired
					? `Approval ${approvalId} has expired.`
					: `Approval ${approvalId} was not found.`,
			});
			return;
		}
		if (pending.machineId !== machineId) {
			client.send({
				t: "error",
				code: "approval_not_found",
				message: `Approval ${approvalId} was not found for machine ${machineId}.`,
			});
			return;
		}
		const resolved = this.deps.approvals.resolve(approvalId);
		if (!resolved) {
			client.send({
				t: "error",
				code: "approval_not_found",
				message: `Approval ${approvalId} was already resolved.`,
			});
			return;
		}

		const connection = this.deps.registry.getConnection(machineId);
		if (connection?.isOpen) {
			connection.sendApprovalResponse(approvalId, approved, reason);
		}
		this.broadcast(
			{
				t: "approval.resolved",
				machineId,
				approvalId,
				approved,
				...(reason !== undefined ? { reason } : {}),
				resolvedBy: client.id,
			},
			(c) => c.subscribed(machineId, resolved.sessionId),
		);
		this.deps.audit.append({
			actor: client.user.username,
			machineId,
			sessionId: resolved.sessionId,
			action: approved ? "approval.approved" : "approval.rejected",
			detail: { approvalId, ...(reason !== undefined ? { reason } : {}) },
		});
	}

	private handleAgentApprovalResolved(
		machineId: string,
		frame: Extract<AgentToServerFrame, { t: "approval.resolved" }>,
	): void {
		const pending = this.deps.approvals.resolve(frame.approvalId);
		if (!pending) return;
		this.broadcast(
			{
				t: "approval.resolved",
				machineId,
				approvalId: frame.approvalId,
				approved: frame.approved,
				...(frame.reason !== undefined ? { reason: frame.reason } : {}),
				resolvedBy: "agent",
			},
			(c) => c.subscribed(machineId, pending.sessionId),
		);
		this.deps.audit.append({
			actor: "agent",
			machineId,
			sessionId: pending.sessionId,
			action: frame.approved ? "approval.approved" : "approval.rejected",
			detail: {
				approvalId: frame.approvalId,
				resolvedBy: "agent",
				...(frame.reason !== undefined ? { reason: frame.reason } : {}),
			},
		});
	}

	private approvalRequestedFrame(pending: PendingApproval): ServerToBrowserFrame {
		return {
			t: "approval.requested",
			machineId: pending.machineId,
			approvalId: pending.approvalId,
			sessionId: pending.sessionId,
			request: pending.request,
			requestedAt: pending.requestedAt,
			expiresAt: pending.expiresAt,
		};
	}

	private handleQuestionRequested(
		machineId: string,
		frame: Extract<AgentToServerFrame, { t: "question.request" }>,
	): void {
		const now = this.now();
		const request: QuestionRequestView = {
			questionId: frame.questionId,
			sessionId: frame.sessionId,
			question: frame.question,
			options: [...frame.options],
			requestedAt: now,
			expiresAt: now + this.deps.approvalTimeoutMs,
		};
		const pending = this.questions.add(
			{
				questionId: frame.questionId,
				machineId,
				sessionId: frame.sessionId,
				request,
				requestedAt: request.requestedAt,
				expiresAt: request.expiresAt,
			},
			(expired) => this.handleQuestionExpired(expired),
		);
		this.broadcast(this.questionRequestedFrame(pending), (c) =>
			c.subscribed(machineId, frame.sessionId),
		);
		this.deps.audit.append({
			actor: "agent",
			machineId,
			sessionId: frame.sessionId,
			action: "question.requested",
			detail: { questionId: frame.questionId, optionCount: frame.options.length },
		});
	}

	private handleQuestionExpired(pending: PendingQuestion): void {
		const connection = this.deps.registry.getConnection(pending.machineId);
		if (connection?.isOpen) {
			connection.sendQuestionResponse?.(pending.questionId, pending.sessionId, "");
		}
		this.broadcast(
			{
				t: "question.resolved",
				machineId: pending.machineId,
				questionId: pending.questionId,
				sessionId: pending.sessionId,
			},
			(c) => c.subscribed(pending.machineId, pending.sessionId),
		);
		this.deps.audit.append({
			actor: "system",
			machineId: pending.machineId,
			sessionId: pending.sessionId,
			action: "question.expired",
			detail: { questionId: pending.questionId },
		});
	}

	private handleQuestionRespond(
		client: BrowserClient,
		frame: BrowserFrame<"question.respond">,
	): void {
		if (!canRespond(client.user.role)) {
			this.deps.audit.append({
				actor: client.user.username,
				machineId: frame.machineId,
				action: "auth.forbidden",
				detail: { method: "question.respond", role: client.user.role },
			});
			client.send({
				t: "error",
				code: "forbidden",
				message: `Your role (${client.user.role}) may not answer questions.`,
			});
			return;
		}
		const { machineId, questionId, answer } = frame;
		const pending = this.questions.get(questionId);
		if (!pending) return;
		if (pending.machineId !== machineId) return;
		const resolved = this.questions.resolve(questionId);
		if (!resolved) return;

		const connection = this.deps.registry.getConnection(machineId);
		if (connection?.isOpen) {
			connection.sendQuestionResponse?.(questionId, resolved.sessionId, answer, client.id);
		}
		this.broadcast(
			{
				t: "question.resolved",
				machineId,
				questionId,
				sessionId: resolved.sessionId,
			},
			(c) => c.subscribed(machineId, resolved.sessionId),
		);
		this.deps.audit.append({
			actor: client.user.username,
			machineId,
			sessionId: resolved.sessionId,
			action: "question.answered",
			detail: { questionId, answeredBy: client.id },
		});
	}

	private questionRequestedFrame(pending: PendingQuestion): ServerToBrowserFrame {
		return {
			t: "question.requested",
			machineId: pending.machineId,
			questionId: pending.questionId,
			sessionId: pending.sessionId,
			question: pending.request.question,
			options: pending.request.options,
			requestedAt: pending.requestedAt,
			expiresAt: pending.expiresAt,
		};
	}
}
