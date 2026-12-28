import type { MachineView, SessionSummary } from "@cline-remote/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	state: {
		selectedMachineId: "m_test" as string | undefined,
		machines: [] as MachineView[],
		sessionsByMachine: {} as Record<string, SessionSummary[]>,
		activeSessionId: undefined as string | undefined,
		chat: { streaming: false },
		searchStatusByMachine: {} as Record<string, string>,
		actions: {
			selectSession: vi.fn(),
			newSession: vi.fn(),
			deleteSession: vi.fn(),
			refreshSessions: vi.fn(),
			pushToast: vi.fn(),
			searchSessions: vi.fn(async () => []),
		},
	},
}));

vi.mock("../lib/store", () => ({
	useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));

import { SessionList } from "./SessionList";

const MACHINE_ID = "m_test";

function renderSessions(sessions: SessionSummary[]): string {
	mocks.state.selectedMachineId = MACHINE_ID;
	mocks.state.machines = [
		{
			id: MACHINE_ID,
			name: "Toms-Laptop",
			online: true,
			workspaces: ["C:\\Users\\me\\Downloads\\app\\app"],
			hubHealthy: true,
		},
	];
	mocks.state.sessionsByMachine = { [MACHINE_ID]: sessions };
	mocks.state.activeSessionId = undefined;
	return renderToStaticMarkup(createElement(SessionList));
}

describe("SessionList", () => {
	it("groups sessions by workspace under expandable headers", () => {
		const html = renderSessions([
			{
				sessionId: "s1",
				title: "First Downloads session",
				workspaceRoot: "C:\\Users\\me\\Downloads\\app\\app",
			},
			{
				sessionId: "s2",
				title: "Projects session",
				workspaceRoot: "C:\\Users\\me\\Projects\\App",
			},
			{
				sessionId: "s3",
				title: "Second Downloads session",
				workspaceRoot: "c:\\Users\\me\\Downloads\\app\\app",
			},
		]);

		// Two workspace groups (the casing variant of Downloads\app\app merges) with
		// expandable headers; colliding folder names are qualified with the parent folder.
		expect(html.match(/aria-expanded="true"/g)).toHaveLength(2);
		expect(html).toContain("app/app");
		expect(html).toContain("Projects/App");
		expect(html).toContain(">2</span>");
		expect(html).toContain("First Downloads session");
		expect(html).toContain("Second Downloads session");
		expect(html).toContain("Projects session");
		expect(html).toContain('title="C:\\Users\\me\\Downloads\\app\\app"');
	});

	it("shows sessions without a workspace under a No workspace group", () => {
		const html = renderSessions([{ sessionId: "s4", title: "Loose session" }]);
		expect(html).toContain("No workspace");
		expect(html).toContain("Loose session");
	});

	it("renders the session filter input above the session list", () => {
		const html = renderSessions([{ sessionId: "s1", title: "First session" }]);
		expect(html).toContain('placeholder="Filter sessions…"');
		expect(html).toContain('aria-label="Filter sessions"');
		expect(html.indexOf('aria-label="Filter sessions"')).toBeLessThan(
			html.indexOf("First session"),
		);
	});
});
