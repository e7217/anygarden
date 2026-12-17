# Agent navigation, conversations and workspace

## Situation

The agent graph grew into long columns around busy agents. Settings and file
management required context switches that could interrupt editing.

## Task

Keep the existing conversation and delegation flow, make related agents easier
to find and provide one place to manage an agent's files.

## Action

- Added compact controls, preview fixtures and design review guidance.
- Connected the radial map and member list to conversations and individual
  settings. Filter project rooms within the caller's existing read scope.
- Kept the thread as the place to inspect delegation and follow-up messages.
- Displayed instructions, skills and runtime files in one explorer. Preserved
  the instruction history API, work-file checks and machine permissions.
  Kept unsaved edits in tab memory per agent and path.

## Result

The frontend build, 1,434 unit tests, 32 design combinations and eight
focused browser tests passed. The browser tests use sample API responses.
The [implementation plan](../docs/plans/2026-12-17-agent-workspace-v2.md)
includes screen captures, verification notes and the remaining work on run history.
