import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ContextMenuItem } from "../lib/context-menu";
import { ContextMenuPanel } from "./ContextMenu";

const ITEMS: ContextMenuItem[] = [
	{ type: "item", id: "copy", label: "Copy session ID", onSelect: () => {} },
	{
		type: "item",
		id: "rename",
		label: "Rename…",
		disabled: true,
		reason: "Machine is offline",
		onSelect: () => {},
	},
	{ type: "separator" },
	{ type: "item", id: "delete", label: "Delete session", danger: true, onSelect: () => {} },
];

function render(items: ContextMenuItem[] = ITEMS): string {
	return renderToStaticMarkup(
		createElement(ContextMenuPanel, {
			items,
			ariaLabel: "Session actions",
			x: 12,
			y: 24,
			onActivate: () => {},
		}),
	);
}

describe("ContextMenuPanel", () => {
	it("renders an ARIA menu with items, disabled state, danger styling and separators", () => {
		const html = render();
		expect(html).toContain('role="menu"');
		expect(html).toContain('aria-label="Session actions"');
		expect(html).toContain('role="menuitem"');
		expect(html).toContain("Copy session ID");
		expect(html).toContain("Rename…");
		expect(html).toContain('disabled=""');
		expect(html).toContain('title="Machine is offline"');
		expect(html).toContain("text-red-400");
		expect(html).toContain("<hr");
	});

	it("positions the menu at the given point", () => {
		const html = render();
		expect(html).toContain("left:12px");
		expect(html).toContain("top:24px");
	});
});
