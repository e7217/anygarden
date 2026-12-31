# Release Anygarden 0.33.0

## Situation

Fourteen changes are on main since 0.32.0. They make the workspace simpler to
start and use, show failed work as failed, and move the pinned Pi to 1.12.0.

## Task

Prepare a minor release and check that a 0.32.0 node can be updated to it.

## Action

Update the Anygarden package version and the workspace lock together.
Application code is unchanged in this commit.

The real-engine check before the tag found that an integrated node did not
install the newly pinned Pi, so its Pi agents stopped answering after an
upgrade. #1112 fixed it before this version bump.

## Result

- A node running 0.32.0 from PyPI, with a Codex agent and a Pi 0.85.1 agent
  that both answered, was stopped and started again with the built 0.33.0 wheel
  on the same data. It installed Pi 1.12.0 by itself, and both agents answered.
- There are no database migrations since 0.32.0.
- The release tag is `anygarden-v0.33.0`. Running nodes are updated separately.
