# One Inbox for work, questions and approvals

## Situation

The sidebar exposed the same page twice. Tasks applied a type filter to
Inbox. A three-line summary occupied 101px and expanding it moved other
items down the page.

## Task

Keep existing item links and task results accessible while making requests
and decisions easier to scan. Preserve access checks and unfinished replies.

## Action

Move Tasks into the Inbox tabs and retain its URL. Use a shared DataTable
with a sticky header and a shared DetailPanel. On narrow screens the panel
replaces the list. Group actions by whether the viewer can respond, with
pending requests ahead of informational items. Reuse the existing inbox
data on Map and Inbox for the sidebar count without fetching every project
on every chat page.

Use the existing request and approval controls. Keep drafts in memory for
each request and input version while the viewer retains permission. Lock a
pending submission across row changes. Recheck server data after permission
or version conflicts and distinguish approval from subsequent delivery.

## Result

The [product screenshots](../docs/plans/2026-12-17-agent-workspace-v2.md)
use a local production bundle with sample responses. At 1440 × 900 the
table fits 15 full rows with the detail panel open. The previous list fit
six. In 64 list and detail checks across two languages, themes, pointer
types and four widths, the controls fit and measured at least 44px high
on touch devices.

The production and design component builds passed. The preview passed 32
combinations. Vitest passed 1,444 tests and Playwright passed 165. After
adjusting tablet tab spacing, all seven Inbox browser cases passed, including
two additional language and pointer combinations. Three server tests
covered task identity, question visibility and artifact access. Decisions
and transmissions used fixtures, with no external delivery.
