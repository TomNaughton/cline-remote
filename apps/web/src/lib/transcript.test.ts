import type { ChatMessage } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { transcriptToHtml, transcriptToMarkdown } from "./transcript";

describe("transcriptToMarkdown", () => {
	it("renders user and assistant messages with a title heading", () => {
		const messages: ChatMessage[] = [
			{ id: "m1", role: "user", text: "Fix the build" },
			{ id: "m2", role: "assistant", text: "Done — tests pass." },
		];
		const markdown = transcriptToMarkdown(messages, "Build fix");
		expect(markdown).toContain("# Build fix");
		expect(markdown).toContain("**You**\n\nFix the build");
		expect(markdown).toContain("**Cline**\n\nDone — tests pass.");
	});

	it("includes tool input/output/error and collapsed reasoning", () => {
		const messages: ChatMessage[] = [
			{
				id: "m1",
				role: "assistant",
				text: "Running the tests.",
				reasoning: "I should run npm test.",
				toolEvents: [
					{
						id: "t1",
						name: "run_commands",
						state: "output-available",
						input: { commands: ["npm test"] },
						output: { exitCode: 0 },
					},
					{ id: "t2", name: "custom", state: "output-error", error: "boom" },
				],
			},
		];
		const markdown = transcriptToMarkdown(messages);
		expect(markdown).toContain("<summary>Thinking</summary>");
		expect(markdown).toContain("`run_commands` — output-available");
		expect(markdown).toContain('~~~json\n{\n  "commands": [\n    "npm test"\n  ]\n}\n~~~');
		expect(markdown).toContain("`custom` — output-error");
		expect(markdown).toContain("~~~text\nboom\n~~~");
		expect(markdown).not.toContain("# ");
	});

	it("quotes meta and error entries and skips empty messages", () => {
		const messages: ChatMessage[] = [
			{ id: "m1", role: "meta", text: "Session resumed" },
			{ id: "m2", role: "error", text: "Provider unreachable" },
			{ id: "m3", role: "assistant", text: "   " },
		];
		const markdown = transcriptToMarkdown(messages);
		expect(markdown).toContain("> Session resumed");
		expect(markdown).toContain("> **Error:** Provider unreachable");
		expect(markdown).not.toContain("**Cline**");
	});

	it("returns an empty string for an empty transcript", () => {
		expect(transcriptToMarkdown([])).toBe("");
	});
});

describe("transcriptToHtml", () => {
	it("renders a self-contained document with title and messages", () => {
		const html = transcriptToHtml(
			[
				{ id: "m1", role: "user", text: "Fix the build" },
				{ id: "m2", role: "assistant", text: "Done — tests pass." },
			],
			"Build fix",
		);
		expect(html).toContain("<!doctype html>");
		expect(html).toContain("<style>");
		expect(html).toContain("<title>Build fix</title>");
		expect(html).toContain("<h1>Build fix</h1>");
		expect(html).toContain('<div class="bubble">Fix the build</div>');
		expect(html).toContain('<div class="body">Done — tests pass.</div>');
		expect(html).toContain('<div class="label">You</div>');
		expect(html).toContain('<div class="label">Cline</div>');
	});

	it("escapes HTML in messages, titles, tool output and layout", () => {
		const html = transcriptToHtml(
			[
				{
					id: "m1",
					role: "user",
					text: "<script>alert(\"x\") & 'y'</script>",
				},
				{
					id: "m2",
					role: "assistant",
					text: "safe",
					reasoning: "<img src=x onerror=alert(1)>",
					toolEvents: [
						{
							id: "t1",
							name: "custom<tool>",
							state: "output-error",
							input: { html: "<b>&</b>" },
							error: "<script>boom</script>",
						},
					],
				},
				{ id: "m3", role: "meta", text: "a < b & c" },
				{ id: "m4", role: "error", text: "<i>provider down</i>" },
			],
			'<b>Title & "quotes"</b>',
		);
		expect(html).not.toContain("<script>");
		expect(html).not.toContain("<b>Title");
		expect(html).not.toContain("<img src=x");
		expect(html).not.toContain("<b>&</b>");
		expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;");
		expect(html).toContain("<title>&lt;b&gt;Title &amp; &quot;quotes&quot;&lt;/b&gt;</title>");
		expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
		expect(html).toContain("custom&lt;tool&gt;");
		expect(html).toContain("&lt;script&gt;boom&lt;/script&gt;");
		expect(html).toContain('<p class="meta">a &lt; b &amp; c</p>');
		expect(html).toContain(
			'<p class="error"><strong>Error:</strong> &lt;i&gt;provider down&lt;/i&gt;</p>',
		);
	});

	it("renders thinking details and tool JSON in pre blocks", () => {
		const html = transcriptToHtml([
			{
				id: "m1",
				role: "assistant",
				text: "Running the tests.",
				reasoning: "I should run npm test.",
				toolEvents: [
					{
						id: "t1",
						name: "run_commands",
						state: "output-available",
						input: { commands: ["npm test"] },
						output: { exitCode: 0 },
					},
				],
			},
		]);
		expect(html).toContain(
			'<details class="thinking"><summary>Thinking</summary><pre>I should run npm test.</pre></details>',
		);
		expect(html).toContain('<div class="tool-name">run_commands — output-available</div>');
		expect(html).toContain(
			"<pre>{\n  &quot;commands&quot;: [\n    &quot;npm test&quot;\n  ]\n}</pre>",
		);
		expect(html).toContain("<pre>{\n  &quot;exitCode&quot;: 0\n}</pre>");
	});

	it("embeds image data URLs and ignores remote image sources", () => {
		const html = transcriptToHtml([
			{
				id: "m1",
				role: "user",
				text: "look",
				images: ["data:image/png;base64,AAAA", "https://example.com/a.png"],
			},
		]);
		expect(html).toContain('<img class="attachment" src="data:image/png;base64,AAAA"');
		expect(html).not.toContain("example.com");
	});

	it("returns a valid empty document for an empty transcript", () => {
		const html = transcriptToHtml([]);
		expect(html).toContain("<!doctype html>");
		expect(html).toContain("<title>Conversation</title>");
		expect(html).toContain("<main>");
		expect(html).not.toContain("<h1>");
		expect(html).not.toContain('class="message');
	});
});
