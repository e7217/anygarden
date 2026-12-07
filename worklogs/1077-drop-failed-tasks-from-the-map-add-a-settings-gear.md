# feat(agent-links): drop failed tasks from the map, add a settings gear (#1077)

- Commit: `ec643e0` (ec643e0b13acd4ff37255c2e180ea74cf36db154)
- Author: Changyong Um
- Date: 2026-12-07T10:50:19+09:00
- PR: #1077

## Situation

The agent overview map displayed failed tasks as badge detail lines inside each agent's hover card, using the task's title — the person's own words — as the text. Those entries remained until the task was requeued, so the card could accumulate stale lines and the problem badge (!) never cleared on its own. At the same time, admins had no quick way to open an agent's settings from the map; they had to navigate to the sidebar separately.

## Task

- Remove failed tasks from the alert map entirely; the problem badge should derive only from a room's last failed turn, which self-clears when a later turn completes.
- Keep failed tasks visible in the task list so they are not lost.
- Add a settings gear (⚙) to the top-left of each agent's circle, visible only on hover / selection / focus, only for admins.
- The gear must not interfere with selecting or dragging the agent node; on touch, its hit target must extend outward (44 px minimum) so a tap on the circle still selects the agent.

## Action

- **`packages/cluster/anygarden/orchestration/agent_alerts.py`**: Removed the `failed_tasks` SQL query and the corresponding `failed_tasks` / `failed_tasks_count` fields from `_empty()` and from the per-alert post-processing loop. Updated the module docstring to explain why failed tasks are excluded (`agent_alerts.py:40-50`).
- **`packages/cluster/frontend/src/lib/agentLinks.ts`**: Removed `failed_tasks` and `failed_tasks_count` from the `AgentAlerts` type; the type now only carries `failed_rooms`.
- **`packages/cluster/frontend/src/lib/agentLinks.test.ts`**: Updated fixtures to match the narrowed type.
- **`packages/cluster/frontend/src/hooks/useAgentAlerts.test.ts`**: Removed `failed_tasks` from the hook's mock alert shape.
- **`packages/cluster/frontend/src/components/agent-links/AgentLinksCanvas.tsx`**:
  - Added `onOpenSettings?: (agentId: string) => void` and `settingsLabel: string` to `Props` and `AgentNodeData`.
  - Rendered a `<button class="agent-link-settings nodrag nopan">` with a `Settings` icon inside `LinkAgentNode` when `data.onOpenSettings` is present; `stopPropagation` prevents node selection (`AgentLinksCanvas.tsx:224-225`).
  - Removed the two `alertLinesFor` lines that iterated `failed_tasks` (`AgentLinksCanvas.tsx:233-234`).
  - Threaded `onOpenSettings` through `CanvasInner` → node data → effect deps (`AgentLinksCanvas.tsx:206-257`).
- **`packages/cluster/frontend/src/components/agent-links/agentLinks.css`**: Added `.agent-link-settings` rules — absolute position at top-left corner (14.6% offset matches the circle geometry), opacity-0 / pointer-events-none by default; opacity-1 / pointer-events-auto on `:hover`, `.is-selected`, `:focus-visible`. Added a `::after` pseudo-element on `pointer: coarse` media that grows the hit area 44 px outward to the upper-left (`agentLinks.css:270-295`).
- **`packages/cluster/frontend/src/pages/AgentLinksPage.tsx`**: Wired `onOpenSettings` to dispatch the existing `agent-action` event that the sidebar already handles for its own settings dialog.
- **`packages/cluster/frontend/src/pages/AgentLinksPage.test.tsx`**: Added tests for the gear rendering, the settings dialog opening, and the non-admin case.
- **`packages/cluster/frontend/src/i18n/catalogs/agentLinks.ts`**: Added `agentLinks.agentSettings` i18n key (`"{name} 설정"` / `"Settings for {name}"`).
- **`packages/cluster/frontend/e2e/agent-links.spec.ts`**: Updated `[COL-20]` fixture to drop `failed_tasks`; added three `[COL-23]` e2e tests covering admin gear click, touch target size, and non-admin absence; fixed the fit-to-screen control selector to exclude per-node buttons (`agent-links.spec.ts:97-173, 184`).
- **`packages/cluster/tests/test_agent_alerts.py`**: Removed assertions for `failed_tasks` and `failed_tasks_count`; added a comment that failed tasks are intentionally absent from alerts.
- **`docs/agent-links.md`** / **`docs/requirements.md`**: Updated spec lines for COL-20 (problem badge definition narrowed to last failed turn) and added COL-23 (settings gear).

## Decisions

- **Failed tasks removed from the map, not just the badge**: The core issue was that task titles — arbitrary user text — appeared verbatim in the map card and accumulated over time with no automatic clearance. Keeping them in the card but hiding them from the badge was rejected because the card would still grow stale. Removing them entirely from `agent_alerts` is clean and consistent with the principle that `agent_alerts` reflects *current* actionable state, not history. The task list already shows failed tasks; there is no information loss.
- **Top-left for the gear**: The four quadrants of an agent's circle are occupied — top-right by the alert badge, bottom-right by the queued count, left and right edges by connection ports. Top-left is the only consistently free spot. This matches the commit body's rationale ("the one spot the badge, queue and ports leave free").
- **Re-use existing `agent-action` event**: The sidebar already responds to an `agent-action` event to open the settings dialog from the chat sender's menu. Dispatching the same event from the gear avoids duplicating the dialog-open logic and keeps the settings dialog's lifecycle management in one place.
- **Touch hit-area grows outward**: Growing the pseudo-element toward upper-left (away from the circle's center) means a tap anywhere on the circle body still selects the agent rather than triggering the gear. Growing inward would have intercepted circle taps.
- **`nodrag nopan` on the button**: Without these React Flow classes, a pointer-down on the gear would start a node drag or canvas pan before the click fired. Adding them stops that propagation at the React Flow level.

## Result

- The problem badge on an agent's circle now clears as soon as a later turn in the affected room succeeds; failed tasks no longer pollute the badge or the card.
- Admin users see a gear button at the top-left of each agent's circle on hover/selection/focus; clicking it opens the agent's settings dialog without selecting the node.
- Non-admin users see no gear.
- Touch users get a 44 px outward hit area on the gear; a tap on the circle still picks the agent.
- 13 files changed, 158 insertions, 47 deletions.
- Three new e2e tests cover COL-23; COL-20 test updated to match the new alert shape.
