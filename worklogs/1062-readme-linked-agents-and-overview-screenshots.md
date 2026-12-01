# docs(readme): describe linked agents and Overview with fresh screenshots (#1062)

- Commit: `5233f69`
- Author: Changyong Um
- Date: 2026-12-01
- Issue: #1062

## Situation

`docs/assets/room.png` was taken on 0.21.0 (#881); its footer still showed
`v0.21.0` and the old room header. Since then agents can ask linked agents from
any room (#1006) and the Overview map became the home screen (#1023), but none
of the three READMEs mentioned either.

## Task

- Retake the room screenshot on the release about to ship, and add one of the
  Overview map.
- Describe linked agents and Overview in the root, Korean and PyPI READMEs
  without growing them back into a manual.

## Action

- Started an isolated integrated node (`anygarden start --data-dir <scratch>`,
  0.30.0 checkout) with a demo account and real `codex-cli` agents.
- `room.png`: `@reviewer` was asked to check a retry and get a test from
  `tester`; reviewer asked tester over a link and posted the final answer.
- `overview.png`: added `lead` and `writer` with links `lead → reviewer`,
  `lead → writer`, then mentioned lead in `#release-notes` and captured the map
  while the `lead → reviewer` question was running.
- READMEs: two bullets (linked agents, Overview), a fourth usage step on drawing
  a link, the Overview image, and a link to `docs/agent-links.md`. The external
  control link now says it covers MCP clients too.

## Decisions

- **Real captures over stubs**, as in #881: both images show actual agent
  output. The reviewer's answer mentions that the engine sandbox could not start
  on this host, which is what really happened; it was left in.
- The usage example in the READMEs matches the message in the screenshot.

## Result

- `tests/test_cli_usability.py`: 8 passed. Linked docs exist.
- The raw image URLs resolve after merge to `main`; PyPI shows the new README
  from 0.30.0.
