# test(agent-links): check the auto-fit before picking an agent (#1067)

- Commit: `834a4f4` (834a4f4b93a3fb4f045ad35a9329991a260f25c8)
- Author: Changyong Um
- Date: 2026-12-03T17:06:34+09:00
- PR: #1067

## Situation

The agent-links feature (#1067) changed the behaviour of picking an agent on desktop: instead of re-fitting the map to show the selected agent, the details panel now opens beside the map while the zoom stays put. This means other agents may legitimately sit behind the panel after a pick — a state that was previously treated as a test failure. The existing auto-fit assertion ran *after* the pick, so it was incorrectly flagging valid post-pick layouts on desktop.

## Task

- Refactor the auto-fit assertion so it runs *before* the pick on every viewport.
- Keep the assertion running *after* the pick only on phones (width < 1024), where the details sheet takes height and the map re-fits around every agent.
- Extract the repeated bounding-box check into a named helper `expectFitted()` to avoid duplication and make intent clear.

## Action

- `packages/cluster/frontend/e2e/agent-links.spec.ts`
  - Extracted the inline auto-fit / overlap check (lines ~675-688, removed) into `async function expectFitted()` declared inside the test closure.
  - `expectFitted()` checks: each `react-flow__node` card stays within the canvas bounds, and no card overlaps any floating control button (skipping buttons with no bounding box, e.g. the desktop-only panel fold button from #1042).
  - Added `await expectFitted()` immediately after `capture(...)` and before `hub.click()`, so the fit is verified on every width before a pick changes the view.
  - After the pick, replaced the removed inline check with `if (width < 1024) await expectFitted()` — only phones re-fit after the sheet opens.

## Decisions

- **Check before pick, not after (desktop)**: On desktop the new panel-beside-map layout intentionally leaves some agents obscured after a pick; checking fit after the pick would produce false failures. Checking before the pick is the correct contract for the auto-fit feature.
- **Keep phone check after pick**: On phones the bottom sheet causes a second auto-fit, so the post-pick check is still meaningful and was retained with a width guard (`< 1024`).
- **Extract to `expectFitted()`**: The check is now called in two places; a named function removes the duplication and makes the intent (`// Auto-fit must leave cards clear of the canvas's floating controls`) self-documenting. An inline repeat would require keeping the two copies in sync.
- **No change to assertion logic**: The bounds and overlap checks themselves are unchanged; only placement and structure changed.

## Result

The E2E test for agent-links now correctly validates the auto-fit at the right moment for each viewport. Desktop picks no longer trigger false failures caused by the new panel layout. Phone picks still verify the second auto-fit triggered by the bottom sheet. The refactoring reduces duplication from ~16 lines repeated twice to a single `expectFitted()` helper called in two places.
