# Settings and operational navigation · PR #1095

Baseline `057b68d` is the reviewed version of the workspace polish PR. The original comparison against main stays separate.

- [x] Trace who can use each action and capture the review baseline with a repeatable Korean fixture. Agents have seven configuration destinations. Tasks span multiple rooms and include administrative controls. Activity includes lifecycle events. Keep both available to administrators outside the settings list. Keep all signed-in users' existing link controls on Map and Members.
- [x] Separate profile, runtime and permissions. Keep manual file saves, auto-saved profile edits, explicit connection actions and destructive confirmation distinct. Make permission changes visible when designating a master.
- [x] Give both rails direct access to runtime, permissions, files, assigned work and activity. Keep filters, selection, scroll, saved layout and drafts. Preserve direct settings URLs.
- [ ] Group the eight administrative destinations. Keep account, appearance and room-level options readable on narrow screens.
- [ ] Inspect two rounds of rendered changes, check role boundaries and keyboard return, run regressions and attach paired screenshots. Push to the existing PR and verify CI. Leave merge and release for review.

First review. General and runtime no longer compete for space. The two-step master change explains what persists if designation fails. Moved link picker regression coverage to the shared rail. The first focused run passed 77 unit tests and six browser cases including the keyboard return to filtered members.
