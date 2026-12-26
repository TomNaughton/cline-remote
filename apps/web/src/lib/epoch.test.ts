import { describe, expect, it } from "vitest";
import { observeEpoch } from "./epoch";

describe("observeEpoch", () => {
	it("adopts the first epoch without reporting a change", () => {
		expect(observeEpoch(undefined, "e1")).toEqual({ epoch: "e1", changed: false });
	});

	it("keeps the same epoch without a change", () => {
		expect(observeEpoch("e1", "e1")).toEqual({ epoch: "e1", changed: false });
	});

	it("reports a change when the server restarted with a new epoch", () => {
		expect(observeEpoch("e1", "e2")).toEqual({ epoch: "e2", changed: true });
	});

	it("ignores frames without an epoch (older servers)", () => {
		expect(observeEpoch("e1", undefined)).toEqual({ epoch: "e1", changed: false });
		expect(observeEpoch(undefined, undefined)).toEqual({ epoch: undefined, changed: false });
	});
});
