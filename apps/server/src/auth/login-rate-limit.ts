export interface RateLimitOptions {
	/** Failed attempts allowed inside the window before blocking. Default: 10. */
	maxFailures?: number;
	/** Sliding window length in ms. Default: 5 minutes. */
	windowMs?: number;
	now?: () => number;
}

export interface RateLimitCheck {
	allowed: boolean;
	/** Whole seconds until the next attempt is allowed (only set when `allowed` is false). */
	retryAfterSec?: number;
}

interface Bucket {
	failures: number[];
}

/**
 * In-memory per-IP login rate limiter: 10 failed attempts per 5 minutes.
 * The 11th attempt is rejected by {@link check} until the oldest failure leaves the window.
 */
export class LoginRateLimiter {
	private readonly maxFailures: number;
	private readonly windowMs: number;
	private readonly now: () => number;
	private readonly buckets = new Map<string, Bucket>();

	constructor(options: RateLimitOptions = {}) {
		this.maxFailures = options.maxFailures ?? 10;
		this.windowMs = options.windowMs ?? 5 * 60 * 1000;
		this.now = options.now ?? Date.now;
	}

	check(ip: string): RateLimitCheck {
		const bucket = this.prune(ip);
		if (bucket.failures.length < this.maxFailures) return { allowed: true };
		const oldest = bucket.failures[0] ?? this.now();
		const retryAfterMs = Math.max(0, oldest + this.windowMs - this.now());
		return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
	}

	recordFailure(ip: string): void {
		const bucket = this.prune(ip);
		bucket.failures.push(this.now());
		this.buckets.set(ip, bucket);
	}

	recordSuccess(ip: string): void {
		this.buckets.delete(ip);
	}

	private prune(ip: string): Bucket {
		const existing = this.buckets.get(ip);
		if (!existing) return { failures: [] };
		const cutoff = this.now() - this.windowMs;
		const failures = existing.failures.filter((ts) => ts > cutoff);
		if (failures.length === 0) {
			this.buckets.delete(ip);
			return { failures: [] };
		}
		existing.failures = failures;
		return existing;
	}
}
