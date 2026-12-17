# Release Anygarden 0.32.0

## Situation

PR #1089 added administrator run history, delegation details and links to room
approvals. Operators can now find the original conversation from a run and
check how an approval request was resolved.

## Task

Prepare a minor release for the new agent workspace features.

## Action

Update the Anygarden package version and the workspace lock together.
Keep the application changes in #1089.

## Result

The release tag is `anygarden-v0.32.0`. The release workflow tests the frontend
and browser flows before building the wheel and source archive for GitHub
Releases and PyPI. Running nodes require a separate update.
