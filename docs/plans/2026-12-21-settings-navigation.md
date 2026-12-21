# Settings and operational navigation · PR #1095

Baseline `057b68d` is the reviewed version of the workspace polish PR. The original comparison against main stays separate.

- [x] Trace who can use each action and capture the review baseline with a repeatable Korean fixture. Agents have seven configuration destinations. Tasks span multiple rooms and include administrative controls. Activity includes lifecycle events. Keep both available to administrators outside the settings list. Keep all signed-in users' existing link controls on Map and Members.
- [x] Separate profile, runtime and permissions. Keep manual file saves, auto-saved profile edits, explicit connection actions and destructive confirmation distinct. Make permission changes visible when designating a master.
- [x] Give both rails direct access to runtime, permissions, files, assigned work and activity. Keep filters, selection, scroll, saved layout and drafts. Preserve direct settings URLs.
- [x] Group the eight administrative destinations. Keep account, appearance and room-level options readable on narrow screens.
- [x] Inspect two rounds of rendered changes, check role boundaries and keyboard return, run regressions and attach paired screenshots.
- [ ] Push to the existing PR and verify CI. Leave merge and release for review.

First review. General and runtime no longer compete for space. The two-step master change explains what persists if designation fails. Moved link picker regression coverage to the shared rail. The first focused run passed 77 unit tests and six browser cases including the keyboard return to filtered members.

Second review. The same eight admin destinations now appear in four groups in the menu and sidebar. The account dialog groups appearance and security. The room menu places search, artifacts and activity first. The room editor keeps actions outside the scrolling body and folds usage details. An unavailable master or model lookup offers a retry. The profile view skips first-time connection and designation queries.

Final review. A floating launcher covered the model shortcut at 768px even though overflow checks passed. Docked it in the agent header at all widths. Rechecked phone and tablet activation and draft continuity. Captured the [14 paired views](../research/workspace-2026/navigation/README.md). The final Chromium sweep checked 14 states at five widths with both locales, themes and pointer types under reduced motion. No horizontal overflow was detected in the measured regions. Screenshots use sample REST and WebSocket responses.

Local verification passed the production build, 1,449 unit tests, 40 design combinations, 171 browser tests and 28 related server tests. Both 375px and 1440px passed every gallery entry in all three modes. The CI result belongs to the exact pushed revision in PR #1095.
