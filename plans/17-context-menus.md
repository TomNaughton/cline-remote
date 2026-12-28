# Plan 17 — Context menus (right-click options)

## Problem

- The web UI had **no context-menu support anywhere**: right-click always showed the browser's
  native menu, so frequently used actions were buried in inline buttons or only reachable after
  selecting a session and using the composer.
- `MachineCard` kept its own inline expandable strip (Rotate token / View audit / Revoke) that
  duplicated what a shared menu could do.
- Chat content had **no copy affordances**: copying a message, a thinking block, or a tool call's
  JSON input/output/error meant selecting text inside scrollable `<pre>` blocks; there was no way
  to export a transcript.
- `sessions.abort|stop|takeOver` RPCs already accept any `sessionId`, and `sessions.updateMetadata`
  already persists `metadata.title` (the session list derives its title from it), but the store
  actions only targeted the active session and there was no rename UI — capabilities existed with
  no UI surface.

## Changes

### Shared infrastructure (`apps/web/src`)

- `lib/context-menu.ts` (new, unit-tested):
  - `ContextMenuItem` (`item` with `label`, `onSelect`, `disabled`, `reason`, `danger`, `hint`;
    or `separator`) and a small zustand store `useContextMenuStore` (`openContextMenu`,
    `closeContextMenu`) holding the single open menu (position, items, `ariaLabel`, optional
    `ownerId` for `aria-expanded` on trigger buttons).
  - `clampMenuPosition(point, size, viewport, margin)` — clamps horizontally and flips above the
    pointer when the menu would overflow the bottom edge.
  - `shouldDeferToNativeMenu` / `eventTargetDefersToNative` — keep the native menu on editable
    controls, links, contenteditable regions, and whenever text is selected.
  - `openContextMenuFromEvent` (defers when native, otherwise `preventDefault` + open at pointer),
    `openContextMenuAtRect` (below a "⋯" button or anchored from the keyboard),
    `isContextMenuKeyEvent` (`ContextMenu` key / `Shift+F10`).
- `components/ContextMenu.tsx` (new):
  - `ContextMenuPanel` (presentational ARIA menu: `role="menu"`, `menuitem` buttons, `<hr>`
    separators, danger styling, `disabled` + `title` reason, touch-friendly item height).
  - `ContextMenuHost` mounted once in `AppShell`: portal at `document.body`, `z-[80]` (above
    dialogs/approval modals/toasts), measured and clamped before paint, focuses the first enabled
    item, ArrowUp/Down/Home/End + Escape/Tab, closes on outside pointerdown, another context menu,
    scroll, resize or blur, restores focus to the trigger on close, and restores focus *before*
    running an item's action so dialogs opened by the action capture the right previous focus.
- `lib/clipboard.ts` (new): `copyText` (Clipboard API with failure detection) and
  `copyWithFeedback(text, label, pushToast)` → "Copied …" / "Unable to copy …" toast.
- `lib/session-menu.ts` (new, unit-tested): `sessionMenuAvailability(session, {online,
  activeSessionId, streaming})` — pure decision table (`canRename`, `canAbort`, `canStop`,
  `canTakeOver`, `canDelete` plus disabled reasons) mirroring the sidebar's existing rules; used by
  both the row menus and the trash button tooltip.
- `lib/transcript.ts` (new, unit-tested): `transcriptToMarkdown(messages, title?)` — user prompts,
  assistant markdown, `<details>` thinking, tool calls with `~~~` JSON/text fences (fence grows when
  the body contains tildes), quoted meta/error lines.

### Store (`lib/store.ts`)

- Parameterized `abort(sessionId?)`, `stopSession(sessionId?)`, `takeOverSession(sessionId?)`
  (default to the active session, so Composer call sites are unchanged). Non-active targets toast
  their outcome instead of touching the active `chat` state.
- New `renameSession(sessionId, title)` — `sessions.updateMetadata { metadata: { title } }` then
  `refreshSessions` via `loadSessions`.
- New `newSessionInWorkspace(workspaceRoot)` + `composerWorkspaceDraft` state and
  `consumeComposerWorkspaceDraft()`; `Composer` consumes the draft into its workspace picker and
  focuses the textarea.

### Surfaces

- `components/SessionList.tsx`:
  - Row right-click / `ContextMenu`-key menu: **Rename…** (new `DialogFrame` rename dialog),
    **Abort turn**, **Stop session**, **Take over in Hub** (only for non-web `source` sessions),
    **Copy session ID**, **Copy workspace path**, **Delete session** (danger; arms the existing
    inline Delete/Cancel confirm, same disabled rules as before). A `⋯` button on each row
    (`aria-haspopup="menu"`) opens the same menu — the discoverable/touch/keyboard path.
  - Workspace group header menu: **New session in this workspace**, **Collapse/Expand group**,
    **Copy workspace path**.
- `components/MachineCard.tsx` + `MachineList.tsx`: the card's inline strip is replaced by the
  shared menu (Rotate token, View audit, Copy machine ID, Revoke). Right-click on the card and the
  existing `⋯` button open the same `menuItems` built once in `MachineList`; `MachineCard` props
  shrink to `{ machine, selected, onSelect, menuItems }`.
- `components/ToolCallCard.tsx`: **Copy input** / **Copy output** (pretty JSON) / **Copy error**
  for whichever fields exist; no items → native menu. Works without expanding the card.
- `components/MessageItem.tsx` + `ReasoningBlock.tsx`: user bubble **Copy text**, error block
  **Copy error**, assistant block **Copy message** / **Copy thinking**, thinking block
  **Copy thinking** (stops propagation so the outer message menu does not double-open).
- `components/ChatView.tsx`: transcript background menu — **Copy conversation as Markdown**,
  **Jump to latest** when unpinned; skipped when an inner handler already opened a menu or the
  native menu should be kept. Scroll container is now a `<section aria-label="Conversation">`.
- `components/Toasts.tsx`: **Copy notification**.
- `components/WorkspaceBrowserDialog.tsx`: folder rows **Copy folder path**.
- `MachineList` audit entries: **Copy audit entry** (timestamp, action, actor, session, detail).
- Accessibility lint: right-click handlers on content elements carry scoped
  `biome-ignore lint/a11y/noStaticElementInteractions` comments (the menus are an enhancement;
  native and keyboard paths remain).

### Docs

- README: new **Context menus (right-click)** subsection under the sessions docs, listing the
  menus per surface and the touch/keyboard equivalents.

## Tests

- `lib/context-menu.test.ts`: clamp/flip positioning (inside, right edge, bottom flip, tiny
  viewport, custom margin), defer-to-native matrix, Context-Menu-key detection.
- `lib/session-menu.test.ts`: offline, idle web, running non-active, idle VS Code source, busy
  takeover refusal, active streaming delete block.
- `lib/transcript.test.ts`: heading, user/assistant formatting, reasoning `<details>`, tool
  input/output/error fences, meta/error quotes, empty transcript.
- `components/ContextMenu.test.ts`: `ContextMenuPanel` snapshot — ARIA roles, disabled state with
  reason tooltip, danger styling, separator, positioning.
- `components/MachineCard.test.ts`: updated props; asserts the actions button is a menu trigger.

## Trade-offs / notes

- No third-party menu library: ~250 LOC hand-rolled, consistent with the existing hand-rolled
  `DialogFrame` / `useFocusTrap` patterns; no new dependency.
- The native menu is preserved on inputs/textareas/selects, links and text selections — the
  context menu is strictly additive.
- Menus are flat (no submenus) to keep ARIA/keyboard handling simple.
- Deleting a session from the menu still goes through the inline two-step confirm (no one-click
  destructive action).
- Rename persists `metadata.title`; if the Cline hub rejects the update (e.g. a session it does not
  know) the rename dialog shows the error.
- Touch devices have no right-click: session rows and machine cards expose a `⋯` button that opens
  the same menu (44 px targets under `pointer-coarse`), and desktop keyboards can use the Context
  Menu key / `Shift+F10`. Long-press gestures are intentionally not implemented.
- Interaction (click, keyboard, focus restore, edge clamping) cannot be simulated in the node test
  environment; covered by pure helper tests, the panel snapshot, and manual verification.
