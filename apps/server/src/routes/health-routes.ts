import { readFileSync } from "node:fs";
import type { FastifyPluginAsync } from "fastify";
import type { MachineRegistry } from "../machines/machine-registry.js";

let cachedVersion: string | undefined;

/** Reads the server version from `apps/server/package.json` (falls back to "0.0.0"). */
function serverVersion(): string {
	if (cachedVersion !== undefined) return cachedVersion;
	try {
		const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
		const parsed = JSON.parse(raw) as { version?: unknown };
		cachedVersion = typeof parsed.version === "string" ? parsed.version : "0.0.0";
	} catch {
		cachedVersion = "0.0.0";
	}
	return cachedVersion;
}

export interface HealthRoutesDeps {
	registry: MachineRegistry;
	now?: () => number;
}

/** `GET /healthz` — unauthenticated liveness/readiness JSON. */
export function createHealthRoutes(deps: HealthRoutesDeps): FastifyPluginAsync {
	const now = deps.now ?? Date.now;
	const startedAt = now();

	return async (app) => {
		app.get("/healthz", async () => ({
			ok: true,
			version: serverVersion(),
			machinesOnline: deps.registry.listViews().filter((machine) => machine.online).length,
			uptimeSec: Math.max(0, Math.floor((now() - startedAt) / 1000)),
		}));
	};
}
