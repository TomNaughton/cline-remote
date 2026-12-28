/* Push service worker for Cline Remote: shows approval / turn notifications and deep-links
 * clicks back into the app. Notifications are skipped while a visible, focused app window is
 * open (the in-app toasts/modals already cover the user's attention). */

self.addEventListener("install", () => {
	void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
	const type = event.data?.type;
	if (type === "skipWaiting") {
		void self.skipWaiting();
	} else if (type === "clientsClaim") {
		event.waitUntil(self.clients.claim());
	}
});

function notificationContent(payload) {
	const kind = payload.kind || "approval";
	const machineName = payload.machineName || "Cline Remote";
	const sessionLabel = payload.sessionTitle || payload.sessionId || "";
	if (kind === "approval") {
		return {
			title: `${machineName} needs approval`,
			body: [payload.text || "A tool wants to run", sessionLabel].filter(Boolean).join(" · "),
		};
	}
	if (kind === "turn.error") {
		return {
			title: `Turn failed — ${machineName}`,
			body: payload.text || sessionLabel || "A turn ended with an error.",
		};
	}
	return {
		title: `Turn finished — ${machineName}`,
		body: sessionLabel || "A turn completed.",
	};
}

async function hasVisibleFocusedClient() {
	const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	return clients.some((client) => client.focused && client.visibilityState === "visible");
}

async function showPushNotification(payload) {
	if (await hasVisibleFocusedClient()) return;
	const kind = payload.kind || "approval";
	const isApproval = kind === "approval";
	const content = notificationContent(payload);
	const tag = isApproval
		? `approval:${payload.approvalId || payload.sessionId || "request"}`
		: `${kind}:${payload.sessionId || "session"}`;
	const options = {
		body: content.body,
		tag,
		data: payload,
		icon: "/icon.svg",
		badge: "/icon.svg",
		renotify: isApproval,
		requireInteraction: isApproval,
		actions: isApproval
			? [
					{ action: "approve", title: "Approve" },
					{ action: "reject", title: "Reject" },
				]
			: [],
	};
	await self.registration.showNotification(content.title, options);
}

self.addEventListener("push", (event) => {
	let payload = {};
	if (event.data) {
		try {
			payload = event.data.json();
		} catch {
			payload = { kind: "approval", text: event.data.text() };
		}
	}
	event.waitUntil(showPushNotification(payload));
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const payload = event.notification.data || {};
	const params = new URLSearchParams();
	if (payload.sessionId) params.set("session", payload.sessionId);
	if (payload.kind === "approval" && payload.approvalId) params.set("approval", payload.approvalId);
	if (payload.machineId) params.set("machine", payload.machineId);
	const query = params.toString();
	const target = new URL(query.length > 0 ? `/?${query}` : "/", self.location.origin).href;

	event.waitUntil(
		(async () => {
			const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
			for (const client of clients) {
				if (new URL(client.url).origin !== self.location.origin) continue;
				try {
					const focused = await client.focus();
					await (focused || client).navigate(target);
				} catch {
					await client.navigate(target).catch(() => {});
				}
				return;
			}
			await self.clients.openWindow(target);
		})(),
	);
});
