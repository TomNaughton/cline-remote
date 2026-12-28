/** Triggers a browser download of `text` as a file named `fileName` with the given MIME type. */
export function downloadTextFile(fileName: string, mimeType: string, text: string): void {
	const blob = new Blob([text], { type: mimeType });
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = fileName;
	anchor.rel = "noopener";
	anchor.style.display = "none";
	document.body.appendChild(anchor);
	try {
		anchor.click();
	} finally {
		anchor.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 0);
	}
}

/** Builds a safe `<title-or-id>.html` file name for a session export. */
export function sessionExportFileName(title: string | undefined, sessionId: string): string {
	const raw = (title?.trim() || sessionId).trim();
	const forbidden = '\\/:*?"<>|';
	const sanitized = Array.from(raw)
		.map((char) => (char.charCodeAt(0) < 0x20 || forbidden.includes(char) ? "-" : char))
		.join("")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80)
		.replace(/[. ]+$/g, "");
	return `${sanitized.length > 0 ? sanitized : sessionId}.html`;
}
