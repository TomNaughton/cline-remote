import {
	type KeyboardEvent,
	type KeyboardEventHandler,
	type Ref,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	type ContextMenuItem,
	type ContextMenuState,
	clampMenuPosition,
	useContextMenuStore,
} from "../lib/context-menu";

const MENU_MIN_WIDTH_PX = 176;

export interface ContextMenuPanelProps {
	items: ContextMenuItem[];
	ariaLabel: string;
	x: number;
	y: number;
	menuRef?: Ref<HTMLDivElement>;
	onActivate: (item: ContextMenuItem) => void;
	onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
}

/**
 * The menu box itself (no portal, positioning or global listeners) — exported so it can be
 * snapshot-tested with `renderToStaticMarkup` in the node test environment.
 */
export function ContextMenuPanel({
	items,
	ariaLabel,
	x,
	y,
	menuRef,
	onActivate,
	onKeyDown,
}: ContextMenuPanelProps) {
	return (
		<div
			ref={menuRef}
			role="menu"
			aria-label={ariaLabel}
			tabIndex={-1}
			style={{ left: x, top: y, minWidth: MENU_MIN_WIDTH_PX }}
			onContextMenu={(event) => event.preventDefault()}
			onKeyDown={onKeyDown}
			className="fixed z-[80] max-w-xs rounded-lg border border-slate-700 bg-slate-900 py-1 shadow-2xl outline-none"
		>
			{items.map((item, index) =>
				item.type === "separator" ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: separators carry no identity.
					<hr key={`separator-${index}`} className="my-1 border-slate-800" />
				) : (
					<button
						key={item.id}
						type="button"
						role="menuitem"
						disabled={item.disabled}
						title={item.disabled === true ? item.reason : item.hint}
						onClick={() => onActivate(item)}
						className={`flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left text-xs transition-colors pointer-coarse:min-h-11 pointer-coarse:text-sm ${
							item.danger === true
								? "text-red-400 hover:bg-red-950/60 hover:text-red-300 disabled:text-red-400/50"
								: "text-slate-200 hover:bg-slate-800 hover:text-slate-50"
						} disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent`}
					>
						<span className="truncate">{item.label}</span>
						{item.hint !== undefined && (
							<span className="shrink-0 font-mono text-[10px] text-slate-500">{item.hint}</span>
						)}
					</button>
				),
			)}
		</div>
	);
}

interface MenuPosition {
	menu: ContextMenuState;
	x: number;
	y: number;
}

/**
 * Renders the app-wide context menu in a portal at the body level: clamps to the viewport, focuses
 * the first item, supports ArrowUp/Down/Home/End/Escape/Tab, closes on outside clicks, other
 * context menus, scroll, resize and blur, and restores focus to the trigger on close.
 * Mount once in `AppShell`.
 */
export function ContextMenuHost() {
	const menu = useContextMenuStore((state) => state.menu);
	const closeContextMenu = useContextMenuStore((state) => state.closeContextMenu);
	const menuRef = useRef<HTMLDivElement>(null);
	const [position, setPosition] = useState<MenuPosition | undefined>(undefined);
	const previousFocusRef = useRef<HTMLElement | null>(null);
	const wasOpenRef = useRef(false);

	// Capture where focus was before the menu opened; restore it when the menu closes without an
	// activation (Escape, outside click, scroll, resize, blur).
	useEffect(() => {
		const open = menu !== undefined;
		if (open && !wasOpenRef.current) {
			previousFocusRef.current =
				document.activeElement instanceof HTMLElement ? document.activeElement : null;
		} else if (!open && wasOpenRef.current) {
			const previous = previousFocusRef.current;
			previousFocusRef.current = null;
			previous?.focus?.();
		}
		wasOpenRef.current = open;
	}, [menu]);

	// Measure the rendered menu and clamp/flip it inside the viewport before paint.
	useLayoutEffect(() => {
		if (!menu) {
			setPosition(undefined);
			return;
		}
		const node = menuRef.current;
		if (node === null) return;
		const rect = node.getBoundingClientRect();
		const next = clampMenuPosition(
			{ x: menu.x, y: menu.y },
			{ width: rect.width, height: rect.height },
			{ width: window.innerWidth, height: window.innerHeight },
		);
		setPosition((current) =>
			current !== undefined && current.menu === menu && current.x === next.x && current.y === next.y
				? current
				: { menu, x: next.x, y: next.y },
		);
	}, [menu]);

	// Move focus into the menu when it opens (or is replaced by another menu).
	useEffect(() => {
		if (!menu) return;
		const node = menuRef.current;
		if (node === null) return;
		const first = node.querySelector<HTMLButtonElement>('button[role="menuitem"]:not([disabled])');
		(first ?? node).focus();
	}, [menu]);

	// Dismiss on outside pointerdown, another context menu, window resize/blur and any scroll.
	useEffect(() => {
		if (!menu) return;
		const targetIsInside = (target: EventTarget | null): boolean => {
			const node = menuRef.current;
			return node !== null && target instanceof Node && node.contains(target);
		};
		const onPointerDown = (event: PointerEvent) => {
			if (targetIsInside(event.target)) return;
			closeContextMenu();
		};
		const onContextMenu = (event: MouseEvent) => {
			if (targetIsInside(event.target)) return;
			// Another surface's handler runs after this capture listener and opens its own menu.
			closeContextMenu();
		};
		const onWindowChange = () => closeContextMenu();
		const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key !== "Escape" && event.key !== "Tab") return;
			// Capture on window (before a dialog's focus trap on document) so Escape/Tab closes the
			// menu, not the dialog the menu is rendered over.
			event.preventDefault();
			event.stopPropagation();
			closeContextMenu();
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("contextmenu", onContextMenu, true);
		window.addEventListener("keydown", onWindowKeyDown, true);
		window.addEventListener("resize", onWindowChange);
		window.addEventListener("blur", onWindowChange);
		window.addEventListener("scroll", onWindowChange, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("contextmenu", onContextMenu, true);
			window.removeEventListener("keydown", onWindowKeyDown, true);
			window.removeEventListener("resize", onWindowChange);
			window.removeEventListener("blur", onWindowChange);
			window.removeEventListener("scroll", onWindowChange, true);
		};
	}, [menu, closeContextMenu]);

	const activate = (item: ContextMenuItem) => {
		if (item.type !== "item" || item.disabled === true) return;
		const previous = previousFocusRef.current;
		previousFocusRef.current = null;
		closeContextMenu();
		// Restore the trigger synchronously so a dialog opened by the action captures it as its
		// previous focus and takes over from there.
		previous?.focus?.();
		item.onSelect();
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" || event.key === "Tab") {
			event.preventDefault();
			event.stopPropagation();
			closeContextMenu();
			return;
		}
		if (
			event.key !== "ArrowDown" &&
			event.key !== "ArrowUp" &&
			event.key !== "Home" &&
			event.key !== "End"
		) {
			return;
		}
		event.preventDefault();
		const node = menuRef.current;
		if (node === null) return;
		const items = Array.from(
			node.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])'),
		);
		if (items.length === 0) return;
		const active = document.activeElement;
		const currentIndex = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
		let nextIndex: number;
		if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = items.length - 1;
		else if (event.key === "ArrowDown")
			nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
		else
			nextIndex =
				currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
		items[nextIndex]?.focus();
	};

	if (!menu) return null;
	const resolved =
		position !== undefined && position.menu === menu ? position : { x: menu.x, y: menu.y };
	return createPortal(
		<ContextMenuPanel
			items={menu.items}
			ariaLabel={menu.ariaLabel}
			x={resolved.x}
			y={resolved.y}
			menuRef={menuRef}
			onActivate={activate}
			onKeyDown={onKeyDown}
		/>,
		document.body,
	);
}
