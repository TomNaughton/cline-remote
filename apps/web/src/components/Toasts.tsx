import { useEffect } from "react";
import { copyWithFeedback } from "../lib/clipboard";
import { openContextMenuFromEvent } from "../lib/context-menu";
import { type Toast, useAppStore } from "../lib/store";

const TOAST_STYLES: Record<Toast["level"], string> = {
	info: "border-mint-800 bg-mint-950/95 text-mint-200",
	warn: "border-amber-700/70 bg-amber-950/95 text-amber-200",
	error: "border-red-900 bg-red-950/95 text-red-200",
};

const AUTO_DISMISS_MS = 6_000;

function ToastItem({ toast }: { toast: Toast }) {
	const dismiss = useAppStore((state) => state.actions.dismissToast);
	const pushToast = useAppStore((state) => state.actions.pushToast);

	useEffect(() => {
		if (toast.persistent) return;
		const timer = setTimeout(() => dismiss(toast.id), AUTO_DISMISS_MS);
		return () => clearTimeout(timer);
	}, [toast.id, toast.persistent, dismiss]);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: right-click copy enhancement; the dismiss button handles the action.
		<div
			role={toast.level === "error" ? "alert" : "status"}
			onContextMenu={(event) =>
				openContextMenuFromEvent(
					event,
					[
						{
							type: "item",
							id: "copy-notification",
							label: "Copy notification",
							onSelect: () => copyWithFeedback(toast.text, "notification", pushToast),
						},
					],
					{ ariaLabel: "Notification actions" },
				)
			}
			className={`pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-xl ${TOAST_STYLES[toast.level]}`}
		>
			<p className="min-w-0 flex-1 break-words">{toast.text}</p>
			<button
				type="button"
				aria-label="Dismiss notification"
				onClick={() => dismiss(toast.id)}
				className="shrink-0 rounded p-0.5 text-current opacity-70 hover:opacity-100 pointer-coarse:flex pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:items-center pointer-coarse:justify-center"
			>
				<svg
					viewBox="0 0 24 24"
					width="14"
					height="14"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					aria-hidden="true"
				>
					<path d="M6 6l12 12M18 6L6 18" />
				</svg>
			</button>
		</div>
	);
}

/** Fixed stack of transient notifications (server `notify`/`error` frames and local errors). */
export function Toasts() {
	const toasts = useAppStore((state) => state.toasts);
	if (toasts.length === 0) return null;
	return (
		<div
			aria-live="polite"
			className="pointer-events-none fixed left-4 right-4 top-14 z-[70] flex flex-col gap-2 sm:bottom-4 sm:left-auto sm:right-4 sm:top-auto sm:w-[calc(100vw-2rem)] sm:max-w-sm"
		>
			{toasts.map((toast) => (
				<ToastItem key={toast.id} toast={toast} />
			))}
		</div>
	);
}
