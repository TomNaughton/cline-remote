import { ProtocolError, WS_CLOSE } from "@cline-remote/protocol";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { requireRole } from "../auth/require-auth.js";
import { generatePairingToken, hashToken } from "../auth/token.js";
import type { AuditRepo } from "../db/audit-repo.js";
import type { MachineRecord, MachinesRepo } from "../db/machines-repo.js";
import type { MachineRegistry } from "../machines/machine-registry.js";

export interface MachineRoutesDeps {
	machines: MachinesRepo;
	audit: AuditRepo;
	registry: MachineRegistry;
	/** Base URL shown in agent commands: `CLINE_REMOTE_PUBLIC_URL` or the listening address. */
	publicUrl: () => string;
}

const MAX_NAME_LENGTH = 80;
const AUDIT_PAGE_LIMIT = 100;

function buildConnectCommand(baseUrl: string, token: string): string {
	return `npx cline-remote-agent --server ${baseUrl} --token ${token} --workspace /path/to/repo`;
}

function buildConnectDockerCommand(baseUrl: string, token: string): string {
	return [
		"docker run --rm",
		`-e CLINE_REMOTE_SERVER=${baseUrl}`,
		`-e CLINE_REMOTE_TOKEN=${token}`,
		// Cline's data dir is `~/.cline/data` (settings/, sessions/, db/) — mount `~/.cline` rw.
		"-e CLINE_DATA_DIR=/home/node/.cline/data",
		"-v /path/to/repo:/workspace",
		"-v ~/.cline:/home/node/.cline",
		"cline-remote-agent",
		"--workspace /workspace",
	].join(" ");
}

function actorOf(request: FastifyRequest): string {
	return request.user?.username ?? "anonymous";
}

function parseMachineName(body: unknown): string {
	const raw = (body as { name?: unknown } | null | undefined)?.name;
	if (typeof raw !== "string") {
		throw new ProtocolError("invalid_params", "name must be a string of 1..80 characters");
	}
	const name = raw.trim();
	if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
		throw new ProtocolError("invalid_params", "name must be a string of 1..80 characters");
	}
	return name;
}

function requireMachine(machines: MachinesRepo, machineId: string): MachineRecord {
	const record = machines.findById(machineId);
	if (!record) {
		throw new ProtocolError("not_found", `Machine not found: ${machineId}`);
	}
	return record;
}

/**
 * Machine management API (all routes run behind `requireAuth`):
 * list, create pairing token, rotate token, revoke, audit trail.
 */
export function createMachineRoutes(deps: MachineRoutesDeps): FastifyPluginAsync {
	const { machines, audit, registry, publicUrl } = deps;
	const adminOnly = requireRole(["admin"], audit);

	return async (app) => {
		app.get("/api/machines", async () => ({ machines: registry.listViews() }));

		app.post("/api/machines/pairing-token", { preHandler: adminOnly }, async (request, reply) => {
			const name = parseMachineName(request.body);
			const token = generatePairingToken();
			const machine = machines.create({ name, tokenHash: hashToken(token) });
			const baseUrl = publicUrl();
			audit.append({
				actor: actorOf(request),
				machineId: machine.id,
				action: "machine.token_created",
				detail: { name },
			});
			registry.notifyChanged();
			return reply.code(200).send({
				machineId: machine.id,
				name: machine.name,
				token,
				connectCommand: buildConnectCommand(baseUrl, token),
				connectDockerCommand: buildConnectDockerCommand(baseUrl, token),
			});
		});

		app.post<{ Params: { id: string } }>(
			"/api/machines/:id/rotate-token",
			{ preHandler: adminOnly },
			async (request) => {
				const machine = requireMachine(machines, request.params.id);
				if (machine.revokedAt !== undefined) {
					throw new ProtocolError("not_found", `Machine not found: ${machine.id}`);
				}
				const token = generatePairingToken();
				machines.rotateToken(machine.id, hashToken(token));
				registry.getConnection(machine.id)?.close(WS_CLOSE.revoked, "revoked");
				audit.append({
					actor: actorOf(request),
					machineId: machine.id,
					action: "machine.token_rotated",
				});
				return {
					token,
					connectCommand: buildConnectCommand(publicUrl(), token),
				};
			},
		);

		app.delete<{ Params: { id: string } }>(
			"/api/machines/:id",
			{ preHandler: adminOnly },
			async (request) => {
				const machine = requireMachine(machines, request.params.id);
				if (machine.revokedAt !== undefined) {
					throw new ProtocolError("not_found", `Machine not found: ${machine.id}`);
				}
				machines.revoke(machine.id);
				registry.getConnection(machine.id)?.close(WS_CLOSE.revoked, "revoked");
				audit.append({
					actor: actorOf(request),
					machineId: machine.id,
					action: "machine.revoked",
				});
				registry.notifyChanged();
				return { ok: true };
			},
		);

		app.get<{ Params: { id: string } }>(
			"/api/machines/:id/audit",
			{ preHandler: adminOnly },
			async (request) => {
				// Revoked machines keep their row for the audit trail, so they stay readable here.
				const machine = requireMachine(machines, request.params.id);
				return { entries: audit.list({ limit: AUDIT_PAGE_LIMIT, machineId: machine.id }) };
			},
		);
	};
}
