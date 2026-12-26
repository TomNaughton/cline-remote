import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage, SessionSummary } from "@cline-remote/protocol";
import { describe, expect, it, vi } from "vitest";
import { ExternalSessionWatcher } from "./external-session-watcher.js";
import { createAgentLogger } from "./logger.js";
import type { NormalizedSessionEvent } from "./runtime.js";

const logger = createAgentLogger("error", () => {});

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
	return { sessionId: "s1", status: "running", updatedAt: 1, ...overrides };
}

function msg(id: string, text: string, role: ChatMessage["role"] = "assistant"): ChatMessage {
	return { id, role, text };
}

interface HarnessState {
	sessions: SessionSummary[];
	messages: Record<string, ChatMessage[]>;
	hubManaged: Set<string>;
}

function makeHarness(initial?: Partial<HarnessState>) {
	const state: HarnessState = {
		sessions: initial?.sessions ?? [],
		messages: initial?.messages ?? {},
		hubManaged: initial?.hubManaged ?? new Set<string>(),
	};
	const events: NormalizedSessionEvent[] = [];
	const watcher = new ExternalSessionWatcher({
		listSessions: async () => state.sessions,
		readMessages: async (sessionId) => state.messages[sessionId] ?? [],
		emit: (event) => events.push(event),
		isHubManaged: (sessionId) => state.hubManaged.has(sessionId),
		logger,
	});
	return { state, events, watcher };
}

describe("ExternalSessionWatcher", () => {
	it("primes running sessions with a status event and mirrors new messages", async () => {
		const { state, events, watcher } = makeHarness({
			sessions: [session()],
			messages: { s1: [msg("u1", "prompt", "user")] },
		});

		await watcher.pollOnce();
		expect(events).toEqual([
			{ sessionId: "s1", event: { type: "session.status", status: "running" } },
		]);

		state.messages.s1 = [...(state.messages.s1 ?? []), msg("a1", "working")];
		state.sessions = [session({ updatedAt: 2 })];
		await watcher.pollOnce();
		expect(events).toEqual([
			{ sessionId: "s1", event: { type: "session.status", status: "running" } },
			{ sessionId: "s1", event: { type: "message.upsert", message: msg("a1", "working") } },
		]);

		// Growing the tail message re-emits an upsert with the same id (replace-in-place).
		state.messages.s1 = [msg("u1", "prompt", "user"), msg("a1", "working harder")];
		state.sessions = [session({ updatedAt: 3 })];
		await watcher.pollOnce();
		expect(events.at(-1)).toEqual({
			sessionId: "s1",
			event: { type: "message.upsert", message: msg("a1", "working harder") },
		});
		expect(events).toHaveLength(3);
	});

	it("emits the final transcript changes before the completed status", async () => {
		const { state, events, watcher } = makeHarness({
			sessions: [session()],
			messages: { s1: [msg("u1", "prompt", "user")] },
		});
		await watcher.pollOnce();
		events.length = 0;

		state.messages.s1 = [...(state.messages.s1 ?? []), msg("a1", "done")];
		state.sessions = [session({ status: "completed", updatedAt: 2 })];
		await watcher.pollOnce();
		expect(events).toEqual([
			{ sessionId: "s1", event: { type: "message.upsert", message: msg("a1", "done") } },
			{ sessionId: "s1", event: { type: "session.status", status: "completed" } },
		]);
	});

	it("is silent on first sight of idle sessions but mirrors later changes", async () => {
		const now = Date.now();
		const { state, events, watcher } = makeHarness({
			sessions: [session({ status: "completed", updatedAt: now })],
			messages: { s1: [msg("u1", "old", "user")] },
		});
		await watcher.pollOnce();
		expect(events).toEqual([]);

		state.messages.s1 = [...(state.messages.s1 ?? []), msg("u2", "follow-up", "user")];
		state.sessions = [session({ status: "completed", updatedAt: now + 1_000 })];
		await watcher.pollOnce();
		expect(events).toEqual([
			{
				sessionId: "s1",
				event: { type: "message.upsert", message: msg("u2", "follow-up", "user") },
			},
		]);
	});

	it("ignores old idle sessions without reading their transcripts", async () => {
		let reads = 0;
		const events: NormalizedSessionEvent[] = [];
		const watcher = new ExternalSessionWatcher({
			listSessions: async () => [session({ sessionId: "old", status: "completed", updatedAt: 1 })],
			readMessages: async () => {
				reads += 1;
				return [];
			},
			emit: (event) => events.push(event),
			isHubManaged: () => false,
			logger,
		});
		await watcher.pollOnce();
		expect(reads).toBe(0);
		expect(events).toEqual([]);
	});

	it("skips hub-managed sessions and re-primes after release", async () => {
		const hubManaged = new Set<string>(["s1"]);
		const { state, events, watcher } = makeHarness({
			sessions: [session()],
			messages: { s1: [msg("u1", "prompt", "user")] },
			hubManaged,
		});
		await watcher.pollOnce();
		expect(events).toEqual([]);

		hubManaged.delete("s1");
		state.sessions = [session({ updatedAt: 2 })];
		state.messages.s1 = [msg("u1", "prompt", "user"), msg("a1", "hub turn")];
		await watcher.pollOnce();
		// Re-prime: the existing transcript becomes the baseline; only running is announced.
		expect(events).toEqual([
			{ sessionId: "s1", event: { type: "session.status", status: "running" } },
		]);

		state.messages.s1 = [...(state.messages.s1 ?? []), msg("a2", "next")];
		state.sessions = [session({ updatedAt: 3 })];
		await watcher.pollOnce();
		expect(events.at(-1)).toEqual({
			sessionId: "s1",
			event: { type: "message.upsert", message: msg("a2", "next") },
		});
	});

	it("caps upserts per poll when the transcript is rewritten en masse", async () => {
		const { state, events, watcher } = makeHarness({
			sessions: [session()],
			messages: { s1: [] },
		});
		await watcher.pollOnce();
		events.length = 0;
		state.messages.s1 = Array.from({ length: 130 }, (_, index) =>
			msg(`m${index}`, `text ${index}`),
		);
		state.sessions = [session({ updatedAt: 2 })];
		await watcher.pollOnce();
		expect(events).toHaveLength(100);
	});

	it("rescans promptly when the watched sessions directory changes", async () => {
		const dir = mkdtempSync(join(tmpdir(), "cline-remote-watch-"));
		const sessionDir = join(dir, "s1");
		mkdirSync(sessionDir, { recursive: true });
		const filePath = join(sessionDir, "s1.messages.json");
		writeFileSync(filePath, "{}");
		const state: HarnessState = {
			sessions: [session()],
			messages: { s1: [msg("u1", "prompt", "user")] },
			hubManaged: new Set<string>(),
		};
		const events: NormalizedSessionEvent[] = [];
		const watcher = new ExternalSessionWatcher({
			listSessions: async () => state.sessions,
			readMessages: async (sessionId) => state.messages[sessionId] ?? [],
			emit: (event) => events.push(event),
			isHubManaged: (sessionId) => state.hubManaged.has(sessionId),
			logger,
			watchDir: dir,
			watchDebounceMs: 20,
			pollIntervalMs: 60_000,
		});
		try {
			watcher.start();
			await watcher.pollOnce();
			expect(events).toEqual([
				{ sessionId: "s1", event: { type: "session.status", status: "running" } },
			]);

			state.messages.s1 = [...(state.messages.s1 ?? []), msg("a1", "fresh")];
			state.sessions = [session({ updatedAt: 2 })];
			writeFileSync(filePath, JSON.stringify({ changed: true }));

			await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 3_000, interval: 25 });
			expect(events[1]).toEqual({
				sessionId: "s1",
				event: { type: "message.upsert", message: msg("a1", "fresh") },
			});
		} finally {
			watcher.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
