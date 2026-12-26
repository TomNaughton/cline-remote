# Step 08 — Web foundation (Vite scaffold, socket client, store, chat reducer, login)

Maps to master plan §5 step 8 · Depends on: 05 · Unblocks: 09.

## Goal

Stand up the React SPA toolchain and the non-visual plumbing the full UI needs: typed HTTP helpers, a reconnecting `BrowserSocket` with request/reply correlation and resubscribe/replay, the zustand store, the pure `chat-reducer` (unit-tested), the login view and the app shell. The built SPA is served by `apps/server` and logs in successfully.

## Files

```
apps/web/
├─ index.html
├─ vite.config.ts        react plugin + @tailwindcss/vite; server.proxy /api,/ws → http://localhost:8080; build.outDir dist
├─ tsconfig.json         jsx: react-jsx, paths: {"@cline-remote/protocol": ["../../packages/protocol/src/index.ts"]}
└─ src/
   ├─ main.tsx  App.tsx  styles.css        (@import "tailwindcss";)
   ├─ api/http.ts                           login/logout/me/machines fetch helpers
   ├─ api/socket.ts                         BrowserSocket
   ├─ lib/chat-reducer.ts                   pure state transitions (+ chat-reducer.test.ts)
   ├─ lib/store.ts                          zustand store
   ├─ components/LoginView.tsx
   └─ components/AppShell.tsx               placeholder main area (real features in step 09)
```

Vite dev: `npm run dev:web` proxies `/api` and `/ws` (`ws: true`) to a locally running server. Production: `apps/web/dist` is what `server.ts` serves (`CLINE_REMOTE_WEB_DIST` overrides).

## `api/http.ts`

```ts
export class HttpError extends Error { constructor(readonly status: number, readonly code: string, message: string) }
export const api = {
  login(password: string): Promise<{ user: { name: string } }>,      // POST /api/auth/login, credentials: "include"
  logout(): Promise<void>,
  me(): Promise<{ user: { name: string } }>,                          // 401 → throw HttpError(401, "unauthorized")
  listMachines(): Promise<{ machines: MachineView[] }>,
  createPairingToken(name: string): Promise<{ machineId: string; name: string; token: string; connectCommand: string; connectDockerCommand: string }>,
  rotateToken(id: string): Promise<{ token: string; connectCommand: string }>,
  revokeMachine(id: string): Promise<{ ok: true }>,
};
```

All calls `credentials: "include"`, JSON bodies, `HttpError` carries `{error, message}` from the server.

## `api/socket.ts` — `BrowserSocket`

```ts
export type SocketStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed";
export class BrowserSocket {
  constructor(handlers: { onFrame(frame: ServerToBrowserFrame): void; onStatus(status: SocketStatus): void });
  connect(): void;                                // ws(s)://<location.host>/ws/browser (cookie auth is automatic)
  disconnect(): void;
  command<T = unknown>(machineId: string, method: BrowserCommandMethod, params: unknown, opts?: { timeoutMs?: number }): Promise<T>;
  subscribe(machineId: string, sessionId?: string, since?: Record<string, number>): void;
  unsubscribe(machineId: string, sessionId?: string): void;
  respondApproval(machineId: string, approvalId: string, approved: boolean, reason?: string): void;
  get status(): SocketStatus;
}
```

Behaviour:
- Auto-reconnect with backoff 500 ms → 15 s (+jitter); if the socket closes before `welcome` (cookie expired) → status `closed` and the app re-checks `api.me()` → login screen.
- Client ping every 20 s; drop after 60 s silence.
- `command` keeps `{resolve, reject, timer}` keyed by `c_<n>`; `reply` resolves/rejects; default timeout 30 s (60 s for `sessions.create`; `sessions.send` replies immediately so 30 s is plenty).
- Remembers subscriptions and replays them on reconnect with `since` built from a `Map<sessionId, number>` of last seen `seq` (updated from `session.event`).
- Frames validated with `parseServerToBrowserFrame`; invalid frames logged and dropped.

## `lib/chat-reducer.ts`

```ts
export interface ChatState { messages: ChatMessage[]; streaming: boolean; statusLine?: string; lastUsage?: Usage; lastError?: string }
export function applyChatEvent(state: ChatState, event: ChatEvent): ChatState;   // pure
export function hydrate(messages: ChatMessage[]): ChatState;
```

Rules (all covered by `chat-reducer.test.ts`):

| Event | Effect |
|---|---|
| `assistant.delta` | append to the trailing `assistant` message if it is streaming, else push a new assistant message; `streaming = true` |
| `reasoning.delta` | append to the trailing assistant message's `reasoning` (create the message if needed); `redacted: true` → store `"[reasoning redacted]"` |
| `tool.started` | upsert tool event by `toolCallId` on the trailing assistant message: `{state:"input-available", input, name}` |
| `tool.updated` | patch `output` on that tool event |
| `tool.completed` | patch `state` (`output-error` when failed), `error`, `output` |
| `media` | push a `meta` message holding the media payload |
| `notice` | set `statusLine` |
| `turn.done` | `streaming = false`; record `lastUsage`; clear `statusLine` |
| `turn.error` | `recoverable` → append a `meta` message with the text, keep `streaming`; otherwise `streaming = false`, `lastError = message` |
| `session.status` | `statusLine = status`; `streaming = status === "running"` |
| `session.ended` | `streaming = false` |

## `lib/store.ts` (zustand)

```ts
interface AppState {
  auth: { status: "unknown" | "authed" | "anon"; user?: { name: string } };
  socketStatus: SocketStatus;
  machines: MachineView[];
  selectedMachineId?: string;
  sessionsByMachine: Record<string, SessionSummary[]>;
  activeSessionId?: string;
  chat: ChatState;
  approvals: ApprovalRequest[];                // pending across machines
  actions: {
    boot(): Promise<void>; login(pw: string): Promise<void>; logout(): Promise<void>;
    selectMachine(id: string): Promise<void>; refreshMachines(): Promise<void>;
    selectSession(machineId: string, sessionId: string): Promise<void>;  // hydrate via sessions.messages, then subscribe
    newSession(): void;                                                  // clears chat, keeps machine
    send(mode, prompt, config): Promise<void>; abort(): Promise<void>; respondApproval(...): Promise<void>;
  };
}
```

`boot()`: `api.me()` → authed/anon; if authed: connect socket, `listMachines()`, wire `onFrame` to store updates (`machines`, `session.event` → `applyChatEvent`, `approval.requested`/`approval.resolved`, `notify`, `error`) and `onStatus` → `socketStatus`.

## `LoginView` and `AppShell`

- `LoginView`: centered card, `type="password"` autofocused input, submit → `actions.login`; shows `HttpError` messages (401 "Incorrect password", 429 "Too many attempts — try again in Ns"); pending state disables the button.
- `AppShell`: header (product name, socket status dot, logout) + two-pane layout; left sidebar placeholder ("Machines" heading) and right main placeholder ("Select a session"). Mobile (< 768 px): sidebar becomes a slide-over drawer toggled by a menu button. Real content lands in step 09.

## Tests

- `chat-reducer.test.ts`: the table above; delta coalescing (3 deltas → 1 message); tool upsert/update/complete; recoverable vs non-recoverable error; `session.ended`; immutability (input state untouched); `hydrate`.

## Definition of done

- `npm run build -w @cline-remote/web` emits `dist/`; the server serves it at `/` (replaces the step-03 placeholder).
- `npm run dev:web` hot-reloads against a local server via the proxy.
- Browser: `/` shows `LoginView`; wrong password shows the error; correct password shows `AppShell`; the socket status dot is green and survives a server restart (reconnect).
- `npm test` green including `chat-reducer.test.ts`.

