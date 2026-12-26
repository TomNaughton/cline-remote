import { describe, expect, it } from "vitest";
import { isProtocolCompatible, PROTOCOL_VERSION } from "./version.js";

describe("protocol version", () => {
	it("exposes protocol version 1", () => {
		expect(PROTOCOL_VERSION).toBe("1");
	});

	it("accepts the current protocol version", () => {
		expect(isProtocolCompatible("1")).toBe(true);
		expect(isProtocolCompatible(" 1 ")).toBe(true);
	});

	it("rejects other, missing and non-numeric versions", () => {
		expect(isProtocolCompatible("2")).toBe(false);
		expect(isProtocolCompatible("0")).toBe(false);
		expect(isProtocolCompatible("1.5")).toBe(false);
		expect(isProtocolCompatible(undefined)).toBe(false);
		expect(isProtocolCompatible("v1")).toBe(false);
		expect(isProtocolCompatible("")).toBe(false);
		expect(isProtocolCompatible("   ")).toBe(false);
	});
});
