import type { ToolEventView } from "@cline-remote/protocol";
import { truncate } from "./format";

/** Longest free-form value (command, query, question…) kept inside one summary line. */
const MAX_VALUE_CHARS = 80;
/** Longest failure reason appended to a failed tool's summary. */
const MAX_ERROR_CHARS = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Collapses whitespace so multi-line input values fit one header line. */
function oneLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/** Drops `undefined` entries while keeping the element type. */
function compact<T>(items: readonly (T | undefined)[]): T[] {
	return items.filter((item): item is T => item !== undefined);
}

/** Whitespace-collapsed, length-capped free-form text. */
function clip(value: string): string {
	return truncate(oneLine(value), MAX_VALUE_CHARS);
}

function quoted(value: string): string {
	return `"${clip(value)}"`;
}

function countSuffix(more: number): string {
	return more > 0 ? ` (+${more} more)` : "";
}

/**
 * Shortens a long file path for display: keeps at most the last two segments
 * (`/a/b/c/App.tsx` → `…/c/App.tsx`). Paths with two or fewer segments are returned unchanged.
 */
export function shortenPath(path: string): string {
	const parts = path.split(/[\\/]+/).filter((part) => part.length > 0);
	if (parts.length <= 2) return path;
	return `…/${parts.slice(-2).join("/")}`;
}

function displayPath(value: string): string {
	return truncate(shortenPath(oneLine(value)), MAX_VALUE_CHARS);
}

/** Reads a positive integer given as a number or numeric string (schema coercion). */
function positiveInteger(value: unknown): number | undefined {
	const n =
		typeof value === "number"
			? value
			: typeof value === "string" && /^\d+$/.test(value.trim())
				? Number(value)
				: Number.NaN;
	return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Inclusive one-based line range from a read request (`10-20`, `10-`, `1-20`). */
function lineRange(record: Record<string, unknown>): string | undefined {
	const start = positiveInteger(record.start_line);
	const end = positiveInteger(record.end_line);
	if (start === undefined && end === undefined) return undefined;
	if (start === undefined) return `1-${end}`;
	if (end === undefined) return `${start}-`;
	return `${start}-${end}`;
}

interface FileRequest {
	path: string;
	range?: string;
}

function readRequest(value: unknown): FileRequest | undefined {
	if (typeof value === "string") {
		const path = oneLine(value);
		return path.length > 0 ? { path } : undefined;
	}
	if (!isRecord(value)) return undefined;
	const rawPath = value.path ?? value.file_path ?? value.filePath;
	if (typeof rawPath !== "string") return undefined;
	const path = oneLine(rawPath);
	if (path.length === 0) return undefined;
	const range = lineRange(value);
	return range === undefined ? { path } : { path, range };
}

/**
 * Collects file requests from any `read_files` input shape (the schema union accepts strings,
 * arrays, and `files`/`paths`/`file_paths` containers).
 */
function readRequests(input: unknown): FileRequest[] {
	if (Array.isArray(input)) return compact(input.map(readRequest));
	if (!isRecord(input)) return compact([readRequest(input)]);
	const requests: FileRequest[] = [];
	for (const container of [input.files, input.paths, input.file_paths]) {
		if (container === undefined) continue;
		const items = Array.isArray(container) ? container : [container];
		for (const item of items) {
			const request = readRequest(item);
			if (request) requests.push(request);
		}
	}
	if (requests.length > 0) return requests;
	return compact([readRequest(input)]);
}

function formatReadRequest(request: FileRequest): string {
	const path = displayPath(request.path);
	return request.range === undefined ? path : `${path}:${request.range}`;
}

function describeEditor(input: unknown): string {
	if (!isRecord(input)) return "Edit a file";
	const path = typeof input.path === "string" ? displayPath(input.path) : undefined;
	if (path === undefined) return "Edit a file";
	const insertLine = positiveInteger(input.insert_line);
	if (insertLine !== undefined) return `Insert into ${path} at line ${insertLine}`;
	if (input.old_text === undefined || input.old_text === null) return `Create ${path}`;
	return `Edit ${path}`;
}

function commandText(value: unknown): string | undefined {
	if (typeof value === "string") {
		const text = oneLine(value);
		return text.length > 0 ? text : undefined;
	}
	if (!isRecord(value)) return undefined;
	if (typeof value.command === "string") {
		const args = Array.isArray(value.args)
			? value.args.filter((arg): arg is string => typeof arg === "string")
			: [];
		const text = oneLine([value.command, ...args].join(" "));
		return text.length > 0 ? text : undefined;
	}
	if (typeof value.cmd === "string") {
		const text = oneLine(value.cmd);
		return text.length > 0 ? text : undefined;
	}
	return undefined;
}

/**
 * Collects shell commands from any `run_commands` input shape (string, array, `commands`,
 * or a single `command`/`cmd` with optional `args`).
 */
function commandList(input: unknown): string[] {
	if (Array.isArray(input)) return compact(input.map(commandText));
	if (isRecord(input) && input.commands !== undefined) {
		const items = Array.isArray(input.commands) ? input.commands : [input.commands];
		const commands = compact(items.map(commandText));
		if (commands.length > 0) return commands;
	}
	return compact([commandText(input)]);
}

function describeRunCommands(input: unknown): string {
	const [first, ...rest] = commandList(input);
	if (first === undefined) return "Run a command";
	return `Run ${clip(first)}${countSuffix(rest.length)}`;
}

function describeReadFiles(input: unknown): string {
	const [first, ...rest] = readRequests(input);
	if (first === undefined) return "Read files";
	return `Read ${formatReadRequest(first)}${countSuffix(rest.length)}`;
}

function queryList(input: unknown): string[] {
	if (Array.isArray(input)) {
		return compact(
			input.map((item) => (typeof item === "string" ? oneLine(item) : undefined)),
		).filter((query) => query.length > 0);
	}
	if (typeof input === "string") {
		const query = oneLine(input);
		return query.length > 0 ? [query] : [];
	}
	if (isRecord(input)) {
		for (const key of ["queries", "query", "pattern"]) {
			if (input[key] === undefined) continue;
			const queries = queryList(input[key]);
			if (queries.length > 0) return queries;
		}
	}
	return [];
}

function describeSearchCodebase(input: unknown): string {
	const [first, ...rest] = queryList(input);
	if (first === undefined) return "Search the codebase";
	return `Search ${quoted(first)}${countSuffix(rest.length)}`;
}

function describeFetchWebContent(input: unknown): string {
	const requests = isRecord(input)
		? Array.isArray(input.requests)
			? input.requests
			: [input]
		: [input];
	const urls: string[] = [];
	for (const request of requests) {
		const raw = isRecord(request) ? request.url : request;
		if (typeof raw !== "string") continue;
		const url = oneLine(raw);
		if (url.length > 0) urls.push(url);
	}
	const [first, ...rest] = urls;
	if (first === undefined) return "Fetch web content";
	return `Fetch ${clip(first)}${countSuffix(rest.length)}`;
}

type PatchVerb = "add" | "update" | "delete";

interface PatchOperation {
	verb: PatchVerb;
	path: string;
	moveTo?: string;
}

const PATCH_FILE_HEADER = /^\*\*\* (Add|Update|Delete) File:[ \t]*(.+?)\s*$/;
const PATCH_MOVE_HEADER = /^\*\*\* Move to:[ \t]*(.+?)\s*$/;

/** Extracts the file operations from an `apply_patch` body (`*** Add|Update|Delete File:` headers). */
function patchOperations(patch: string): PatchOperation[] {
	const operations: PatchOperation[] = [];
	for (const line of patch.split(/\r?\n/)) {
		const header = PATCH_FILE_HEADER.exec(line);
		if (header) {
			const verb = header[1]?.toLowerCase();
			const path = header[2];
			if ((verb === "add" || verb === "update" || verb === "delete") && path !== undefined) {
				operations.push({ verb, path });
			}
			continue;
		}
		const move = PATCH_MOVE_HEADER.exec(line);
		const last = operations[operations.length - 1];
		if (move?.[1] !== undefined && last !== undefined) last.moveTo = move[1];
	}
	return operations;
}

function describePatchOperation(operation: PatchOperation): string {
	const path = displayPath(operation.path);
	if (operation.moveTo !== undefined) return `Move ${path} → ${displayPath(operation.moveTo)}`;
	if (operation.verb === "add") return `Add ${path}`;
	if (operation.verb === "delete") return `Delete ${path}`;
	return `Update ${path}`;
}

function describeApplyPatch(input: unknown): string {
	const patch =
		typeof input === "string"
			? input
			: isRecord(input) && typeof input.input === "string"
				? input.input
				: "";
	const [first, ...rest] = patchOperations(patch);
	if (first === undefined) return "Apply patch";
	return `${describePatchOperation(first)}${countSuffix(rest.length)}`;
}

function describeSkills(input: unknown): string {
	if (!isRecord(input) || typeof input.skill !== "string" || oneLine(input.skill).length === 0) {
		return "Run a skill";
	}
	const skill = oneLine(input.skill);
	const args = typeof input.args === "string" ? clip(input.args) : "";
	return args.length > 0 ? `Run skill ${skill} ${args}` : `Run skill ${skill}`;
}

function describeAskQuestion(input: unknown): string {
	if (isRecord(input) && typeof input.question === "string" && oneLine(input.question).length > 0) {
		return `Ask ${quoted(input.question)}`;
	}
	return "Ask the user a question";
}

function describeSubmitAndExit(input: unknown): string {
	if (isRecord(input) && typeof input.summary === "string" && oneLine(input.summary).length > 0) {
		return `Submit ${quoted(input.summary)}`;
	}
	return "Submit final answer";
}

/** Best-effort summary for unknown/custom tools: the most salient value in their input. */
function describeGenericTool(input: unknown): string {
	if (typeof input === "string") return clip(input);
	if (!isRecord(input)) return "";
	const path = input.path ?? input.file_path ?? input.filePath;
	if (typeof path === "string" && oneLine(path).length > 0) return displayPath(path);
	const command = commandText(input);
	if (command !== undefined) return clip(command);
	const [query] = queryList(input);
	if (query !== undefined) return quoted(query);
	const url = typeof input.url === "string" ? oneLine(input.url) : "";
	if (url.length > 0) return clip(url);
	for (const value of Object.values(input)) {
		if (typeof value === "string" && oneLine(value).length > 0) return quoted(value);
		if (typeof value === "number") return String(value);
	}
	return "";
}

function describeByName(name: string, input: unknown): string {
	switch (name) {
		case "editor":
			return describeEditor(input);
		case "run_commands":
			return describeRunCommands(input);
		case "read_files":
			return describeReadFiles(input);
		case "search_codebase":
			return describeSearchCodebase(input);
		case "fetch_web_content":
			return describeFetchWebContent(input);
		case "apply_patch":
			return describeApplyPatch(input);
		case "skills":
			return describeSkills(input);
		case "ask_question":
			return describeAskQuestion(input);
		case "submit_and_exit":
			return describeSubmitAndExit(input);
		default:
			return describeGenericTool(input);
	}
}

/**
 * Short one-line description of what a tool call is doing, derived from the tool name and input
 * (`editor` → "Edit …/src/App.tsx", `run_commands` → "Run npm test"). Failed calls append their
 * error reason; unknown tools fall back to the most salient input value. Returns `""` only when
 * the input carries nothing displayable.
 */
export function describeToolCall(
	tool: Pick<ToolEventView, "name"> & Partial<Pick<ToolEventView, "input" | "state" | "error">>,
): string {
	const description = describeByName(tool.name, tool.input);
	if (tool.state === "output-error" && typeof tool.error === "string") {
		const error = oneLine(tool.error);
		if (error.length > 0) {
			const reason = truncate(error, MAX_ERROR_CHARS);
			return description.length > 0 ? `${description} — ${reason}` : `Failed: ${reason}`;
		}
	}
	return description;
}
