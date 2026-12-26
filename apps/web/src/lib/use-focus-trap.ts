import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
	'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps keyboard focus inside `containerRef` while `open` is true: focuses the first control,
 * cycles Tab / Shift+Tab, closes on Escape and restores focus to the previously focused element.
 */
export function useFocusTrap(
	open: boolean,
	containerRef: RefObject<HTMLElement | null>,
	onClose: () => void,
): void {
	const onCloseRef = useRef(onClose);

	useEffect(() => {
		onCloseRef.current = onClose;
	}, [onClose]);

	useEffect(() => {
		if (!open) return;
		const node = containerRef.current;
		if (!node) return;

		const previouslyFocused = document.activeElement as HTMLElement | null;
		const focusables = (): HTMLElement[] =>
			Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
				(element) => element.tabIndex >= 0 && element.offsetParent !== null,
			);
		(focusables()[0] ?? node).focus();

		const onKeyDown = (event: KeyboardEvent) => {
			// A dialog opened inside this container (e.g. "Add machine" inside the sidebar drawer)
			// owns the keyboard through its own trap until it closes.
			if (node.querySelector('[role="dialog"][aria-modal="true"]') !== null) return;
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				onCloseRef.current();
				return;
			}
			if (event.key !== "Tab") return;
			const items = focusables();
			const first = items[0];
			const last = items[items.length - 1];
			if (!first || !last) return;
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		};

		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("keydown", onKeyDown, true);
			previouslyFocused?.focus?.();
		};
	}, [open, containerRef]);
}
