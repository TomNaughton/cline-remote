import type { ChatEvent } from "@cline-remote/protocol";
import { describe, expect, it } from "vitest";
import { EventBuffer } from "./event-buffer.js";

const delta = (text: string): ChatEvent => ({ type: "assistant.delta", text });

describe("EventBuffer", () => {
	it("buffers events per session and replays events after lastSeq in order", () => {
		const buffer = new EventBuffer();
		buffer.push("m1", "s1", 1, delta("a"), 10);
		buffer.push("m1", "s1", 2, delta("b"), 20);
		buffer.push("m1", "s1", 3, delta("c"), 30);

		expect(buffer.lastSeq("m1", "s1")).toBe(3);
		expect(buffer.since("m1", "s1", 0).map((entry) => entry.seq)).toEqual([1, 2, 3]);
		expect(buffer.since("m1", "s1", 1)).toEqual([
			{ seq: 2, event: delta("b") },
			{ seq: 3, event: delta("c") },
		]);
		expect(buffer.since("m1", "s1", 3)).toEqual([]);
		expect(buffer.since("m1", "s1", 99)).toEqual([]);
		expect(buffer.since("m1", "unknown", 0)).toEqual([]);
		expect(buffer.lastSeq("m1", "unknown")).toBe(0);
	});

	it("isolates sessions by machine id", () => {
		const buffer = new EventBuffer();
		buffer.push("m1", "s1", 1, delta("from-m1"), 1);
		buffer.push("m2", "s1", 1, delta("from-m2"), 1);

		expect(buffer.since("m1", "s1", 0)[0]?.event).toEqual(delta("from-m1"));
		expect(buffer.since("m2", "s1", 0)[0]?.event).toEqual(delta("from-m2"));
		expect(buffer.lastSeq("m1", "s1")).toBe(1);
		expect(buffer.lastSeq("m3", "s1")).toBe(0);
	});

	it("evicts the oldest events beyond maxPerSession but keeps lastSeq", () => {
		const buffer = new EventBuffer(3, 100);
		for (let seq = 1; seq <= 5; seq++) {
			buffer.push("m1", "s1", seq, delta(String(seq)), seq);
		}
		expect(buffer.lastSeq("m1", "s1")).toBe(5);
		expect(buffer.since("m1", "s1", 0).map((entry) => entry.seq)).toEqual([3, 4, 5]);
		expect(buffer.since("m1", "s1", 1).map((entry) => entry.seq)).toEqual([3, 4, 5]);
	});

	it("tracks lastSeq as the maximum seq pushed", () => {
		const buffer = new EventBuffer();
		buffer.push("m1", "s1", 5, delta("a"), 1);
		buffer.push("m1", "s1", 3, delta("b"), 2);
		expect(buffer.lastSeq("m1", "s1")).toBe(5);
	});

	it("evicts the least recently used session beyond maxSessions", () => {
		const buffer = new EventBuffer(10, 2);
		buffer.push("m1", "a", 1, delta("a1"), 1);
		buffer.push("m1", "b", 1, delta("b1"), 2);
		// Touching "a" makes "b" the least recently used session.
		buffer.push("m1", "a", 2, delta("a2"), 3);
		buffer.push("m1", "c", 1, delta("c1"), 4);

		expect(buffer.lastSeq("m1", "b")).toBe(0);
		expect(buffer.since("m1", "b", 0)).toEqual([]);
		expect(buffer.lastSeq("m1", "a")).toBe(2);
		expect(buffer.since("m1", "a", 0).map((entry) => entry.seq)).toEqual([1, 2]);
		expect(buffer.lastSeq("m1", "c")).toBe(1);
	});
});
