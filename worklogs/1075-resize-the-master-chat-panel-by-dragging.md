# feat(chat): resize the master chat panel by dragging (#1075)

- Commit: `afda987` (afda987)
- Author: e7217
- Date: 2026-12-07
- Issue: #1075

## Situation

The master chat panel introduced in #1073 had its size hard-coded to `min(26rem, …) × min(40rem, …)` on desktop. Users had no way to adjust the panel's width or height: long answers, code and tables were cramped, and someone who wanted it small in a corner could not shrink it. The existing `PanelResizeHandle` component (from #760/#967) already handled left/right width-only resizing for the sidebar and right rail, but it had no concept of a top edge or a diagonal corner grip.

## Task

Add three resize handles to the master chat panel on desktop (≥768 px):

- **Left edge** → adjusts width (reuses existing `edge="left"` behaviour).
- **Top edge** → adjusts height (new `edge="top"` mode on `PanelResizeHandle`).
- **Top-left corner** → adjusts both simultaneously (new `MasterChatCornerHandle`).

Constraints: size persists to `localStorage` per browser; double-click resets to default (26rem × 40rem); the window cap must not overwrite the saved size; phone/tablet keeps the full-screen sheet unchanged; no backend changes.

## Action

- **`frontend/src/components/PanelResizeHandle.tsx`** — added `edge: 'left' | 'right' | 'top'` prop. The `top` branch uses `clientY`, inverts the growth direction (drag up = bigger), sets `aria-orientation="horizontal"`, `cursor-row-resize`, and positions the hit area as `inset-x-0 -top-1 h-2`. Arrow key mapping flipped: `ArrowUp` grows, `ArrowDown` shrinks; `Home`/`End` unchanged. Measurement uses `getBoundingClientRect().height`.

- **`frontend/src/components/PanelResizeHandle.test.tsx`** — added three `top` edge cases (drag, keys, start from the on-screen height); the nine existing `left`/`right` tests pass unmodified.

- **`frontend/src/hooks/useMasterChatLayout.ts`** — extended with `width`/`height` state, `setWidth`/`setHeight`/`resetSize`. Storage keys `anygarden_master_chat_width` / `anygarden_master_chat_height`; values are clamped before saving; reads/writes wrapped in `try/catch`.

- **`frontend/src/components/master-chat/MasterChatCornerHandle.tsx`** (new) — pointer-only diagonal grip (`cursor-nwse-resize`, `aria-hidden`). During drag previews both values via CSS variables; commits both on `pointerup`; restores on `pointercancel` and unmount.

- **`frontend/src/components/master-chat/MasterChatCornerHandle.test.tsx`** (new) — diagonal drag → both values committed; cancel → values restored.

- **`frontend/src/components/master-chat/MasterChatPanel.tsx`** — removed `overflow-hidden` from the outer section; moved clip + `rounded-[inherit]` to an inner wrapper so handles straddle the border. Mounted three handles (`md:block`). Width/height driven by CSS variables `--master-chat-w` / `--master-chat-h` with `min()` to cap at viewport. Added `resize` event listener to recompute bounds on window resize.

- **`frontend/src/components/master-chat/MasterChatWidget.tsx`** — threads layout hook values (`width`, `height`, setters, `resetSize`) down to `MasterChatPanel`.

- **`frontend/src/i18n/catalogs/masterChat.ts`** — added `masterChat.resizeWidth` and `masterChat.resizeHeight` in both `ko` and `en` (the corner grip is `aria-hidden` and has no label).

- **`frontend/e2e/master-chat.spec.ts`** — e2e scenarios: left-edge drag (+120 px), persist across reload, double-click reset, top-edge drag, corner drag, keyboard arrow on focused handle, phone hides handles, viewport shrink keeps panel on-screen. Tagged `[ROOM-18]`.

- **`docs/requirements.md`** — added `ROOM-18` requirement entry (vitest + e2e gates).

- **`DESIGN.md` §5** — one-sentence note on resizable master chat panel.

## Decisions

**Decision 1 — height resizing approach**

| Option | Notes |
|---|---|
| A. Extend `PanelResizeHandle` with `edge="top"` *(chosen)* | Reuses battle-tested drag/commit/cancel/keyboard/aria logic from #967 (squeeze dead-zone fix, cursor leak fix). Keeps a single handle shape across sidebar, rail, and chat panel. |
| B. Write a dedicated height-only handle | Would not inherit #967 bug fixes; would create a second visual pattern for handles. |
| C. CSS `resize: both` | Near-zero code but the browser's native grip is pinned to the **bottom-right** corner — the opposite corner from where the panel anchors — so resizing would push the wrong edge. Keyboard and localStorage unavailable. |

CSS `resize: both` was rejected on correctness grounds (wrong anchor point); a dedicated handle was rejected to avoid regressing bugs already fixed in `PanelResizeHandle`.

**Decision 2 — corner handle**

A pointer-only corner grip satisfies the natural expectation of "drag a corner to resize both dimensions at once". Keyboard users are covered by the two separators, so the corner is `aria-hidden` to avoid redundant announcements. Alternative of omitting the corner felt incomplete for a floating-panel UX.

**Decision 3 — storage location**

`localStorage` (browser-local, not server). Master-chat open state (#1073) is already per-browser for the same reason: screen dimensions differ per device, so a server-synced size would often be wrong on the other device.

**Decision 4 — viewport-capping strategy**

CSS `min(var(--master-chat-w), calc(100vw - 2*var(--space-6)))` — the saved value is never touched when the viewport shrinks. Rejected alternative: decrement the saved value on `resize`, which would permanently shrink the user's preferred size after a momentary window drag.

**Assumption to watch**: `PanelResizeHandle`'s new `top` branch must not break any existing left/right tests. All nine prior tests run unchanged as the regression gate.

## Result

On desktop, users can drag the left edge (width), top edge (height), or top-left corner (both) of the master chat panel. The adjusted size persists in `localStorage` and survives page reload. Double-clicking any handle resets to the default 26 rem × 40 rem. The panel never exceeds the viewport regardless of the saved size, and restores its full size when the window grows back. Below 768px nothing changes. No backend changes were required.

Verification: vitest 182 files / 1396 tests, Playwright e2e 136 passed (7 in `master-chat.spec.ts`), `npm run build` passed. A screenshot at 1440px confirmed the hover accent on the left edge and the rounded corners after moving the clip to the inner wrapper.
