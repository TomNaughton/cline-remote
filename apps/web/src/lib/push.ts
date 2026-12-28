import { api, type PushSubscriptionJson } from "../api/http";

export type { PushSubscriptionJson };

/** Scope/URL of the push service worker emitted to `dist/sw.js` by Vite's `public/`. */
export const PUSH_SERVICE_WORKER_URL = "/sw.js";

/** Minimal `PushSubscription` surface used by the serialization helper (easy to fake in tests). */
export interface PushSubscriptionLike {
	endpoint: string;
	expirationTime?: number | null;
	toJSON?: () => unknown;
}

/**
 * Converts a base64url VAPID public key (as served by `/api/push/key`) into the byte array
 * `PushManager.subscribe({ applicationServerKey })` expects. Accepts padded or unpadded input.
 */
export function urlBase64ToUint8Array(base64: string): Uint8Array {
	const normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
	const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
	const binary = atob(normalized + padding);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** Serializes a browser `PushSubscription` into the JSON shape the server stores. */
export function subscriptionToJson(subscription: PushSubscriptionLike): PushSubscriptionJson {
	let json: Record<string, unknown> | undefined;
	if (typeof subscription.toJSON === "function") {
		const raw = subscription.toJSON();
		if (typeof raw === "object" && raw !== null) json = raw as Record<string, unknown>;
	}
	const rawKeys =
		typeof json?.keys === "object" && json.keys !== null
			? (json.keys as Record<string, unknown>)
			: undefined;
	const endpoint =
		typeof json?.endpoint === "string" && json.endpoint.length > 0
			? json.endpoint
			: subscription.endpoint;
	const expirationTime =
		typeof json?.expirationTime === "number"
			? json.expirationTime
			: typeof subscription.expirationTime === "number"
				? subscription.expirationTime
				: null;
	return {
		endpoint,
		expirationTime,
		keys: {
			p256dh: typeof rawKeys?.p256dh === "string" ? rawKeys.p256dh : "",
			auth: typeof rawKeys?.auth === "string" ? rawKeys.auth : "",
		},
	};
}

/**
 * Returns a human-readable reason when this environment cannot use Web Push, or `undefined`
 * when it can (secure context + service worker + PushManager + installable on iOS).
 */
export function pushSupportIssue(): string | undefined {
	if (typeof window === "undefined" || typeof navigator === "undefined") {
		return "Push notifications are not available in this environment.";
	}
	if (!window.isSecureContext) {
		return "Push notifications need HTTPS (or localhost).";
	}
	if (
		!("serviceWorker" in navigator) ||
		!("PushManager" in window) ||
		!("Notification" in window)
	) {
		return "This browser does not support push notifications.";
	}
	const standalone =
		typeof window.matchMedia === "function" &&
		window.matchMedia("(display-mode: standalone)").matches;
	const nav = navigator as Navigator & { standalone?: boolean };
	const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
	if (isIos && !standalone && nav.standalone !== true) {
		return "On iOS, add Cline Remote to your Home Screen to enable notifications.";
	}
	return undefined;
}

/** Registers the push service worker (idempotent, safe to call on every app load). */
export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | undefined> {
	if (typeof window === "undefined" || typeof navigator === "undefined") return undefined;
	if (!window.isSecureContext || !("serviceWorker" in navigator)) return undefined;
	try {
		return await navigator.serviceWorker.register(PUSH_SERVICE_WORKER_URL, { scope: "/" });
	} catch (error) {
		console.warn("Failed to register the push service worker", error);
		return undefined;
	}
}

async function getRegistration(): Promise<ServiceWorkerRegistration | undefined> {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return undefined;
	return navigator.serviceWorker.getRegistration("/");
}

export interface DevicePushStatus {
	supported: boolean;
	issue?: string;
	subscribed: boolean;
	notifyOnDone: boolean;
}

/** Reads this device's push state (browser subscription + server-side record). */
export async function getDevicePushStatus(): Promise<DevicePushStatus> {
	const issue = pushSupportIssue();
	if (issue !== undefined) {
		return { supported: false, issue, subscribed: false, notifyOnDone: false };
	}
	try {
		const registration = await getRegistration();
		const subscription = await registration?.pushManager.getSubscription();
		if (!subscription) return { supported: true, subscribed: false, notifyOnDone: false };
		const status = await api.pushStatus(subscription.endpoint);
		return {
			supported: true,
			subscribed: status.subscribed,
			notifyOnDone: status.notifyOnDone,
		};
	} catch {
		return { supported: true, subscribed: false, notifyOnDone: false };
	}
}

/**
 * Enables push notifications on this device: asks permission, registers the service worker,
 * creates/reuses a `PushManager` subscription and posts it to the server.
 */
export async function enablePush(notifyOnDone = false): Promise<void> {
	const issue = pushSupportIssue();
	if (issue !== undefined) throw new Error(issue);
	if (Notification.permission === "denied") {
		throw new Error("Notifications are blocked in your browser settings.");
	}
	const permission =
		Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
	if (permission !== "granted") throw new Error("Notification permission was not granted.");

	const registration = await registerPushServiceWorker();
	if (!registration) throw new Error("Unable to register the notification service worker.");
	await navigator.serviceWorker.ready;

	const { publicKey } = await api.pushKey();
	const applicationServerKey = urlBase64ToUint8Array(publicKey) as unknown as BufferSource;
	const existing = await registration.pushManager.getSubscription();
	const subscription =
		existing ??
		(await registration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey,
		}));
	await api.pushSubscribe(subscriptionToJson(subscription), notifyOnDone);
}

/** Updates the "also notify when a turn finishes" preference for this device's subscription. */
export async function setNotifyOnDone(notifyOnDone: boolean): Promise<void> {
	const registration = await getRegistration();
	const subscription = await registration?.pushManager.getSubscription();
	if (!subscription) throw new Error("This device is not subscribed to notifications.");
	await api.pushSubscribe(subscriptionToJson(subscription), notifyOnDone);
}

/** Disables push notifications on this device (server record + browser subscription). */
export async function disablePush(): Promise<void> {
	const registration = await getRegistration();
	const subscription = await registration?.pushManager.getSubscription();
	if (!subscription) return;
	const { endpoint } = subscriptionToJson(subscription);
	try {
		await api.pushUnsubscribe(endpoint);
	} catch (error) {
		// The server record may already be gone; still drop the browser subscription.
		console.warn("Failed to remove the server push subscription", error);
	}
	try {
		await subscription.unsubscribe();
	} catch (error) {
		console.warn("Failed to unsubscribe the browser push subscription", error);
	}
}
