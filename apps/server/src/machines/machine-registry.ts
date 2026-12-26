import { type MachineView, ProtocolError, WS_CLOSE } from "@cline-remote/protocol";
import type { AuditRepo } from "../db/audit-repo.js";
import type { MachineRecord, MachinesRepo } from "../db/machines-repo.js";
import type { Logger } from "../log.js";
import type { AgentConnection } from "./agent-connection.js";

export type RegistryChangeListener = (views: MachineView[]) => void;

/**
 * Live agent connections + their persisted machine records.
 *
 * `listViews()` merges `MachinesRepo.list()` with connection state (`online`, `connectedAt`) and
 * the last reported hub health. `onChange` fires on attach/detach and whenever the machine list
 * or agent info changes (the browser relay pushes `machines` frames from it in step 05).
 */
export class MachineRegistry {
	private readonly connections = new Map<string, AgentConnection>();
	private readonly listeners = new Set<RegistryChangeListener>();

	constructor(
		private readonly repo: MachinesRepo,
		private readonly logger: Logger,
		private readonly audit?: AuditRepo,
	) {}

	/**
	 * Attaches a freshly handshaken connection. If the machine already has a live connection the
	 * older one is closed with {@link WS_CLOSE.replaced} (`machine_replaced`) and the replacement
	 * is audited; newest wins because agent restarts are common.
	 */
	attach(conn: AgentConnection, machine: MachineRecord): void {
		const previous = this.connections.get(machine.id);
		this.connections.set(machine.id, conn);

		if (previous && previous !== conn) {
			this.logger.warn(
				{ machineId: machine.id, previousConnectedAt: previous.connectedAt },
				"replacing existing agent connection",
			);
			this.audit?.append({
				actor: "system",
				machineId: machine.id,
				action: "machine.replaced",
			});
			previous.close(WS_CLOSE.replaced, "machine_replaced");
		}

		conn.onClose((reason) => {
			// Ignore stale connections (already replaced or detached).
			if (this.connections.get(machine.id) !== conn) return;
			this.detachInternal(machine.id, reason);
		});

		this.logger.info({ machineId: machine.id, hostname: machine.hostname }, "agent connected");
		this.emitChange();
	}

	/** Detaches a machine's live connection (no-op when none is attached). */
	detach(machineId: string, reason: string): void {
		this.detachInternal(machineId, reason);
	}

	/** Returns the live connection or throws `ProtocolError("machine_offline")`. */
	connectionFor(machineId: string): AgentConnection {
		const conn = this.connections.get(machineId);
		if (!conn?.isOpen) {
			throw new ProtocolError("machine_offline", `Machine ${machineId} is offline`);
		}
		return conn;
	}

	/** Returns the attached connection (even if closing) or `undefined`. */
	getConnection(machineId: string): AgentConnection | undefined {
		return this.connections.get(machineId);
	}

	isOnline(machineId: string): boolean {
		return this.connections.get(machineId)?.isOpen ?? false;
	}

	listViews(): MachineView[] {
		const records = this.repo.list();
		this.logger.debug({ count: records.length }, "listing machine views");
		return records.map((record) => this.toView(record));
	}

	getView(machineId: string): MachineView | undefined {
		const record = this.repo.findById(machineId);
		if (!record || record.revokedAt !== undefined) return undefined;
		return this.toView(record);
	}

	/** Fires `cb` with the current machine views whenever the registry state changes. */
	onChange(cb: RegistryChangeListener): () => void {
		this.listeners.add(cb);
		return () => {
			this.listeners.delete(cb);
		};
	}

	/** Pushes the current views to `onChange` listeners (call after persisted agent info changes). */
	notifyChanged(): void {
		this.emitChange();
	}

	private detachInternal(machineId: string, reason: string): void {
		const conn = this.connections.get(machineId);
		if (!conn) return;
		this.connections.delete(machineId);
		this.repo.touch(machineId, Date.now());
		this.logger.info({ machineId, reason }, "agent disconnected");
		this.audit?.append({
			actor: "system",
			machineId,
			action: "machine.disconnected",
			detail: { reason },
		});
		this.emitChange();
	}

	private emitChange(): void {
		if (this.listeners.size === 0) return;
		const views = this.listViews();
		for (const listener of [...this.listeners]) {
			try {
				listener(views);
			} catch (error) {
				this.logger.error({ err: error }, "machine registry listener failed");
			}
		}
	}

	private toView(record: MachineRecord): MachineView {
		const conn = this.connections.get(record.id);
		const online = conn?.isOpen ?? false;
		return {
			id: record.id,
			name: record.name,
			online,
			hostname: record.hostname,
			platform: record.platform,
			agentVersion: record.agentVersion,
			clineVersion: record.clineVersion,
			workspaces: record.workspaces,
			hubHealthy: record.hubHealthy,
			lastSeenAt: record.lastSeenAt,
			...(online && conn ? { connectedAt: conn.connectedAt } : {}),
		};
	}
}
