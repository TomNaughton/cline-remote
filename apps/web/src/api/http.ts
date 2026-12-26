import type { MachineView } from "@cline-remote/protocol";

/** Error thrown by the HTTP helpers; carries the server's `status` and `error` code. */
export class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		/** Seconds until the next login attempt is allowed (429 responses only). */
		readonly retryAfterSec?: number,
	) {
		super(message);
		this.name = "HttpError";
	}
}

interface ApiErrorBody {
	error?: unknown;
	message?: unknown;
}

export interface PairingTokenResponse {
	machineId: string;
	name: string;
	token: string;
	connectCommand: string;
	connectDockerCommand: string;
}

export interface RotateTokenResponse {
	token: string;
	connectCommand: string;
}

export interface AuditEntryView {
	id: number;
	ts: number;
	actor: string;
	machineId?: string;
	sessionId?: string;
	action: string;
	detail?: string;
}

function parseRetryAfter(response: Response): number | undefined {
	const raw = response.headers.get("retry-after");
	if (raw === null) return undefined;
	const seconds = Number.parseInt(raw, 10);
	return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
	let response: Response;
	try {
		response = await fetch(path, {
			credentials: "include",
			...init,
			headers: {
				...(init.body !== undefined ? { "content-type": "application/json" } : {}),
				...init.headers,
			},
		});
	} catch {
		throw new HttpError(0, "network_error", "Unable to reach the server.");
	}

	const text = await response.text();
	let body: unknown;
	if (text.length > 0) {
		try {
			body = JSON.parse(text);
		} catch {
			body = undefined;
		}
	}

	if (!response.ok) {
		const errorBody = (typeof body === "object" && body !== null ? body : {}) as ApiErrorBody;
		const code = typeof errorBody.error === "string" ? errorBody.error : "error";
		const message =
			typeof errorBody.message === "string" && errorBody.message.length > 0
				? errorBody.message
				: `Request failed with status ${response.status}.`;
		throw new HttpError(response.status, code, message, parseRetryAfter(response));
	}

	return body as T;
}

export const api = {
	login(password: string): Promise<{ user: { name: string } }> {
		return request("/api/auth/login", {
			method: "POST",
			body: JSON.stringify({ password }),
		});
	},

	async logout(): Promise<void> {
		await request<{ ok: true }>("/api/auth/logout", { method: "POST" });
	},

	me(): Promise<{ user: { name: string } }> {
		return request("/api/auth/me");
	},

	listMachines(): Promise<{ machines: MachineView[] }> {
		return request("/api/machines");
	},

	createPairingToken(name: string): Promise<PairingTokenResponse> {
		return request("/api/machines/pairing-token", {
			method: "POST",
			body: JSON.stringify({ name }),
		});
	},

	rotateToken(id: string): Promise<RotateTokenResponse> {
		return request(`/api/machines/${encodeURIComponent(id)}/rotate-token`, { method: "POST" });
	},

	revokeMachine(id: string): Promise<{ ok: true }> {
		return request(`/api/machines/${encodeURIComponent(id)}`, { method: "DELETE" });
	},

	auditMachine(id: string): Promise<{ entries: AuditEntryView[] }> {
		return request(`/api/machines/${encodeURIComponent(id)}/audit`);
	},
};
