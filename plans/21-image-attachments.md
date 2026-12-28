# Plan 21 — Composer image attachments

## Problem

Cline accepts images (vision models): `@`-mention of an image file, drag-drop, paste. The web
composer is a plain textarea — no picker, no paste/drop handling, no previews, and the transcript
never shows attachments. Half the plumbing already exists: `SendParams.userImages?: string[]`
(protocol), `buildClineSendInput` forwards it (`hub-runtime.ts`, unit-tested), and
`StartSessionInput.userImages` exists in core — but `StartSessionParams` has no `userImages`
(so the first turn of a new session cannot carry images) and no UI sends them.

## Groundwork verified in `@cline/core@0.2.3`

- `SendSessionInput.userImages?: string[]` and `StartSessionInput.userImages?: string[]` are both
  honoured by the runtime (data URLs).
- Persisted transcripts keep image content blocks; our `session/transcript.ts` mapper currently
  drops them (only text/thinking/tool blocks) — reloads would lose images unless mapped.
- WS frames are not covered by the HTTP 1 MiB body cap; keep image payloads bounded in the
  protocol anyway (see limits below) so a single frame cannot grow unbounded.

## Changes

### Protocol (`packages/protocol`)

- `domain.ts`:
  - `UserImageSchema = z.string().regex(/^data:image\/(png|jpeg|webp|gif);base64,/)` with a max
    length (≈ 4 MiB of base64 per image) — applied everywhere images travel.
  - `StartSessionParamsSchema`: add `userImages: z.array(UserImageSchema).max(8).optional()`.
  - `SendParamsSchema`: tighten `userImages` to `z.array(UserImageSchema).max(8).optional()`.
- `chat.ts`: `ChatMessageSchema.images: z.array(z.string()).optional()` (data URLs, for optimistic
  echo + hydrated transcripts).

### Agent (`packages/agent`)

- `session-input.ts` `buildSessionStartInput`: copy `params.userImages` onto the start input
  (`StartSessionInput.userImages`).
- `hub-runtime.ts` `startSession`: pass them through to `cline.start(...)`.
- `transcript.ts`: map image content blocks (data URLs / `source` base64) into
  `ChatMessage.images`, keeping text blocks as today.
- `event-normalizer.ts`: if the runtime streams `assistant.media` with image payloads, surface it
  (already mapped to `media` event — verify payload shape and keep it bounded).

### Web (`apps/web`)

- `lib/attachments.ts` (new, unit-tested): `fileToDataUrl(file)`, `validateImageFiles(files,
  existing)` → accepted / rejected with reason (type, per-image size, count cap, total cap
  ~10 MiB), `isImageFile`, `imageDataUrlSize`.
- `Composer.tsx`:
  - Paperclip button → hidden `<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple>`;
  - `onPaste` on the textarea: pull `clipboardData.files` images;
  - drag-over overlay on the composer wrapper (`onDragOver`/`onDrop` with `preventDefault`);
  - attachment strip above the textarea: 56 px thumbnails with an × remove button
    (`pointer-coarse` enlarged), count badge; errors surface via `pushToast`;
  - `submit()` passes `userImages` in the `send()` config; clears after a successful send;
  - hint when a model is chosen: images are forwarded as-is; vision-capable models only.
- `lib/store.ts` `send()`:
  - active-session path: include `userImages` in `SendParams`;
  - create path: include `userImages` in `StartSessionParams`;
  - the optimistic local user message carries `images` for immediate display.
- `components/MessageItem.tsx`: render `message.images` as thumbnails under the bubble; click opens
  a lightbox dialog (reuse `DialogFrame`).

## Tests

- `packages/protocol/src/rpc.test.ts`: `userImages` accepted on create/send; rejects non-image
  data URLs, > 8 images, oversize strings.
- `packages/agent/src/session-input.test.ts`: start input carries `userImages`.
- `packages/agent/src/transcript.test.ts`: image blocks → `ChatMessage.images`.
- `apps/web/src/lib/attachments.test.ts`: validation thresholds and type filtering.
- Manual: paste, pick and drop each work; reload shows the images; the model receives them.

## Trade-offs / notes

- Limits: 4 MiB per image, 8 per message, ≈ 10 MiB total; enforced in protocol + UI.
- Images are stored in the session transcript on the Cline machine (same as Cline itself);
  the relay server does not persist them (event buffer is memory-only).
- `@`-mentioning an image path is not part of this plan (Cline resolves `@` file mentions to text
  only in core) — the attachment UI is the supported path.
