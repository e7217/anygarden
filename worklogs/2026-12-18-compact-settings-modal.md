# Agent settings in context

## Situation

Opening settings replaced the current map, member directory or chat. The
form also reserved an entire table row for each value, including short
read-only details.

## Task

Preserve the current selection, scroll position and drafts while editing an
agent. Make options and metadata easier to scan across settings screens.

## Action

Open the admin route in a resizable dialog over the mounted view. Keep the
standalone page for direct links and reloads. Refresh other mounted lists
after successful writes, including saves that finish after the dialog closes.

Use shared spacing for form fields, options and metadata. Keep touch target
sizes and separate groups with headings and space. Apply the same patterns to
personal, room, machine and administrative settings.

## Result

The [product captures](../docs/plans/2026-12-17-agent-workspace-v2.md) use
sample responses. At 1440 × 900 the example overview fits a 944 × 700 dialog.
The frontend build, 1,444 unit tests, 169 browser tests and 32 design preview
combinations passed. After a final machine detail alignment adjustment the
production build and nine related browser checks passed again.
