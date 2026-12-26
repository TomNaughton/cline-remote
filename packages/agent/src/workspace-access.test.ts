import path from "node:path";
import { ProtocolError } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { normalizeWorkspaceKey, resolveWorkspaceRoot } from "./workspace-access.js";

const configured = ["/repo", "/other"];

describe("resolveWorkspaceRoot", () => {
	it("returns the primary configured workspace for blank requests", async () => {
		await expect(resolveWorkspaceRoot(undefined, { configured })).resolves.toBe("/repo");
		await expect(resolveWorkspaceRoot("   ", { configured })).resolves.toBe("/repo");
	});

	it("fails when no workspace is configured and none is requested", async () => {
		await expect(resolveWorkspaceRoot(undefined, { configured: [] })).rejects.toBeInstanceOf(
			ProtocolError,
		);
	});

	it("matches configured workspaces without probing the filesystem", async () => {
		let probed = false;
		const isDirectory = async (): Promise<boolean> => {
			probed = true;
			return false;
		};
		await expect(resolveWorkspaceRoot("/other", { configured, isDirectory })).resolves.toBe(
			"/other",
		);
		await expect(resolveWorkspaceRoot("/other/", { configured, isDirectory })).resolves.toBe(
			"/other",
		);
		expect(probed).toBe(false);
		expect(normalizeWorkspaceKey("/repo")).toBe(normalizeWorkspaceKey("/repo/"));
	});

	it("accepts existing custom absolute directories", async () => {
		const custom = path.resolve("/custom/place");
		const seen: string[] = [];
		const resolved = await resolveWorkspaceRoot(custom, {
			configured,
			isDirectory: async (target) => {
				seen.push(target);
				return true;
			},
		});
		expect(resolved).toBe(path.resolve(custom));
		expect(seen).toEqual([path.resolve(custom)]);
	});

	it("rejects relative and missing custom workspaces with invalid_params", async () => {
		const relative = await resolveWorkspaceRoot("relative/dir", {
			configured,
			isDirectory: async () => true,
		}).catch((error: unknown) => error);
		expect(relative).toBeInstanceOf(ProtocolError);
		expect((relative as ProtocolError).code).toBe("invalid_params");
		expect((relative as ProtocolError).message).toContain("must be absolute");

		const missing = await resolveWorkspaceRoot(path.resolve("/missing/place"), {
			configured,
			isDirectory: async () => false,
		}).catch((error: unknown) => error);
		expect(missing).toBeInstanceOf(ProtocolError);
		expect((missing as ProtocolError).code).toBe("invalid_params");
		expect((missing as ProtocolError).message).toContain("does not exist on this machine");
	});
});
