# feat(agent-links): turn the overview summary panel into chips on the map (#1067)

- Commit: `f7a3617` (f7a361710b68a81d1928574ebd0bbed4cfcafc0f)
- Author: Changyong Um
- Date: 2026-12-03T16:49:40+09:00
- PR: #1067

## Situation

When nothing was selected on the Agent Links map, a 320px side panel (55% sheet on mobile) appeared on the right showing inbox items ("Needs you"), running agents, and rooms with news. Most of this information duplicated what the sidebar and circle badges already showed, making the panel's cost — permanent horizontal space on desktop, a large bottom sheet on phones — disproportionate to its value. The user asked whether the panel was needed at all (issue #1067).

## Task

- Remove the always-visible overview `DetailsPanel` that appeared when nothing was selected.
- Preserve the three summary categories (Needs you / Running / News) but surface them as a compact row of chips in the top-left of the canvas.
- Each chip shows a count and opens a popover list on click; chips with count 0 are hidden.
- When all counts are zero, show nothing (no "quiet" placeholder).
- The fold button in the details panel must only appear when a link or agent is actually selected.
- A closing panel (canvas growing wider/taller) must not trigger a refit — only a shrinking canvas should.
- `fitView` top padding must adapt to however many rows the toolbar wraps to.

## Action

- **`AgentOverviewSummary.tsx`**: Renamed export from `AgentOverviewSummary` to `AgentOverviewChips`. Replaced the three `<section>` blocks with a `<div>` of pill-shaped `<button>` chips. Added `useState<Section|null>` for the open chip, `useEffect` to close on outside `mousedown` or `Escape`, and an `aria-expanded`/`aria-controls` popover card absolutely positioned below the chips. The "Needs you" chip carries a warning-token border for colour-independent signalling.
- **`AgentLinksPage.tsx`** (`AgentLinksPage.tsx:222–291`): Removed the `{!selectedLink && !selectedAgent && <DetailsPanel …>}` block. Passed `<AgentOverviewChips …>` as the new `summary` prop to `AgentLinksCanvas`. Wrapped the fold button in `{(selectedLink || selectedAgent) && …}` so it only renders during a selection. Simplified `DetailsPanel` to always expect an `onClose` callback (removed the conditional heading path).
- **`AgentLinksCanvas.tsx`**: Added `summary?: ReactNode` prop rendered in a new left `pointer-events-auto` div inside a `pointer-events-none` toolbar strip (`absolute inset-x-3 top-3 flex flex-wrap justify-between`). Changed `fitViewOptions` from a plain const to a function `fitViewOptions(toolbar)` that reads `toolbar.offsetHeight` and uses `Math.max(64, height+32)` as top padding. Added `toolbarRef` to the toolbar div and a `fitOptions` callback. Changed the refit condition from `previous !== current` to `canvasWidth < previous.width || canvasHeight < previous.height` so a growing map (panel closing) no longer refits.
- **`agentLinks.ts`** (i18n): Added three chip label keys (`agentLinks.chip.needsYou`, `agentLinks.chip.running`, `agentLinks.chip.news`) with count interpolation; removed `agentLinks.quiet` and `agentLinks.overview`.
- **`AgentLinksPage.test.tsx`**: Updated COL-19 to assert chips presence (`agent-overview-chips`) and no `complementary` landmark when nothing is selected; updated COL-21 to open chips popover, assert contents, then select an agent and test the fold button.
- **`agent-links.spec.ts`** (e2e): Updated ROOM-16 home-screen test and the overview side-panel group to reflect the chip/popover interaction pattern.
- **`docs/requirements.md`**: Updated COL-19 and COL-21 wording to match the chip-based design.

## Decisions

Rationale sourced from `.tmp/plan-1067-overview-summary-chips.md` §3.2.

| Option | Trade-off | Verdict |
|---|---|---|
| Keep panel, default-collapsed | Minimal change, but reopening still shows duplicate info; mobile bottom sheet problem remains | Rejected |
| Remove panel entirely (no summary) | Simplest, but loses the "needs you" shortcut and running-agents list | Rejected |
| **Chips + popover (chosen)** | Preserves information, occupies one line of space | **Adopted** |
| Introduce Radix Popover | Better a11y primitives, but adds a dependency; repo already uses a manual popover pattern consistently | Rejected |

**What tipped the scale**: The summary content is largely redundant with the sidebar and circle badges. A permanent 320px panel (or 55% mobile sheet) is a high space cost for information already visible elsewhere. Showing only the counts as chips preserves the "something needs attention" signal at negligible cost.

**Assumptions to revisit**: (1) All counts being zero means nothing worth showing — if a "quiet" affordance is later desired, the `if (!sections.length) return null` guard needs revisiting. (2) The fold/collapse saved state (COL-21) is intentionally left only on the selection details panel; if a persistent chip-panel toggle is later wanted, a new persistence key is needed. (3) `fitView` top padding reads the toolbar's rendered height synchronously via `offsetHeight` — if the toolbar becomes lazy-rendered, padding may undercount on first fit.

## Result

- With nothing selected the map fills the full width; on mobile there is no bottom sheet.
- Chips appear at the top-left only when their count is > 0; a fully quiet overview shows no UI element.
- Clicking a chip opens a popover list; Escape or clicking outside closes it; only one popover is open at a time.
- The details-panel fold button is hidden until a link or agent is selected (COL-21).
- Closing the details panel no longer triggers a viewport refit; `fitView` respects multi-row toolbar height.
- Unit tests (COL-19, COL-21) and e2e tests updated.
