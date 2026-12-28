import type { ToastLevel } from "./store";

/** Copies text to the clipboard; resolves `false` when the Clipboard API is unavailable or denied. */
export async function copyText(text: string): Promise<boolean> {
	if (typeof navigator === "undefined" || navigator.clipboard === undefined) return false;
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return false;
	}
}

/** Copies text and reports the outcome through the app's toast notifications. */
export function copyWithFeedback(
	text: string,
	label: string,
	pushToast: (level: ToastLevel, text: string) => void,
): void {
	void copyText(text).then((ok) => {
		if (ok) pushToast("info", `Copied ${label}.`);
		else pushToast("error", `Unable to copy ${label}.`);
	});
}
