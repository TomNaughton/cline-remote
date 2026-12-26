# Plan 15 — Collapsed tool cards with a one-line description

## Problem

- Every `ToolCallCard` opened expanded (`useState(true)`), so a turn with several tool calls buried
  the transcript in full JSON input/output blocks.
- The card header only showed the raw tool name (`editor`, `run_commands`, …) + state badge; there
  was nothing telling the reader what the call is actually doing without expanding it.

## Changes

### Web (`apps/web`)

- `lib/tool-summary.ts` (new): `describeToolCall(tool)` turns the tool name + input into a short
  one-line description:
  - `editor` → `Edit …/src/App.tsx` / `Create …` (no `old_text`) / `Insert into … at line N`
    (`insert_line`);
  - `run_commands` → `Run npm test (+1 more)` (first command, rest counted; accepts the string,
    array and argv shapes of the schema union);
  - `read_files` → `Read …/a.ts:10-20 (+1 more)` (first path + optional line range);
  - `search_codebase` → `Search "pattern"`, `fetch_web_content` → `Fetch https://…`;
  - `apply_patch` → `Update …/a.ts (+1 more)` parsed from `*** Add|Update|Delete File:` and
    `*** Move to:` headers;
  - `skills` → `Run skill commit -m "…"`, `ask_question` → `Ask "…"`, `submit_and_exit` →
    `Submit "…"`;
  - unknown tools (MCP, legacy names…) fall back to the most salient input value (`path`,
    `command`, query, `url`, first string/number field); failed calls append the error reason
    (`Run npm test — Rejected by user.`).
  - long paths shorten to the last two segments (`…/src/App.tsx`); free-form values are
    whitespace-collapsed and clipped to 80 chars.
- `components/ToolCallCard.tsx`: the card starts collapsed; the header now shows the tool name, the
  description (muted, truncating) and the state badge. Expanding still reveals the pretty JSON
  input/output/error.

## Tests

- `lib/tool-summary.test.ts`: per-tool descriptions, input-shape unions, path shortening, clipping,
  error suffix.
- `components/ToolCallCard.test.ts`: SSR smoke test — collapsed by default (`aria-expanded="false"`,
  no JSON sections) and the description / failure reason visible in the header.

## Trade-offs / notes

- Descriptions are derived from the raw tool input: while a tool has only just started (no input
  yet) the header degrades to a generic label such as "Run a command".
- The expanded card remains the source of truth for full arguments, output and errors.
