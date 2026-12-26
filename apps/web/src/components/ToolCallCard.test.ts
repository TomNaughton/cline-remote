import type { ToolEventView } from "@cline-remote/protocol";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolCallCard } from "./ToolCallCard";

function render(tool: ToolEventView): string {
	return renderToStaticMarkup(createElement(ToolCallCard, { tool }));
}

describe("ToolCallCard", () => {
	it("renders collapsed by default with a short description of the action", () => {
		const html = render({
			id: "call_1",
			toolCallId: "call_1",
			name: "editor",
			state: "output-available",
			input: { path: "/repo/apps/web/src/App.tsx", old_text: "a", new_text: "b" },
			output: { ok: true },
		});
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("Edit …/src/App.tsx");
		expect(html).toContain("completed");
		// Collapsed: the JSON detail sections are not rendered.
		expect(html).not.toContain("Input");
		expect(html).not.toContain("Output");
	});

	it("describes run_commands and surfaces the failure reason in the header", () => {
		const html = render({
			id: "call_2",
			toolCallId: "call_2",
			name: "run_commands",
			state: "output-error",
			input: { commands: ["npm test"] },
			error: "Rejected by user.",
		});
		expect(html).toContain("Run npm test — Rejected by user.");
		expect(html).toContain("failed");
	});

	it("renders without a description when the input carries nothing displayable", () => {
		const html = render({ id: "call_3", name: "custom", state: "input-available" });
		expect(html).toContain('aria-expanded="false"');
		expect(html).toContain("running");
		expect(html).toContain("custom");
	});
});
