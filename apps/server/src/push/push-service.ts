import type { PushRepo } from "../db/push-repo.js";
import type { Logger } from "../log.js";
import { sendPush, type VapidKeys, type WebPushSubscription } from "./vapid.js";

/** Payload delivered to the browser service worker. Carries ids/names only, never tool input. */
export interface PushPayload {
	kind: "approval" | "turn.done" | "turn.error";
	machineId: string;
	machineName: string;
	sessionId: string;
	sessionTitle?: string;
	approvalId?: string;
	/** Short human-readable line (e.g. `<tool> wants to run`, or the turn error message). */
	text?: string;
}

export interface PushSendOptions {
	/** Push service TTL in seconds. */
	ttlSec?: number;
	/** Only deliver to subscriptions that opted into turn-completion notifications. */
	requireNotifyOnDone?: boolean;
}

export interface PushServiceOptions {
	repo: PushRepo;
	keypair: VapidKeys;
	/** VAPID `sub` claim (mailto: or https: URL). */
	subject: string;
	logger: Logger;
	fetchImpl?: typeof fetch;
	nowMs?: () => number;
}

/** Fans a push payload out to every stored subscription, pruning expired endpoints. */
export class PushService {
	constructor(private readonly options: PushServiceOptions) {}

	async sendToAll(payload: PushPayload, sendOptions: PushSendOptions = {}): Promise<void> {
		const subscriptions = this.options.repo
			.list()
			.filter((record) => !sendOptions.requireNotifyOnDone || record.notifyOnDone);
		await Promise.all(
			subscriptions.map(async (record) => {
				const subscription: WebPushSubscription = {
					endpoint: record.endpoint,
					keys: { p256dh: record.p256dh, auth: record.auth },
				};
				const result = await sendPush(subscription, payload, {
					keypair: this.options.keypair,
					subject: this.options.subject,
					ttlSec: sendOptions.ttlSec ?? 60,
					...(this.options.fetchImpl !== undefined ? { fetchImpl: this.options.fetchImpl } : {}),
					...(this.options.nowMs !== undefined ? { nowMs: this.options.nowMs() } : {}),
				});
				if (result.prune) {
					this.options.repo.removeByEndpoint(record.endpoint);
					this.options.logger.info(
						{ endpoint: record.endpoint, status: result.status },
						"pruned stale push subscription",
					);
					return;
				}
				if (!result.ok) {
					this.options.logger.warn(
						{
							endpoint: record.endpoint,
							status: result.status,
							...(result.error !== undefined ? { error: result.error } : {}),
						},
						"push send failed",
					);
				}
			}),
		);
	}
}
