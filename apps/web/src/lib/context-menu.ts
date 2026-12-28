import { create } from "zustand";

/** One entry of a context menu: an actionable item or a separator line. */
export type ContextMenuItem =
	| {
			type: "item";
			/** Stable key for React rendering. */
			id: string;
			label: string;
			onSelect: () => void;
			disabled?: boolean;
			/** Tooltip explaining why the item is disabled. */
			reason?: string;
			/** Destructive action styling (e.g. delete / revoke). */
			danger?: boolean;
			/** Small right-aligned hint (e.g. a shortcut or a value). */
			hint?: string;
	  }
	| { type: "separator" };

/** The open menu: pointer position, items, accessible name and optional trigger id. */
export interface ContextMenuState {
	x: number;
	y: number;
	items: ContextMenuItem[];
	ariaLabel: string;
	/** Id of the trigger (e.g. a "⋯" button) so it can render `aria-expanded`. */
	ownerId?: string;
}

interface ContextMenuStore {
	menu?: ContextMenuState;
	openContextMenu(input: ContextMenuState): void;
	closeContextMenu(): void;
}

/** App-wide single context menu; `ContextMenuHost` renders it at the body level. */
export const useContextMenuStore = create<ContextMenuStore>()((set) => ({
	menu: undefined,
	openContextMenu: (input) => set({ menu: input }),
	closeContextMenu: () => set({ menu: undefined }),
}));

export interface MenuPoint {
	x: number;
	y: number;
}

export interface MenuSize {
	width: number;
	height: number;
}

export interface MenuViewport {
	width: number;
	height: number;
}

export const MENU_VIEWPORT_MARGIN = 8;

/**
 * Positions a menu at `point` (its top-left corner) and keeps it fully inside the viewport:
 * clamps horizontally, and flips above the point when it would overflow the bottom edge.
 */
export function clampMenuPosition(
	point: MenuPoint,
	size: MenuSize,
	viewport: MenuViewport,
	margin: number = MENU_VIEWPORT_MARGIN,
): MenuPoint {
	const maxX = Math.max(margin, viewport.width - size.width - margin);
	const x = Math.min(Math.max(point.x, margin), maxX);
	const maxY = Math.max(margin, viewport.height - size.height - margin);
	const y =
		point.y + size.height + margin <= viewport.height
			? Math.min(Math.max(point.y, margin), maxY)
			: Math.min(Math.max(point.y - size.height, margin), maxY);
	return { x, y };
}

const EDITABLE_TAGS: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);

/** Elements that keep the browser's own menu even when they are not editable themselves. */
const NATIVE_MENU_SELECTOR = "[contenteditable], input, textarea, select, a[href]";

/**
 * True when the browser's native context menu should be kept: editable controls (cut/copy/paste),
 * links (open in new tab), and any non-empty text selection (copy selection).
 */
export function shouldDeferToNativeMenu(
	tagName: string | undefined,
	isContentEditable: boolean,
	selectedText: string,
): boolean {
	if (selectedText.length > 0) return true;
	if (isContentEditable) return true;
	return tagName !== undefined && EDITABLE_TAGS.has(tagName.toUpperCase());
}

interface ContextTargetLike {
	tagName?: unknown;
	isContentEditable?: unknown;
	closest?: unknown;
}

/** Extracts the defer-to-native decision from a DOM event target plus the current selection. */
export function eventTargetDefersToNative(
	target: EventTarget | null,
	selectedText: string,
): boolean {
	const node = target as ContextTargetLike | null;
	if (node === null || typeof node !== "object") return selectedText.length > 0;
	const tagName = typeof node.tagName === "string" ? node.tagName : undefined;
	const editable =
		node.isContentEditable === true ||
		(typeof node.closest === "function" &&
			(node.closest as (selector: string) => unknown).call(node, NATIVE_MENU_SELECTOR) !== null);
	return shouldDeferToNativeMenu(tagName, editable, selectedText);
}

function currentSelectionText(): string {
	if (typeof window === "undefined") return "";
	return window.getSelection?.()?.toString() ?? "";
}

interface ContextMenuEventLike {
	clientX: number;
	clientY: number;
	target: EventTarget | null;
	preventDefault(): void;
	stopPropagation(): void;
}

export interface OpenContextMenuOptions {
	ariaLabel?: string;
	ownerId?: string;
}

function openAt(point: MenuPoint, items: ContextMenuItem[], options: OpenContextMenuOptions): void {
	useContextMenuStore.getState().openContextMenu({
		x: point.x,
		y: point.y,
		items,
		ariaLabel: options.ariaLabel ?? "Actions",
		...(options.ownerId !== undefined ? { ownerId: options.ownerId } : {}),
	});
}

/**
 * Opens the shared context menu at the pointer for a `contextmenu` event. Returns `false` (without
 * preventing the event) when there is nothing to show or the native menu must be kept — editable
 * controls, links, or selected text.
 */
export function openContextMenuFromEvent(
	event: ContextMenuEventLike,
	items: ContextMenuItem[],
	options: OpenContextMenuOptions = {},
): boolean {
	if (items.length === 0) return false;
	if (eventTargetDefersToNative(event.target, currentSelectionText())) return false;
	event.preventDefault();
	event.stopPropagation();
	openAt({ x: event.clientX, y: event.clientY }, items, options);
	return true;
}

/** Opens the shared context menu just below an element rect (used by "⋯" buttons and keys). */
export function openContextMenuAtRect(
	rect: { left: number; bottom: number },
	items: ContextMenuItem[],
	options: OpenContextMenuOptions = {},
): void {
	if (items.length === 0) return;
	openAt({ x: rect.left, y: rect.bottom + 4 }, items, options);
}

/** True for the Context Menu key and Shift+F10, which open a context menu from the keyboard. */
export function isContextMenuKeyEvent(event: { key: string; shiftKey?: boolean }): boolean {
	return event.key === "ContextMenu" || (event.shiftKey === true && event.key === "F10");
}
