import { describe, expect, it } from "vitest";
import { type AppAction, can } from "./roles";

const ACTIONS: AppAction[] = [
	"machines.manage",
	"users.manage",
	"audit.view",
	"session.send",
	"session.control",
	"approval.respond",
	"question.respond",
	"settings.mutate",
	"push.manage",
];

describe("can() role matrix", () => {
	it("lets admins do everything", () => {
		for (const action of ACTIONS) {
			expect(can("admin", action), action).toBe(true);
		}
	});

	it("lets operators do everything except machine/user management and audit", () => {
		for (const action of ACTIONS) {
			const expected =
				action !== "machines.manage" && action !== "users.manage" && action !== "audit.view";
			expect(can("operator", action), action).toBe(expected);
		}
	});

	it("keeps viewers read-only", () => {
		for (const action of ACTIONS) {
			expect(can("viewer", action), action).toBe(false);
		}
	});

	it("denies every action when no user is signed in", () => {
		for (const action of ACTIONS) {
			expect(can(undefined, action), action).toBe(false);
		}
	});
});
