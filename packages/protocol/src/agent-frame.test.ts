import { describe, expect, expectTypeOf, it } from "vitest";
import {
	AgentHelloSchema,
	AgentToServerFrameSchema,
	parseAgentFrame,
	parseServerFrame,
	type ServerToAgentFrame,
	ServerToAgentFrameSchema,
} from "./agent-frame.js";
import { ERROR_CODES, ProtocolError } from "./errors.js";
import type { AgentRpcMethod } from "./rpc.js";
import { agentFrameFixtures, serverFrameFixtures } from "./test/fixtures.js";

function protocolErrorFrom(fn: () => unknown): ProtocolError {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected function to throw ProtocolError");
}

describe("agent → server frames", () => {
	it.each(Object.entries(agentFrameFixtures))("round-trips the %s frame", (_name, frame) => {
		expect(parseAgentFrame(frame)).toEqual(frame);
		expect(AgentToServerFrameSchema.safeParse(frame).success).toBe(true);
	});

	it("validates the hello payload through AgentHelloSchema", () => {
		expect(AgentHelloSchema.parse(agentFrameFixtures.hello)).toEqual(agentFrameFixtures.hello);
	});

	it("parses approval.requested without approvalId/sessionId inside the request", () => {
		const frame = parseAgentFrame(agentFrameFixtures.approvalRequested);
		if (frame.t !== "approval.requested") throw new Error("unexpected frame type");
		expect(Object.keys(frame.request)).not.toContain("approvalId");
		expect(Object.keys(frame.request)).not.toContain("sessionId");
		expect(frame.approvalId).toBe("approval_1");
		expect(frame.sessionId).toBe("s_1");
	});

	it("strips approvalId/sessionId if an agent includes them in the request", () => {
		const frame = parseAgentFrame({
			...agentFrameFixtures.approvalRequested,
			request: {
				...agentFrameFixtures.approvalRequested.request,
				approvalId: "should-be-stripped",
				sessionId: "should-be-stripped",
			},
		});
		if (frame.t !== "approval.requested") throw new Error("unexpected frame type");
		expect(Object.keys(frame.request)).not.toContain("approvalId");
		expect(Object.keys(frame.request)).not.toContain("sessionId");
	});

	it("rejects missing or malformed fields", () => {
		const invalid: unknown[] = [
			{ t: "hello" },
			{ ...agentFrameFixtures.hello, name: "" },
			{ t: "heartbeat" },
			{ t: "rpc.reply", id: "r_1", ok: true },
			{ t: "rpc.reply", id: "r_2", ok: false },
			{ t: "rpc.reply", id: "r_2", ok: false, error: { code: "x" } },
			{ t: "session.event", sessionId: "s_1", event: { type: "notice", text: "x" } },
			{ t: "session.event", sessionId: "s_1", seq: -1, event: { type: "notice", text: "x" } },
			{ t: "session.event", sessionId: "s_1", seq: 1, event: { type: "bogus" } },
			{ t: "approval.requested", approvalId: "a", sessionId: "s", request: { toolName: "t" } },
			{ t: "approval.resolved", approvalId: "a" },
			{ t: "status" },
			{ t: "pong" },
		];
		for (const frame of invalid) {
			const error = protocolErrorFrom(() => parseAgentFrame(frame));
			expect(error.code, JSON.stringify(frame)).toBe(ERROR_CODES.invalid_frame);
		}
	});

	it("rejects wrong discriminators and non-object input", () => {
		const invalid: unknown[] = [
			{ t: "goodbye" },
			{ ...serverFrameFixtures.welcome },
			{ type: "assistant.delta", text: "no frame type" },
			{ t: 42 },
			null,
			undefined,
			"hello",
			42,
			true,
			[],
		];
		for (const frame of invalid) {
			const error = protocolErrorFrom(() => parseAgentFrame(frame));
			expect(error.code, JSON.stringify(frame)).toBe(ERROR_CODES.invalid_frame);
		}
	});
});

describe("server → agent frames", () => {
	it.each(Object.entries(serverFrameFixtures))("round-trips the %s frame", (_name, frame) => {
		expect(parseServerFrame(frame)).toEqual(frame);
		expect(ServerToAgentFrameSchema.safeParse(frame).success).toBe(true);
	});

	it("rejects rpc frames with an unregistered method", () => {
		const error = protocolErrorFrom(() =>
			parseServerFrame({ t: "rpc", id: "r_1", method: "hub.evil", params: {} }),
		);
		expect(error.code).toBe(ERROR_CODES.invalid_frame);
	});

	it("rejects missing fields and wrong discriminators", () => {
		const invalid: unknown[] = [
			{ t: "welcome", protocolVersion: "1", machineId: "m_1" },
			{ t: "rpc", id: "r_1", method: "hub.status" },
			{ t: "rpc", id: "r_1", params: {} },
			{ t: "approval.response", approvalId: "approval_1" },
			{ t: "ping" },
			{ t: "bye" },
			{ t: "hello", protocolVersion: "1" },
			{ t: "nope" },
			null,
			undefined,
			"welcome",
			42,
			true,
			[],
		];
		for (const frame of invalid) {
			const error = protocolErrorFrom(() => parseServerFrame(frame));
			expect(error.code, JSON.stringify(frame)).toBe(ERROR_CODES.invalid_frame);
		}
	});

	it("narrows the rpc method to registered methods", () => {
		const frame = parseServerFrame(serverFrameFixtures.rpc);
		if (frame.t !== "rpc") throw new Error("unexpected frame type");
		expect(frame.method).toBe("sessions.list");
		expectTypeOf(frame.method).toEqualTypeOf<AgentRpcMethod>();
		expectTypeOf<
			Extract<ServerToAgentFrame, { t: "rpc" }>["method"]
		>().toEqualTypeOf<AgentRpcMethod>();
	});
});
