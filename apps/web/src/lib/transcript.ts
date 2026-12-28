import type { ChatMessage, ToolEventView } from "@cline-remote/protocol";
import { prettyJson } from "./format";

/** Wraps `body` in a `~~~` fence long enough that tildes in the body cannot close it. */
function codeFence(language: string, body: string): string {
	const longest = Math.max(0, ...(body.match(/~+/g) ?? []).map((run) => run.length));
	const fence = "~".repeat(Math.max(3, longest + 1));
	return `${fence}${language}\n${body}\n${fence}`;
}

function toolToMarkdown(tool: ToolEventView): string {
	const parts: string[] = [`\`${tool.name}\` — ${tool.state}`];
	if (tool.input !== undefined) parts.push(codeFence("json", prettyJson(tool.input)));
	if (tool.output !== undefined) parts.push(codeFence("json", prettyJson(tool.output)));
	if (tool.error !== undefined) parts.push(codeFence("text", tool.error));
	return parts.join("\n\n");
}

/** Escapes text for safe inclusion in HTML content and double-quoted attributes. */
function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

const HTML_STYLES = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 2rem 1rem;
  background: #0f172a;
  color: #e2e8f0;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  line-height: 1.55;
}
main { max-width: 52rem; margin: 0 auto; display: flex; flex-direction: column; gap: 1rem; }
h1 { font-size: 1.25rem; margin: 0 0 .5rem; color: #f8fafc; }
.message { border: 1px solid #1e293b; border-radius: .75rem; padding: .75rem 1rem; }
.message.user { background: #082f49; border-color: #0c4a6e; }
.message.assistant { background: #111827; }
.label { font-size: .75rem; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: #94a3b8; margin-bottom: .35rem; }
.bubble, .body { white-space: pre-wrap; overflow-wrap: anywhere; }
.attachment { display: block; max-width: 100%; max-height: 24rem; border-radius: .5rem; margin-top: .5rem; }
details.thinking { margin: .25rem 0 .5rem; }
details.thinking summary { cursor: pointer; color: #94a3b8; font-size: .8rem; }
details.thinking pre { margin: .5rem 0 0; }
pre {
  margin: .5rem 0;
  padding: .6rem .75rem;
  background: #020617;
  border: 1px solid #1e293b;
  border-radius: .5rem;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: .8rem;
  color: #cbd5e1;
}
.tool { margin: .5rem 0; padding: .5rem .75rem; border: 1px solid #1e293b; border-radius: .5rem; background: #0b1220; }
.tool-name { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .8rem; color: #7dd3fc; }
.meta { margin: 0; color: #94a3b8; font-size: .8rem; font-style: italic; }
.error { margin: 0; padding: .6rem .75rem; border: 1px solid #7f1d1d; border-radius: .5rem; background: #450a0a; color: #fca5a5; font-size: .85rem; }
`.trim();

function toolToHtml(tool: ToolEventView): string {
	const parts: string[] = [
		`<div class="tool-name">${escapeHtml(tool.name)} — ${escapeHtml(tool.state)}</div>`,
	];
	if (tool.input !== undefined) parts.push(`<pre>${escapeHtml(prettyJson(tool.input))}</pre>`);
	if (tool.output !== undefined) parts.push(`<pre>${escapeHtml(prettyJson(tool.output))}</pre>`);
	if (tool.error !== undefined) parts.push(`<pre>${escapeHtml(tool.error)}</pre>`);
	return `<div class="tool">${parts.join("")}</div>`;
}

/**
 * Renders a transcript as a self-contained HTML document (inline CSS, no external assets) for
 * "Export as HTML": user prompts, assistant text, collapsed `<details>` thinking blocks, tool
 * calls with JSON `<pre>` blocks, and meta/error lines. Every dynamic string is HTML-escaped;
 * image attachments are embedded as data URLs when present.
 */
export function transcriptToHtml(messages: readonly ChatMessage[], title?: string): string {
	const heading = title?.trim() ?? "";
	const documentTitle = heading.length > 0 ? heading : "Conversation";
	const blocks: string[] = [];
	if (heading.length > 0) blocks.push(`<h1>${escapeHtml(heading)}</h1>`);
	for (const message of messages) {
		switch (message.role) {
			case "user": {
				const parts: string[] = [];
				const text = message.text;
				if (text.length > 0) parts.push(`<div class="bubble">${escapeHtml(text)}</div>`);
				for (const src of message.images ?? []) {
					// Only inline data URLs are rendered (never remote or javascript: sources).
					if (!src.startsWith("data:image/")) continue;
					parts.push(`<img class="attachment" src="${escapeHtml(src)}" alt="Attachment">`);
				}
				if (parts.length > 0) {
					blocks.push(
						`<section class="message user"><div class="label">You</div>${parts.join("")}</section>`,
					);
				}
				break;
			}
			case "assistant": {
				const parts: string[] = [];
				const reasoning = message.reasoning?.trim() ?? "";
				if (reasoning.length > 0) {
					parts.push(
						`<details class="thinking"><summary>Thinking</summary><pre>${escapeHtml(reasoning)}</pre></details>`,
					);
				}
				for (const tool of message.toolEvents ?? []) parts.push(toolToHtml(tool));
				const text = message.text.trim();
				if (text.length > 0) parts.push(`<div class="body">${escapeHtml(text)}</div>`);
				if (parts.length > 0) {
					blocks.push(
						`<section class="message assistant"><div class="label">Cline</div>${parts.join("")}</section>`,
					);
				}
				break;
			}
			case "meta": {
				const text = message.text.trim();
				if (text.length > 0) blocks.push(`<p class="meta">${escapeHtml(text)}</p>`);
				break;
			}
			case "error": {
				const text = message.text.trim();
				if (text.length > 0) {
					blocks.push(`<p class="error"><strong>Error:</strong> ${escapeHtml(text)}</p>`);
				}
				break;
			}
		}
	}
	return [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${escapeHtml(documentTitle)}</title>`,
		`<style>\n${HTML_STYLES}\n</style>`,
		"</head>",
		"<body>",
		"<main>",
		...blocks,
		"</main>",
		"</body>",
		"</html>",
		"",
	].join("\n");
}

/**
 * Renders a transcript as portable Markdown for "Copy conversation": user prompts, assistant
 * markdown, collapsed thinking blocks, tool calls with JSON input/output/error, and meta/error
 * lines. Tool bodies use `~~~` fences so nested ``` code fences stay intact.
 */
export function transcriptToMarkdown(messages: readonly ChatMessage[], title?: string): string {
	const blocks: string[] = [];
	const heading = title?.trim() ?? "";
	if (heading.length > 0) blocks.push(`# ${heading}`);
	for (const message of messages) {
		switch (message.role) {
			case "user":
				blocks.push(`**You**\n\n${message.text}`);
				break;
			case "assistant": {
				const parts: string[] = [];
				const reasoning = message.reasoning?.trim() ?? "";
				if (reasoning.length > 0) {
					parts.push(`<details>\n<summary>Thinking</summary>\n\n${reasoning}\n\n</details>`);
				}
				for (const tool of message.toolEvents ?? []) parts.push(toolToMarkdown(tool));
				const text = message.text.trim();
				if (text.length > 0) parts.push(text);
				if (parts.length > 0) blocks.push(`**Cline**\n\n${parts.join("\n\n")}`);
				break;
			}
			case "meta": {
				const text = message.text.trim();
				if (text.length > 0) blocks.push(`> ${text}`);
				break;
			}
			case "error": {
				const text = message.text.trim();
				if (text.length > 0) blocks.push(`> **Error:** ${text}`);
				break;
			}
		}
	}
	return blocks.join("\n\n");
}
