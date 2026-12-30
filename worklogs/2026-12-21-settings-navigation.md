# Settings and operational navigation

## Situation

Profile edits, process status, master designation and operational logs competed for space in a ten-item settings menu. Switching between administrative pages required reopening a footer menu.

## Task

Continue PR #1095 from `057b68d`. Make the selected agent the starting point for daily work and preserve access checks, active views and drafts.

## Action

Kept seven configuration sections. Added direct actions to Map and Members, grouped the eight admin destinations, separated personal and room concerns, and clarified master designation and retry states. Moved master chat into the agent header after observing a covered shortcut on a tablet. Kept the launcher and draft outside the page switch.

## Result

The production build, 1,449 unit tests, design preview, 171 browser cases and 28 server tests passed. Chromium measured 560 combinations and the [comparison gallery](../docs/research/workspace-2026/navigation/README.md) includes 14 pairs. The browser fixtures simulate services. No live provider, release or deployment was involved. See [PR #1095](https://github.com/e7217/anygarden/pull/1095) for CI on the pushed commit.
