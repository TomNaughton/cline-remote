import { describe, expect, expectTypeOf, it } from "vitest";
import {
	type BrowserToServerFrame,
	BrowserToServerFrameSchema,
	parseBrowserFrame,
	parseServerToBrowserFrame,
	ServerToBrowserFrameSchema,
} from "./browser-frame.js";
import { ERROR_CODES, ProtocolError } from "./errors.js";
import type { AgentRpcMethod } from "./rpc.js";
import { browserFrameFixtures, serverToBrowserFrameFixtures } from "./test/fixtures.js";

function protocolErrorFrom(fn: () => unknown): ProtocolError {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected function to throw ProtocolError");
}

describe("browser → server frames", () => {
	it.each(Object.entries(browserFrameFixtures))("round-trips the %s frame", (_name, frame) => {
		expect(parseBrowserFrame(frame)).toEqual(frame);
		expect(BrowserToServerFrameSchema.safeParse(frame).success).toBe(true);
	});

	it("accepts allow-listed command methods only", () => {
		const frame = parseBrowserFrame({
			t: "command",
			id: "c_1",
			machineId: "m_1",
			method: "sessions.create",
			params: {},
		});
		if (frame.t !== "command") throw new Error("unexpected frame type");
		expect(frame.method).toBe("sessions.create");
		expectTypeOf(frame.method).toEqualTypeOf<AgentRpcMethod>();
		expectTypeOf<
			Extract<BrowserToServerFrame, { t: "command" }>["method"]
		>().toEqualTypeOf<AgentRpcMethod>();

		const error = protocolErrorFrom(() =>
			parseBrowserFrame({
				t: "command",
				id: "c_1",
				machineId: "m_1",
				method: "hub.evil",
				params: {},
			}),
		);
		expect(error.code).toBe(ERROR_CODES.invalid_frame);
	});

	it("enforces the approval reason length limit", () => {
		const accepted = parseBrowserFrame({
			t: "approval.respond",
			machineId: "m_1",
			approvalId: "approval_1",
			approved: false,
			reason: "x".repeat(2000),
		});
		expect(accepted.t).toBe("approval.respond");
		expect(() =>
			parseBrowserFrame({
				t: "approval.respond",
				machineId: "m_1",
				approvalId: "approval_1",
				approved: false,
				reason: "x".repeat(2001),
			}),
		).toThrowError(ProtocolError);
	});

	it("rejects missing fields and wrong discriminators", () => {
		const invalid: unknown[] = [
			{ t: "subscribe" },
			{ t: "command", id: "c_1", machineId: "m_1", method: "sessions.list" },
			{ t: "command", id: "c_1", machineId: "m_1", params: {} },
			{ t: "approval.respond", machineId: "m_1", approvalId: "approval_1" },
			{ t: "ping" },
			{ t: "welcome", protocolVersion: "1", user: { username: "admin" } },
			{ t: "nope" },
			null,
			undefined,
			"subscribe",
			42,
			true,
			[],
		];
		for (const frame of invalid) {
			const error = protocolErrorFrom(() => parseBrowserFrame(frame));
			expect(error.code, JSON.stringify(frame)).toBe(ERROR_CODES.invalid_frame);
		}
	});
});

describe("server → browser frames", () => {
	it.each(Object.entries(serverToBrowserFrameFixtures))(
		"round-trips the %s frame",
		(_name, frame) => {
			expect(parseServerToBrowserFrame(frame)).toEqual(frame);
			expect(ServerToBrowserFrameSchema.safeParse(frame).success).toBe(true);
		},
	);

	it("carries the full approval request view on approval.requested", () => {
		const frame = parseServerToBrowserFrame(serverToBrowserFrameFixtures.approvalRequested);
		if (frame.t !== "approval.requested") throw new Error("unexpected frame type");
		expect(frame.request.approvalId).toBe(frame.approvalId);
		expect(frame.request.sessionId).toBe(frame.sessionId);
		expect(frame.expiresAt).toBeGreaterThan(frame.requestedAt);
	});

	it("validates the two reply shapes", () => {
		const okReply = parseServerToBrowserFrame({ t: "reply", id: "c_1", ok: true, result: null });
		expect(okReply.t).toBe("reply");

		const missingError = protocolErrorFrom(() =>
			parseServerToBrowserFrame({ t: "reply", id: "c_1", ok: false }),
		);
		expect(missingError.code).toBe(ERROR_CODES.invalid_frame);

		const missingResult = protocolErrorFrom(() =>
			parseServerToBrowserFrame({ t: "reply", id: "c_1", ok: true }),
		);
		expect(missingResult.code).toBe(ERROR_CODES.invalid_frame);
	});

	it("rejects missing fields, bad notify levels and wrong discriminators", () => {
		const invalid: unknown[] = [
			{ t: "welcome", protocolVersion: "1" },
			{ t: "machines" },
			{ t: "session.event", machineId: "m_1", sessionId: "s_1", seq: 1, event: { type: "bogus" } },
			{
				t: "approval.requested",
				machineId: "m_1",
				approvalId: "approval_1",
				sessionId: "s_1",
				request: {
					toolName: "read_file",
					input: {},
					iteration: 1,
					agentId: "agent_1",
					conversationId: "conv_1",
				},
				requestedAt: 1,
			},
			{ t: "approval.resolved", machineId: "m_1", approvalId: "approval_1" },
			{ t: "notify", level: "fatal", text: "x" },
			{ t: "error", code: "x" },
			{ t: "pong" },
			{ t: "subscribe", machineId: "m_1" },
			{ t: "nope" },
			null,
			undefined,
			"welcome",
			42,
			true,
			[],
		];
		for (const frame of invalid) {
			const error = protocolErrorFrom(() => parseServerToBrowserFrame(frame));
			expect(error.code, JSON.stringify(frame)).toBe(ERROR_CODES.invalid_frame);
		}
	});
});
