# Plan 20 — `ask_question`: mid-turn question to the browser

## Problem

Cline's built-in `ask_question` tool lets the model ask the user one question with 2–5 options and
continue the turn with the answer. In web sessions the tool **never appears**: `createDefaultTools`
registers it only when a `toolExecutors.askQuestion` executor is supplied, and our agent supplies
only `requestToolApproval`. The model therefore cannot ask clarifying questions mid-turn.

## Groundwork verified in `@cline/core@0.2.3`

- `RuntimeCapabilities = { toolExecutors?: Partial<ToolExecutors>; requestToolApproval? }` — the
  agent already owns `requestToolApproval`; hub mode routes client capabilities to the owning
  client (same path approvals use today).
- `AskQuestionExecutor = (question: string, options: string[], context) => Promise<string | Content[]>`;
  `AskQuestionInputSchema = { question: string; options: string[] }` (the tool prompt asks the
  model for 2–5 options, one question).
- Blank answers are rejected by the runtime guard (`v1`: "The user did not answer. Do not assume
  an answer…") — so a timeout/empty answer is a supported outcome.
- `approval-broker.ts` + `relay/approval-store.ts` + `ApprovalModal.tsx` give the pattern to
  mirror: pending map, first-decision-wins, timeout, re-issue on re-subscribe.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`: `QuestionRequestViewSchema { questionId, sessionId, question, options: string[],
  requestedAt, expiresAt }`.
- `agent-frame.ts`: `question.request { questionId, ...QuestionRequestView }`,
  `question.response { questionId, sessionId, answer: string, answeredBy?: string }`.
- `browser-frame.ts`: `question.requested`, `question.resolved { questionId, sessionId }`,
  `question.respond { questionId, answer: string }`.
- `rpc.ts`: `questions.pending {}` → `{ questions: QuestionRequestView[] }` (mirrors
  `approvals.pending`, answered by the agent shell).

### Agent (`packages/agent`)

- `question-broker.ts` (new, mirrors `approval-broker.ts`): `requestQuestion(sessionId, question,
  options, timeoutMs) → Promise<string>`; resolves on first `question.response`, resolves `""` on
  timeout or on broker cancel (session stop / agent disconnect); rejects nothing.
- `hub-runtime.ts` / `run-agent.ts`:
  - Provide `capabilities.toolExecutors.askQuestion` (+ pass `enableAskQuestion` default) at
    `ClineCore.create(...)`.
  - WS client sends `question.request` to the server and awaits `question.response`.
- `runtime.ts`: `AgentRuntime.setQuestionHandler?()` or route through the existing broker seam —
  pick the same shape as `setApprovalHandler`.

### Server (`apps/server`)

- `relay/question-store.ts` (new, mirrors `approval-store.ts`): track open questions per session
  for `questions.pending` on browser (re)subscribe; expire with `CLINE_REMOTE_APPROVAL_TIMEOUT_MS`
  (same knob) and broadcast `question.resolved`.
- `relay/relay.ts`: route `question.request` from agents to subscribed browsers; route
  `question.respond` from browsers to the owning agent; first response wins (drop duplicates);
  audit `question.requested` / `question.answered` / `question.expired`.

### Web (`apps/web`)

- `lib/store.ts`: `questions: PendingQuestion[]` state; actions `respondQuestion(questionId,
  answer)`; hydrate from `questions.pending` on welcome/re-subscribe; clear on `question.resolved`.
- `components/QuestionModal.tsx` (new) + queue host in `AppShell` next to `ApprovalQueue`: shows
  the question, one button per option, a **Skip** action (sends `""` → model is told the user did
  not answer), a countdown to expiry; focus trap (reuse `useFocusTrap`); keyboard 1–5 selects.
- If several browsers answer, the first wins; others see the modal close (`question.resolved`).

## Tests

- `packages/agent/src/question-broker.test.ts`: answers once, first-wins, timeout → `""`,
  cancel on stop, multiple concurrent questions.
- `apps/server/src/relay/*.test.ts`: request broadcast + response routing + expiry + pending replay.
- `packages/protocol/src/*.test.ts`: frame parse/round-trip.
- Manual with the scripted fake agent: tool emits `question.request`, modal appears, selecting an
  option resumes the turn.

## Trade-offs / notes

- Mirrors the approval lifecycle deliberately (same timeout knob, same audit shape) rather than
  overloading approval frames — approvals are yes/no on a tool call, questions carry options.
- Not widening the timeout per question in v1; expiry returns `""` which the runtime explicitly
  supports.
- `submit_and_exit` remains disabled in web sessions (not requested; `enableSubmitAndExit` stays
  off) — out of scope.
