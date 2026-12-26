import type { MachineView } from "@cline-remote/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MachineCard } from "./MachineCard";

const machine: MachineView = {
	id: "m_1",
	name: "Toms-Laptop",
	online: true,
	hostname: "Tom",
	platform: "win32",
	clineVersion: "0.2.3",
	agentVersion: "0.1.0",
	workspaces: ["C:\\Users\\me\\Downloads\\cline-remote\\cline-remote"],
	hubHealthy: true,
};

function render(view: MachineView = machine): string {
	return renderToStaticMarkup(
		createElement(MachineCard, {
			machine: view,
			selected: false,
			onSelect: () => {},
			onRotateToken: () => {},
			onRevoke: () => {},
			onViewAudit: () => {},
		}),
	);
}

describe("MachineCard", () => {
	it("renders the PC connection without showing any workspace name", () => {
		const html = render();
		expect(html).toContain("Toms-Laptop");
		expect(html).toContain("Tom · win32");
		// Workspaces belong to sessions, not to the PC connection.
		expect(html).not.toContain("cline-remote");
		expect(html).not.toContain("C:\\Users\\me");
	});
});
