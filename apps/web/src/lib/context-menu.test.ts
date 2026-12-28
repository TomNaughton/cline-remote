import { describe, expect, it } from "vitest";
import {
	clampMenuPosition,
	eventTargetDefersToNative,
	isContextMenuKeyEvent,
	shouldDeferToNativeMenu,
} from "./context-menu";

describe("clampMenuPosition", () => {
	const size = { width: 200, height: 160 };
	const viewport = { width: 1000, height: 800 };

	it("keeps a menu opened well inside the viewport at the pointer", () => {
		expect(clampMenuPosition({ x: 100, y: 120 }, size, viewport)).toEqual({ x: 100, y: 120 });
	});

	it("shifts left so a menu near the right edge stays inside the viewport", () => {
		expect(clampMenuPosition({ x: 950, y: 100 }, size, viewport)).toEqual({ x: 792, y: 100 });
	});

	it("flips above the pointer when there is not enough room below", () => {
		expect(clampMenuPosition({ x: 100, y: 700 }, size, viewport)).toEqual({ x: 100, y: 540 });
	});

	it("clamps to the top margin when the menu cannot fit above either", () => {
		expect(clampMenuPosition({ x: 100, y: 780 }, { width: 200, height: 900 }, viewport)).toEqual({
			x: 100,
			y: 8,
		});
	});

	it("respects a custom margin", () => {
		expect(clampMenuPosition({ x: 0, y: 0 }, size, viewport, 20)).toEqual({ x: 20, y: 20 });
	});
});

describe("shouldDeferToNativeMenu", () => {
	it("defers on editable controls", () => {
		expect(shouldDeferToNativeMenu("TEXTAREA", false, "")).toBe(true);
		expect(shouldDeferToNativeMenu("input", false, "")).toBe(true);
		expect(shouldDeferToNativeMenu("SELECT", false, "")).toBe(true);
		expect(shouldDeferToNativeMenu("DIV", true, "")).toBe(true);
	});

	it("defers while text is selected", () => {
		expect(shouldDeferToNativeMenu("DIV", false, "some words")).toBe(true);
	});

	it("uses our menu on regular elements without a selection", () => {
		expect(shouldDeferToNativeMenu("DIV", false, "")).toBe(false);
		expect(shouldDeferToNativeMenu("BUTTON", false, "")).toBe(false);
		expect(shouldDeferToNativeMenu(undefined, false, "")).toBe(false);
	});
});

describe("eventTargetDefersToNative", () => {
	it("defers inside editable regions and links via closest()", () => {
		const target = { tagName: "SPAN", closest: () => ({ tagName: "A" }) };
		expect(eventTargetDefersToNative(target as unknown as EventTarget, "")).toBe(true);
	});

	it("defers on a contenteditable element", () => {
		const target = { tagName: "DIV", isContentEditable: true };
		expect(eventTargetDefersToNative(target as unknown as EventTarget, "")).toBe(true);
	});

	it("opens our menu on a plain element without a selection", () => {
		const target = { tagName: "DIV", closest: () => null };
		expect(eventTargetDefersToNative(target as unknown as EventTarget, "")).toBe(false);
	});

	it("defers when the selection is not empty", () => {
		expect(eventTargetDefersToNative({ tagName: "DIV" } as unknown as EventTarget, "copy me")).toBe(
			true,
		);
	});
});

describe("isContextMenuKeyEvent", () => {
	it("recognizes the Context Menu key and Shift+F10", () => {
		expect(isContextMenuKeyEvent({ key: "ContextMenu" })).toBe(true);
		expect(isContextMenuKeyEvent({ key: "F10", shiftKey: true })).toBe(true);
	});

	it("ignores other keys", () => {
		expect(isContextMenuKeyEvent({ key: "F10" })).toBe(false);
		expect(isContextMenuKeyEvent({ key: "F10", shiftKey: false })).toBe(false);
		expect(isContextMenuKeyEvent({ key: "Enter", shiftKey: true })).toBe(false);
	});
});
