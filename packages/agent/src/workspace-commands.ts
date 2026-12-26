import { createUserInstructionConfigService } from "@cline/core";
import type { WorkspaceCommandView } from "@cline-remote/protocol";

/**
 * Lists the runtime slash commands (skills and workflows) configured for a workspace by scanning
 * Cline's standard instruction directories (`.cline/skills`, `.clinerules/skills`,
 * `.claude/skills`, `.agents/skills`, `~/.cline/skills`; workflows likewise, e.g.
 * `.cline/workflows`, `.clinerules/workflows`, `~/.cline/workflows`).
 *
 * Any failure (unreadable directories, watcher errors) resolves to an empty list — the composer
 * simply shows no workspace commands for the machine.
 */
export async function listWorkspaceCommands(
	workspaceRoot: string,
): Promise<WorkspaceCommandView[]> {
	let service: ReturnType<typeof createUserInstructionConfigService> | undefined;
	try {
		service = createUserInstructionConfigService({
			skills: { workspacePath: workspaceRoot },
			workflows: { workspacePath: workspaceRoot },
		});
		await service.start();
		const commands = service.listRuntimeCommands();
		return commands.map((command) => {
			const view: WorkspaceCommandView = { name: command.name, kind: command.kind };
			const description = command.description?.trim();
			if (description !== undefined && description.length > 0) view.description = description;
			return view;
		});
	} catch {
		return [];
	} finally {
		try {
			service?.stop();
		} catch {
			// Ignore watcher shutdown failures — the snapshot was already read.
		}
	}
}
