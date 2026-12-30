# Workspace navigation and visual review

## Situation

The chat launcher covered inbox timestamps and phone actions. Selection,
message and status colors competed with each other. A failed inbox load
could be mistaken for an empty queue.

## Task

Make the agent workspace easier to scan and use on desktop and mobile while
preserving drafts, saved layouts, permission checks and existing workflows.

## Action

Compared three rendered directions, then applied shared field, surface,
type and density rules. Grouped graph tools, protected labels at low zoom
and aligned headers. Moved the phone launcher into available headers while
keeping the conversation mounted. Added retry and stale-data feedback.

## Result

The [review gallery](../docs/research/workspace-2026/README.md) includes
34 comparisons using fixtures and a local test server. The build, 1,447
unit tests, 170 browser tests, 40 preview configurations and 4,856 cluster
tests passed. Two cluster tests were skipped. The [verification log](../docs/plans/2026-12-21-workspace-polish.md)
records the scope and a transient failure on an earlier run.
