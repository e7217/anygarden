# feat(agent-links): gather unlinked agents in a box under the map (#1065)

- Commit: `66c20b7` (66c20b761b45a6c62ef497eb1153d6186d657d99)
- Author: Changyong Um
- Date: 2026-12-03T14:56:08+09:00
- PR: #1065

## Situation

The agent-links map lays out all agents with dagre's left-to-right rank algorithm. Agents with no links in either direction had no edges and dagre stacked them all in rank 0 (the leftmost column), stretching the graph vertically. When a user pressed "Fit to screen", the entire viewport zoomed down to accommodate that extra column, making the actually-linked graph tiny and hard to read.

## Task

- Keep dagre for agents that participate in at least one link.
- Place agents with no links at all in a grid below the linked graph instead of in dagre's first column.
- Draw a visual "No links · N" box around the unlinked agents so users can see they are grouped — but the box must not block clicks, drags, or new-link drags.
- An agent that acquires a link must leave the box immediately (no manual action required).
- User-dragged positions must survive until the next Auto-arrange.
- Requirement COL-22 must be covered by both vitest and e2e tests.

## Action

**`packages/cluster/frontend/src/lib/agentLinks.ts`**
- Extracted `outgoingCounts()` (pure function, was inlined in the canvas component).
- Added `unlinkedAgentIds()`: returns the set of agent IDs with no link in either direction among the listed agents; a link to an agent not in the roster is ignored.
- Rewrote `layoutAgentPositions()` (replaces the inline `layoutPositions` in the canvas): runs dagre only over linked agents; places unlinked ones in a grid whose column count matches the linked graph's width, or falls back to `ceil(sqrt(n))` when all agents are unlinked.
- Added `unlinkedFrame()`: derives the bounding box of the unlinked agents from their current React-Flow node positions, inflated by padding and a label slot; returns `null` when there are no unlinked agents or when every agent is unlinked (box only drawn when there's something to contrast against).

**`packages/cluster/frontend/src/components/agent-links/AgentLinksCanvas.tsx`**
- Removed the inline `layoutPositions` function and the `counts` computation; both now delegate to the new lib functions.
- Imported `ViewportPortal` from `@xyflow/react`.
- Added a `frame` memo (`unlinkedFrame(localNodes, unlinked)`) that recomputes whenever nodes move; rendered via `<ViewportPortal>` as an absolutely-positioned `<div>` with `pointer-events: none; z-index: -1` so it sits behind everything.

**`packages/cluster/frontend/src/components/agent-links/agentLinks.css`**
- Added `.agent-links-unlinked` (dashed border, surface background, pointer-events none, z-index -1) and `.agent-links-unlinked__label` (top-left caption, muted foreground).

**`packages/cluster/frontend/src/i18n/catalogs/agentLinks.ts`**
- Added `agentLinks.unlinkedGroup` → `'No links · {{count}}'` (EN) and `'연결 없음 · {{count}}'` (KO).

**`packages/cluster/frontend/src/lib/agentLinks.test.ts`**
- Added `describe('#1065 unlinked agents')` with four vitest cases covering: unlinked detection, grid placement (no overlaps, ≥3 columns), all-unlinked grid, and frame geometry.

**`packages/cluster/frontend/e2e/agent-links.spec.ts`**
- Added `[COL-22]` Playwright test: verifies the box appears with the right label, that the unlinked agent is visually inside it and linked agents are above it, and that drag-to-link removes the box.

**`docs/requirements.md`**
- Added COL-22 row to the requirements table.

## Decisions

**Dagre for linked, grid for unlinked — not two dagre graphs**
The simplest fix would have been a second dagre graph for the unlinked set, but dagre would again stack all of them in a single column (no edges → rank 0); dagre already lays out separate linked components on its own, so only the unlinked agents needed to leave it. A manual grid gives predictable, compact placement without fighting the layout algorithm.

**`ViewportPortal` for the box, not an SVG overlay or a React-Flow node**
Three options were weighed:
1. A React-Flow background node — it participates in the layout, requires special handling to stay behind everything, and selection/drag logic can accidentally hit it.
2. An SVG foreignObject overlay — coordinate transforms are fragile when the viewport pans/zooms.
3. `ViewportPortal` — renders HTML inside the React-Flow viewport transform, so the box moves and scales with the canvas automatically, and `pointer-events: none; z-index: -1` reliably prevents it from intercepting any interaction.

Option 3 was chosen; options 1 and 2 were explicitly rejected.

**Frame is derived from live node positions, not from layout positions**
Layout positions are the initial placement; users can drag agents. Using `localNodes` (the React-Flow node state) means the box always wraps the agents where they actually are, even after the user moves them. If we had used the computed layout positions, the box would drift away from dragged agents until the next Auto-arrange.

**Box is hidden when every agent is unlinked**
The box provides meaning by contrast: "these agents have no links *unlike those*." When the whole map is unlinked, there is nothing to contrast against and the label would just add noise. This assumption should be revisited if a "you have no links yet" empty-state guidance is added in the future.

## Result

- Agents without links are now placed in a grid below the linked graph in both initial layout and after Auto-arrange; fit-to-screen no longer wastes viewport space on a column of isolates.
- A dashed "No links · N" box appears behind the unlinked group when linked agents exist; it tracks agent positions through drags.
- An agent that acquires a link disappears from the box on the next render cycle.
- 4 new vitest unit tests and 1 new Playwright e2e test cover COL-22.
- `agentNodeBox` and `outgoingCounts` are now exported pure functions, making future layout changes testable in isolation.
