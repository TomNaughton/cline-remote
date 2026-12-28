import { describe, expect, it } from "vitest";
import { cronPresets, describeCron, validateCron5 } from "./cron";

describe("validateCron5", () => {
	it("accepts common five-field expressions", () => {
		for (const expression of [
			"*/5 * * * *",
			"0 9 * * MON-FRI",
			"0 0 1 JAN *",
			"5,10-20/2 0-23 * * 1,3,5",
			"0 9 * * 1-5",
			"0 9 * * 7",
		]) {
			expect(validateCron5(expression), expression).toEqual({ valid: true });
		}
	});

	it("rejects wrong field counts and out-of-range values", () => {
		const invalid = [
			"",
			"* * * *",
			"0 0 0 * * *",
			"60 * * * *",
			"0 24 * * *",
			"0 0 32 * *",
			"0 0 * 13 *",
			"0 0 * * 8",
			"*/0 * * * *",
			"10-5 * * * *",
			"0 9 * * FUNDAY",
			"0 9 * FOO *",
			"1,,2 * * * *",
		];
		for (const expression of invalid) {
			const result = validateCron5(expression);
			expect(result.valid, expression).toBe(false);
			expect(result.error, expression).toBeTruthy();
		}
	});
});

describe("describeCron", () => {
	it("describes common patterns", () => {
		expect(describeCron("*/5 * * * *")).toBe("Every 5 minutes");
		expect(describeCron("* * * * *")).toBe("Every minute");
		expect(describeCron("0 * * * *")).toBe("Every hour");
		expect(describeCron("15 * * * *")).toBe("Every hour at minute 15");
		expect(describeCron("0 9 * * *")).toBe("At 09:00");
		expect(describeCron("0 9 * * MON-FRI")).toBe("At 09:00 on Monday to Friday");
		expect(describeCron("30 8 * * MON")).toBe("At 08:30 on Monday");
		expect(describeCron("0 0 1 JAN *")).toBe("At 00:00 on day 1 of the month in January");
		expect(describeCron("not a cron")).toBe("Invalid cron expression");
	});
});

describe("cronPresets", () => {
	it("contains valid presets including the documented examples", () => {
		expect(cronPresets.some((preset) => preset.expression === "*/5 * * * *")).toBe(true);
		expect(cronPresets.some((preset) => preset.expression === "0 9 * * MON-FRI")).toBe(true);
		for (const preset of cronPresets) {
			expect(validateCron5(preset.expression).valid, preset.expression).toBe(true);
			expect(preset.label.length).toBeGreaterThan(0);
		}
	});
});
