# Anygarden UI review · 2026-12-21

Base `3136735` · branch `feat/workspace-ui-polish` · stop at green PR for design review.

## Evidence and decisions

- [x] Trace the shell, all routes in App.tsx, shared controls, tokens and preview. Keep the radial layout, panel resizing, room and approval permissions, existing drafts, and the modal/direct link distinction from [the workspace plan](2026-12-17-agent-workspace-v2.md).
- [x] Inspect real routes in Chromium. Use the local SQLite approval harness for administration, topology, runs and inbox. Use controlled REST/WS responses for the populated map, conversation, settings, guest, machines and inbox. Keep these two data sources separate. No production data. Check login, registration availability, invite, guest, missing route and dev federation preview as well. Redirect aliases share their destination.
- [x] Compare [nine renders](../research/workspace-2026/directions.png). In each row the same 1440 × 900 viewport and sample responses are used. To reproduce the styling, inject [studies.css](../research/workspace-2026/studies.css) into the base application and set html.dataset.study to A, B or C. The sheets are design experiments, excluded from the shipped app.
- A uses a 208px rail and 40px list rhythm. Fits the most records but stripes compete with selection and the narrow rail shortens project names.
- B uses neutral paper, quiet groups and a teal selection. Keep its light navigation, distinguish sections by spacing, preserve current saved widths. Use more compact fine-pointer rows where a single line fits.
- C pairs a dark sidebar and wide spacing. Strong separation, but steals attention from the chat, loses rows and competes with agent activity. Retain a clear dark theme throughout instead.

### Reference decisions

| Evidence | Keep | Leave out |
| --- | --- | --- |
| [Linear inbox](https://linear.app/docs/inbox) | Group actionable updates, prioritize subject and quiet the time | Another priority queue alongside My actions |
| [Vercel table](https://vercel.com/geist/table) and [fields](https://vercel.com/geist/input) | Align comparable values and field accessories | Converting variable-length conversations into rows |
| [Raycast actions](https://manual.raycast.com/action-panel) | Actions near the selection, keyboard exit | Hiding the primary action behind a shortcut |
| [Supabase](https://supabase.com/docs/guides/deployment/branching/dashboard) | Persistent scope near the working view | Repeating project context in every heading |
| [Resend](https://resend.com/docs/dashboard/emails/manage-emails) | Filters adjacent to delivery records | Equating a decision with successful delivery |
| [Cursor 2.0](https://cursor.com/changelog/2-0) | Keep agents and work available beside the current task | A permanent extra column per agent |
| [Obsidian](https://obsidian.md/help/plugins/graph) | Legible nodes and local connections | Continuous repositioning of saved nodes |
| [shadcn Field](https://ui.shadcn.com/docs/components/radix/field) | Associate labels, hints and errors. Separate only major groups | A rule between every pair of fields |

### Baseline triage

| Priority | Surface and impact | Action |
| --- | --- | --- |
| High | Inbox at 1440 × 900, launcher obscures the last update. Narrow screens lose working width. | Keep records and their controls clear of the overlay, verify at 375 and 768. |
| High | On selected map nodes the floating summary and rail repeat identity. Heavy grid, controls and glow compete with the live route. | Quiet the field and duplicated metadata, retain alert links, activity and keyboard paths. |
| Medium | Sidebar and chat use different header heights. Project names lack the visual anchor used by adjacent destinations. | Align the shell, distinguish projects, retain the split and collapsed modes. |
| Medium | Inbox, runs and directory compete for attention with strong filter borders and saturated labels. | Single-line density, secondary metadata, aligned search and focus. |
| Medium | Chat and thread use teal across headers, summaries, controls and messages. | Reserve emphasis for action and selection. Keep the existing column, input and context. |
| Medium | Settings, workspace, machine and admin screens interleave dashed boxes, dividers and form sections. | Reuse quiet fields, consistent grouping, restrained empty states and explicit error text. |
| Medium | Login and invite are anonymous forms with inconsistent title scales. | Reuse the shell identity and field rhythm, keep language and theme controls. |
| Low | New user, unavailable and stale-data paths need separate review. | Recheck first use, loading, offline, long labels, errors and empty content. |

### Delivery log

The entries below record successive checkpoints. The latest results and remaining review gates are at the end.

- [x] Shared primitives. Neutral surfaces, separate message tint, field and button edges, control radius and timing, brand mark, sticky table rhythm. Desktop minima 44 / 52 / 48 for inbox / members / runs. Touch unchanged. First preview check passed five widths × two themes × two languages × two pointers. Next verify actual route geometry and content.

- [x] First implementation and visual pass. Rendered the main flows in Chromium with a compiled product bundle and compared sample routes with a local server. App shell, chat, graph toolbar, rail grouping, list rhythm, inbox footer clearance, machine, admin, authentication and file controls share the revised tokens. Build and 1,444 unit tests passed. Initial browser pass 168/169. Collapsed sidebar control shifts down 2px. At 375px the launcher still covers member settings and execution metadata. The inbox footer has enough room but the launcher is too close to the bottom. Review two will address launcher placement, sidebar restoration, table focus and keyboard access.

- [x] Second pass and follow-up. Restored the same header for collapsed and expanded navigation. Moved the phone launcher into the header on PageShell and welcome routes, preserving a single button and the mounted panel across resizes. At overview zoom kept the 124px layout box, compensated the label scale and limited long labels to one line. Compared 375px paths, populated desktop, dark conversation and a 50-person hub. Selected details retain full names.
- [x] New account and failure review. Exercised sign-in to empty workspace and project creation dialog. Inbox HTTP 503 previously declared an empty result and zero records. Added retry and explicit stale-list feedback, and suppressed false empty and missing-link notices. Checked 1,447 unit tests and 40 component preview configurations. Remaining steps are final browser verification, evidence and CI.

### Final verification

- [x] [34 before/after pairs](../research/workspace-2026/README.md) cover the main routes, compact layouts, settings overlays, approval, administration, onboarding and recovery. Open [compare.html](../research/workspace-2026/compare.html) locally for a fixed-position toggle. Verified decoding, crop position and overflow for every pair in all three modes at 375px and 1440px.
- [x] Rechecked populated and empty workspaces, long labels, a 50-agent hub, pending and completed delegation, approval detail and failed loading. Reviewed focus return, keyboard activation, reduced motion, phone interaction and opening the first project dialog. The list footer now clears the launcher and the phone header owns one accessible launcher.
- [x] Chromium layout sweep with reduced motion across 375, 768, 1024, 1440 and 1920px, light and dark, Korean and English, mouse and touch. 520 checks across sign-in, map, selection, modal, directory, inbox, runs, machines, skills, MCP templates, users, invitation and missing route. Other views use targeted coverage. Responsive emulation and fixture conversations do not establish physical device or live provider behavior.
- [x] Frontend production build, 1,447 unit tests, 40 design preview combinations and 170 Playwright tests passed. Coverage includes search and return from settings, delegation through final reply, approvals and results, file edits across selections and opening conversations from a selection. Updated the design preview and refreshed local design sync outputs.
- [x] Cluster regression suite from `packages/cluster` with `uv run pytest -q -n logical` passed 4,856 tests with 2 skips and 99 warnings. An earlier concurrent run had one SQLite foreign-key failure in the guest websocket send test. All ten tests in that file and the independent full rerun passed. No backend changes.
- [x] [First review CI](https://github.com/e7217/anygarden/actions/runs/50747303679) passed for `057b68d`. Continue in the [settings and navigation review](2026-12-21-settings-navigation.md). Hold merge, release and deployment pending final design review.
