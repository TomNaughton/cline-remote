import { describe, expect, expectTypeOf, it } from "vitest";
import { ERROR_CODES, ProtocolError } from "./errors.js";
import {
	AGENT_RPC,
	type AgentRpcMethod,
	type AgentRpcParams,
	type AgentRpcResult,
	type AgentRpcSpec,
	BROWSER_ALLOWED_METHODS,
	type RpcMode,
	validateRpcParams,
	validateRpcResult,
} from "./rpc.js";
import { rpcFixtures } from "./test/fixtures.js";

function protocolErrorFrom(fn: () => unknown): ProtocolError {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(ProtocolError);
		return error as ProtocolError;
	}
	throw new Error("Expected function to throw ProtocolError");
}

const rpcEntries = Object.entries(AGENT_RPC) as Array<[AgentRpcMethod, AgentRpcSpec]>;

describe("rpc registry", () => {
	it("exposes every registered method as a browser-allowed method", () => {
		expect([...BROWSER_ALLOWED_METHODS]).toEqual(Object.keys(AGENT_RPC));
	});

	it("has a fixture for every registered method", () => {
		expect(Object.keys(rpcFixtures).sort()).toEqual(Object.keys(AGENT_RPC).sort());
	});

	it.each(rpcEntries)("validates the %s params fixture", (method) => {
		const fixture = rpcFixtures[method];
		expect(validateRpcParams(method, fixture.params)).toEqual(fixture.params);
	});

	it.each(rpcEntries)("validates the %s result fixture", (method) => {
		const fixture = rpcFixtures[method];
		expect(validateRpcResult(method, fixture.result)).toEqual(fixture.result);
	});

	it("marks sessions.send as a dispatch without a timeout", () => {
		expect(AGENT_RPC["sessions.send"].mode).toBe("dispatch");
		expect("timeoutMs" in AGENT_RPC["sessions.send"]).toBe(false);
	});

	it("gives every request method a positive timeout", () => {
		for (const [method, spec] of rpcEntries) {
			if (spec.mode === "request") {
				expect(typeof spec.timeoutMs, method).toBe("number");
				expect(spec.timeoutMs ?? 0, method).toBeGreaterThan(0);
			} else {
				expect(spec.timeoutMs, method).toBeUndefined();
			}
		}
	});

	it("infers params and result types per method", () => {
		expectTypeOf<AgentRpcParams<"sessions.get">>().toEqualTypeOf<{ sessionId: string }>();
		expectTypeOf<AgentRpcResult<"sessions.create">>().toEqualTypeOf<{ sessionId: string }>();
		expectTypeOf<AgentRpcResult<"sessions.send">>().toEqualTypeOf<{ accepted: true }>();
		expectTypeOf<AgentRpcSpec["mode"]>().toEqualTypeOf<RpcMode>();
		expectTypeOf(AGENT_RPC["hub.status"].mode).toEqualTypeOf<"request">();
	});
});

describe("rpc validation", () => {
	it("rejects unknown methods", () => {
		const paramsError = protocolErrorFrom(() => validateRpcParams("nope" as AgentRpcMethod, {}));
		expect(paramsError.code).toBe(ERROR_CODES.unknown_method);
		expect(paramsError.name).toBe("ProtocolError");
		const resultError = protocolErrorFrom(() => validateRpcResult("nope" as AgentRpcMethod, {}));
		expect(resultError.code).toBe(ERROR_CODES.unknown_method);
	});

	it("rejects invalid params with invalid_params", () => {
		const missing = protocolErrorFrom(() => validateRpcParams("sessions.get", {}));
		expect(missing.code).toBe(ERROR_CODES.invalid_params);
		expect(missing.message).toContain("sessionId");

		const cases: Array<[AgentRpcMethod, unknown]> = [
			["sessions.list", { limit: 0 }],
			["sessions.list", { limit: 201 }],
			["sessions.list", { limit: 1.5 }],
			["sessions.send", { sessionId: "s_1", prompt: "", mode: "act" }],
			["sessions.create", { prompt: "x", mode: "chat", providerId: "p", modelId: "m" }],
			["sessions.updateMetadata", { sessionId: "s_1", metadata: "nope" }],
			["providers.models", { providerId: "" }],
			["hub.status", null],
			["sessions.abort", "s_1"],
		];
		for (const [method, params] of cases) {
			const error = protocolErrorFrom(() => validateRpcParams(method, params));
			expect(error.code, `${method} ${JSON.stringify(params)}`).toBe(ERROR_CODES.invalid_params);
		}
	});

	it("rejects invalid results with rpc_failed", () => {
		const cases: Array<[AgentRpcMethod, unknown]> = [
			["sessions.get", { session: "not-a-session" }],
			["sessions.messages", { messages: "nope" }],
			["sessions.send", { accepted: false }],
			["providers.catalog", { providers: [{ id: "anthropic" }] }],
			["hub.status", { healthy: "yes" }],
		];
		for (const [method, result] of cases) {
			const error = protocolErrorFrom(() => validateRpcResult(method, result));
			expect(error.code, `${method} ${JSON.stringify(result)}`).toBe(ERROR_CODES.rpc_failed);
		}
	});

	it("returns the parsed payload", () => {
		expect(validateRpcParams("sessions.list", { limit: 5 })).toEqual({ limit: 5 });
	});
});
