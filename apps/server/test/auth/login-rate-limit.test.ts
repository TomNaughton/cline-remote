import { describe, expect, it } from "vitest";
import { LoginRateLimiter } from "../../src/auth/login-rate-limit.js";

describe("LoginRateLimiter", () => {
	it("allows up to 10 failures then blocks the 11th attempt", () => {
		let now = 1_000_000;
		const limiter = new LoginRateLimiter({ now: () => now });
		for (let i = 0; i < 10; i++) {
			expect(limiter.check("1.2.3.4").allowed).toBe(true);
			limiter.recordFailure("1.2.3.4");
			now += 1000;
		}
		const blocked = limiter.check("1.2.3.4");
		expect(blocked.allowed).toBe(false);
		expect(blocked.retryAfterSec).toBeGreaterThan(0);
	});

	it("tracks limits per IP", () => {
		const limiter = new LoginRateLimiter();
		for (let i = 0; i < 10; i++) limiter.recordFailure("a");
		expect(limiter.check("a").allowed).toBe(false);
		expect(limiter.check("b").allowed).toBe(true);
	});

	it("unblocks after the window elapses", () => {
		let now = 0;
		const limiter = new LoginRateLimiter({ now: () => now, windowMs: 5 * 60_000 });
		for (let i = 0; i < 10; i++) {
			limiter.recordFailure("ip");
			now += 1;
		}
		expect(limiter.check("ip").allowed).toBe(false);
		now = 5 * 60_000 + 10;
		expect(limiter.check("ip").allowed).toBe(true);
	});

	it("resets on success", () => {
		const limiter = new LoginRateLimiter();
		for (let i = 0; i < 9; i++) limiter.recordFailure("ip");
		limiter.recordSuccess("ip");
		for (let i = 0; i < 10; i++) {
			expect(limiter.check("ip").allowed).toBe(true);
			limiter.recordFailure("ip");
		}
		expect(limiter.check("ip").allowed).toBe(false);
	});

	it("reports a bounded retryAfterSec", () => {
		let now = 0;
		const limiter = new LoginRateLimiter({ now: () => now });
		for (let i = 0; i < 10; i++) limiter.recordFailure("ip");
		now = 60_000;
		const result = limiter.check("ip");
		expect(result.allowed).toBe(false);
		expect(result.retryAfterSec).toBe(240);
	});
});
