# feat(agent-links): drag the unlinked box to move its agents together (#1069)

- Commit: `962472d` (962472d00fb42267bfb26814cedeebac4045edc8)
- Author: Changyong Um
- Date: 2026-12-03T18:45:40+09:00
- PR: #1069

## Situation

The "No links" box introduced in #1065 had `pointer-events: none`, so it was purely a visual overlay. Any drag gesture that started on the box passed through to the React Flow pane and panned the map. As a result, unlinked agents could only be repositioned one at a time, and there was no affordance to move the entire group together. The user asked to drag the group as a whole (issue #1069); this change extends COL-22 accordingly.

## Task

- Make the unlinked-agents box intercept pointer events so that dragging it moves all agents inside by the same vector rather than panning the map.
- Keep individual agent-node drags and link creation working as before (nodes sit on top of the box, their pointer events are unaffected).
- Persist the new positions with the same `savePosition` path used by single-node drags.
- Ensure panning still works when the pointer starts outside the box.

## Action

- **`AgentLinksCanvas.tsx` (lines ~248–273, 343–346)**: Added a `groupDrag` ref that stores the pointer start coordinates, a `moved` flag, and a snapshot of each unlinked node's initial position. Three pointer-event handlers — `groupStart`, `groupMove`, `groupEnd` — implement capture-based dragging: on `pointerdown` the element captures the pointer; on `pointermove` each unlinked node's position is updated via `setLocalNodes` by converting screen-space delta into flow-space delta (dividing by `rf.getZoom()`); on `pointerup`/`pointercancel` `savePosition` is called for every node that moved. Added `nopan` class so d3-zoom skips panning when the gesture starts on the box.
- **`agentLinks.css` (lines ~122–133)**: Replaced `pointer-events: none` with `pointer-events: auto`, added `cursor: grab` / `:active { cursor: grabbing }`, and `touch-action: none` to prevent browser scroll-hijack.
- **`e2e/agent-links.spec.ts` (lines ~484–524)**: New `[COL-22]` test verifies that dragging a corner of the box moves only the unlinked agent by the expected screen distance, leaves the viewport transform and unrelated nodes unchanged, persists across reload, and that a drag outside the box still pans.
- **`docs/requirements.md`**: Updated COL-22 wording to describe the new drag-to-move-group behaviour and clarify that panning is replaced by group-move on the box.

## Decisions

Considered four approaches (from plan §3.2):

| Option | Why rejected |
|---|---|
| React Flow multi-select (Shift/box-select) + drag | Current selection model is single-item, coupled to the detail panel; adding multi-select was out of scope. |
| Make the box a React Flow group (parent) node | Already rejected in #1065: unlinking breaks parent–child coordinate transforms and requires extra cleanup. |
| Only the label strip as drag handle | Too narrow to discover; user intent when grabbing the box is clearly "move the group". |
| **Full-box pointer capture, manual delta math (chosen)** | Minimal code; reuses existing `savePosition` and `unlinkedFrame` machinery; only trade-off is losing panning on the box itself, which is acceptable and documented. |

The deciding factor: `savePosition` and `unlinkedFrame` already existed, so the implementation reduces to "compute delta, apply to snapshot positions, save on release". The assumption baked in is that the set of unlinked nodes is frozen at drag-start; any link change mid-drag is ignored — if live-link updates during drag become a requirement this decision should be revisited.

## Result

Dragging the empty area of the "No links" box now moves every unlinked agent by the same distance in flow coordinates. The box follows because it is re-derived from node positions each render. Positions are saved on release, persisting across page reloads. Agent circles above the box retain individual drag and link creation. Dragging outside the box still pans the map. One new e2e test covers the full scenario including persistence.
