import { describe, expect, it } from "vitest";
import {
	type ChatEvent,
	ChatEventSchema,
	ChatMessageSchema,
	ToolEventViewSchema,
	UsageSchema,
} from "./chat.js";
import {
	chatEventFixtures,
	chatMessageFixture,
	usageFullFixture,
	usagePartialFixture,
} from "./test/fixtures.js";

const ALL_EVENT_TYPES: ChatEvent["type"][] = [
	"assistant.delta",
	"reasoning.delta",
	"tool.started",
	"tool.updated",
	"tool.completed",
	"media",
	"notice",
	"turn.done",
	"turn.error",
	"session.status",
	"session.ended",
	"pending.prompts",
	"message.upsert",
	"team.progress",
];

describe("chat events", () => {
	it("covers every event variant with a fixture", () => {
		expect(Object.keys(chatEventFixtures).sort()).toEqual([...ALL_EVENT_TYPES].sort());
	});

	it.each(Object.entries(chatEventFixtures))("round-trips the %s event", (_name, event) => {
		expect(ChatEventSchema.parse(event)).toEqual(event);
	});

	it("rejects unknown event types", () => {
		expect(ChatEventSchema.safeParse({ type: "assistant.final", text: "x" }).success).toBe(false);
		expect(ChatEventSchema.safeParse({ text: "missing type" }).success).toBe(false);
		expect(ChatEventSchema.safeParse(null).success).toBe(false);
	});

	it("rejects malformed variants", () => {
		expect(ChatEventSchema.safeParse({ type: "assistant.delta" }).success).toBe(false);
		expect(
			ChatEventSchema.safeParse({
				type: "tool.completed",
				toolCallId: "call_1",
				toolName: "read_file",
				status: "done",
			}).success,
		).toBe(false);
		expect(ChatEventSchema.safeParse({ type: "media" }).success).toBe(false);
	});
});

describe("usage", () => {
	it("accepts a full usage record", () => {
		expect(UsageSchema.parse(usageFullFixture)).toEqual(usageFullFixture);
	});

	it("accepts a partial usage record", () => {
		expect(UsageSchema.parse(usagePartialFixture)).toEqual(usagePartialFixture);
		expect(UsageSchema.parse({})).toEqual({});
		expect(UsageSchema.parse({ totalCost: 0.5 })).toEqual({ totalCost: 0.5 });
	});

	it("rejects wrong usage value types", () => {
		expect(UsageSchema.safeParse({ inputTokens: "1200" }).success).toBe(false);
	});
});

describe("chat messages", () => {
	it("round-trips a message with reasoning and tool events", () => {
		expect(ChatMessageSchema.parse(chatMessageFixture)).toEqual(chatMessageFixture);
	});

	it("accepts a minimal message", () => {
		const message = { id: "msg_2", role: "user", text: "hi" };
		expect(ChatMessageSchema.parse(message)).toEqual(message);
	});

	it("rejects unknown roles and tool states", () => {
		expect(ChatMessageSchema.safeParse({ id: "m", role: "system", text: "x" }).success).toBe(false);
		expect(ToolEventViewSchema.safeParse({ id: "t", name: "n", state: "pending" }).success).toBe(
			false,
		);
	});
});
