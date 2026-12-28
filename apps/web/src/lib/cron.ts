/** Validation result for a cron expression (`error` is a user-facing hint). */
export interface CronValidationResult {
	valid: boolean;
	error?: string;
}

interface CronFieldSpec {
	label: string;
	min: number;
	max: number;
	names?: Record<string, number>;
}

const MONTH_NAMES: Record<string, number> = {
	JAN: 1,
	FEB: 2,
	MAR: 3,
	APR: 4,
	MAY: 5,
	JUN: 6,
	JUL: 7,
	AUG: 8,
	SEP: 9,
	OCT: 10,
	NOV: 11,
	DEC: 12,
};

const WEEKDAY_NAMES: Record<string, number> = {
	SUN: 0,
	MON: 1,
	TUE: 2,
	WED: 3,
	THU: 4,
	FRI: 5,
	SAT: 6,
};

const WEEKDAY_LABELS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];

const MONTH_LABELS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

const FIELDS: readonly CronFieldSpec[] = [
	{ label: "minute", min: 0, max: 59 },
	{ label: "hour", min: 0, max: 23 },
	{ label: "day of month", min: 1, max: 31 },
	{ label: "month", min: 1, max: 12, names: MONTH_NAMES },
	{ label: "day of week", min: 0, max: 7, names: WEEKDAY_NAMES },
];

function parseValue(raw: string, spec: CronFieldSpec): { value: number } | { error: string } {
	const token = raw.trim().toUpperCase();
	if (token.length === 0) return { error: `Missing ${spec.label} value.` };
	if (spec.names !== undefined && spec.names[token] !== undefined) {
		return { value: spec.names[token] as number };
	}
	if (!/^\d+$/.test(token)) {
		return { error: `Invalid ${spec.label} value "${raw}".` };
	}
	const value = Number(token);
	if (value < spec.min || value > spec.max) {
		return { error: `${spec.label} must be between ${spec.min} and ${spec.max}.` };
	}
	return { value };
}

function validatePart(part: string, spec: CronFieldSpec): string | undefined {
	const trimmed = part.trim();
	if (trimmed.length === 0) return `Empty ${spec.label} value.`;
	const [base, step, ...extra] = trimmed.split("/");
	if (base === undefined) return `Invalid ${spec.label} field "${part}".`;
	if (extra.length > 0) return `Invalid ${spec.label} step "${part}".`;
	if (step !== undefined) {
		if (!/^\d+$/.test(step) || Number(step) < 1) {
			return `Invalid ${spec.label} step "${step}".`;
		}
	}
	if (base === "*") return undefined;
	if (base.includes("-")) {
		const [startRaw, endRaw, ...rest] = base.split("-");
		if (rest.length > 0 || startRaw === undefined || endRaw === undefined) {
			return `Invalid ${spec.label} range "${base}".`;
		}
		const start = parseValue(startRaw, spec);
		if ("error" in start) return start.error;
		const end = parseValue(endRaw, spec);
		if ("error" in end) return end.error;
		if (start.value > end.value) {
			return `${spec.label} range "${base}" must be ascending.`;
		}
		return undefined;
	}
	const single = parseValue(base, spec);
	if ("error" in single) return single.error;
	return undefined;
}

/**
 * Validates a five-field cron expression (`minute hour day-of-month month day-of-week`).
 * Supports `*`, lists (`,`), ranges (`-`), steps (`/`), month names (`JAN`–`DEC`) and weekday
 * names (`SUN`–`SAT`).
 */
export function validateCron5(expr: string): CronValidationResult {
	const trimmed = expr.trim();
	if (trimmed.length === 0) return { valid: false, error: "Cron expression is required." };
	const fields = trimmed.split(/\s+/);
	if (fields.length !== 5) {
		return {
			valid: false,
			error: `Expected 5 fields (minute hour day month weekday), got ${fields.length}.`,
		};
	}
	for (let index = 0; index < fields.length; index += 1) {
		const field = fields[index] ?? "";
		const spec = FIELDS[index] as CronFieldSpec;
		const parts = field.split(",");
		if (parts.length === 0 || parts.some((part) => part.length === 0)) {
			return { valid: false, error: `Invalid ${spec.label} field "${field}".` };
		}
		for (const part of parts) {
			const error = validatePart(part, spec);
			if (error !== undefined) return { valid: false, error };
		}
	}
	return { valid: true };
}

function parseTokenValue(
	raw: string,
	names: Record<string, number>,
	min: number,
): number | undefined {
	const token = raw.trim().toUpperCase();
	if (names[token] !== undefined) return names[token];
	if (/^\d+$/.test(token)) {
		const value = Number(token);
		return value >= min ? value : undefined;
	}
	return undefined;
}

function labelTokenRange(
	token: string,
	names: Record<string, number>,
	labels: readonly string[],
	min: number,
	indexOffset = 0,
): string {
	const describeValue = (raw: string): string => {
		const value = parseTokenValue(raw, names, min);
		if (value === undefined) return raw.trim();
		const index = value + indexOffset;
		return (
			labels[index >= 0 && index < labels.length ? index : value % labels.length] ?? raw.trim()
		);
	};
	return token
		.split(",")
		.map((part) => {
			const [start, end] = part.split("-");
			if (start !== undefined && end !== undefined) {
				return `${describeValue(start)} to ${describeValue(end)}`;
			}
			return describeValue(part);
		})
		.join(", ");
}

function describeHours(hour: string, minute: number): string {
	const mm = String(minute).padStart(2, "0");
	const describeHour = (raw: string): string => {
		const value = Number(raw);
		return Number.isFinite(value) ? `${String(value).padStart(2, "0")}:${mm}` : raw;
	};
	if (/^\d+$/.test(hour)) return describeHour(hour);
	return hour
		.split(",")
		.map((part) => {
			const [start, end] = part.split("-");
			if (start !== undefined && end !== undefined && /^\d+$/.test(start) && /^\d+$/.test(end)) {
				return `${describeHour(start)}–${describeHour(end)}`;
			}
			return describeHour(part);
		})
		.join(", ");
}

/** Human-readable hint for a five-field cron expression (e.g. "Every 5 minutes"). */
export function describeCron(expr: string): string {
	if (!validateCron5(expr).valid) return "Invalid cron expression";
	const [minute = "*", hour = "*", dayOfMonth = "*", month = "*", dayOfWeek = "*"] = expr
		.trim()
		.split(/\s+/);
	const minuteStep = /^\*\/(\d+)$/.exec(minute);
	if (minuteStep && hour === "*" && dayOfMonth === "*" && month === "*" && dayOfWeek === "*") {
		const step = Number(minuteStep[1]);
		return step === 1 ? "Every minute" : `Every ${step} minutes`;
	}
	if (minute === "*" && hour === "*" && dayOfMonth === "*" && month === "*" && dayOfWeek === "*") {
		return "Every minute";
	}
	const minuteValue = /^\d+$/.test(minute) ? Number(minute) : undefined;
	const parts: string[] = [];
	if (minuteValue !== undefined && hour === "*") {
		parts.push(minuteValue === 0 ? "Every hour" : `Every hour at minute ${minuteValue}`);
	} else if (minuteValue !== undefined) {
		parts.push(`At ${describeHours(hour, minuteValue)}`);
	} else if (minuteStep) {
		parts.push(`Every ${Number(minuteStep[1])} minutes`);
	} else {
		parts.push(`At minute ${minute} past hour ${hour}`);
	}
	if (dayOfMonth !== "*") parts.push(`on day ${dayOfMonth} of the month`);
	if (month !== "*") {
		parts.push(`in ${labelTokenRange(month, MONTH_NAMES, MONTH_LABELS, 1, -1)}`);
	}
	if (dayOfWeek !== "*") {
		parts.push(`on ${labelTokenRange(dayOfWeek, WEEKDAY_NAMES, WEEKDAY_LABELS, 0)}`);
	}
	return parts.join(" ");
}

export interface CronPreset {
	label: string;
	expression: string;
}

/** Common schedule presets offered in the New/Edit schedule form. */
export const cronPresets: readonly CronPreset[] = [
	{ label: "Every 5 minutes", expression: "*/5 * * * *" },
	{ label: "Every 15 minutes", expression: "*/15 * * * *" },
	{ label: "Hourly", expression: "0 * * * *" },
	{ label: "Weekdays at 09:00", expression: "0 9 * * MON-FRI" },
	{ label: "Daily at 09:00", expression: "0 9 * * *" },
	{ label: "Mondays at 09:00", expression: "0 9 * * MON" },
];
