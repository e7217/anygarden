# chore(engines): move the pinned Pi to 1.12.0 (#1102)

- Commit: `f966ad9` (f966ad95b5e1ddfe66d31832688152f2d6ea4605)
- Author: Changyong Um
- Date: 2026-12-30T10:49:11+09:00
- Issue: #1102

## Situation

Pi was pinned to 0.85.1 (#688). A fresh install of that version had 10 packages
with known vulnerabilities, and the latest release was 1.12.0. The pin exists
because the adapter depends on Pi's event stream, flags and config files, so a
bump needs a review (EXE-10).

## Task

- Move the pin to 1.12.0 without changing what Pi agents can reach.
- Re-check the side-effect-free event lists against the new wire format.

## Action

- `agent/runtime/execution/pi.py`: bumped `ENGINE_VERSION` and
  `PI_SAFE_EVENTS_REVIEWED_FOR`; accepted `system` messages as side-effect free;
  classified `message_update` by its `assistantMessageEvent` type; added
  `--no-mcp` to the command.
- `machine/engines/managed.py`, `engines/catalog.py`: bumped the managed pin and
  the advertised supported version.
- `tests/agent/test_execution/test_pi_runtime.py`: changed the fake events to the
  real wire shapes and added tests for tool-call updates and `--no-mcp`. Other
  tests only changed the version string.
- `docs/runbook/room-execution-upgrade.md`, `CHANGELOG.md`: updated.

## Decisions

- **System messages are safe**: Pi 1.x sends one at the start of a session. The
  old list counted it as a side effect, so no timeout in a new session would
  have been retried.
- **Fix `message_update` too**: the wire record has no `message` field, in 0.85.1
  as well. The old check therefore marked every streamed reply as a side effect,
  although the test meant text and thinking to be safe. The fake events in that
  test had a field real Pi never sends.
- **`--no-mcp` for every Pi agent**: rooms drop `--no-extensions`, which leaves
  Pi's new built-in MCP on. With a server in the agent's `.pi/agent/mcp.json`,
  1.12.0 started it (also for a restricted agent) and added a `codemode` tool.
  0.85.1 had no MCP support, so turning it off keeps the behavior.
- **No model added to the catalog**: `glm-5.4` is listed by Pi but was not called
  live. It can still be typed as a custom model.

## Result

- Checked with the real 1.12.0 binary, the repo's adapters and local mock
  servers: standard and restricted rooms, the federation runtime, a self-tool
  call, resuming a session written by 0.85.1, an HTTP 400 and a length cutoff.
  After the change the MCP server is no longer started.
- `ensure_managed_pi` installed 1.12.0 into a scratch root, and `preflight`
  accepted an enrolled zai key entry.
- `tests/agent`, `tests/machine` and the engine tests: 1621 passed, 2 skipped.
- Not done: a call to a real model provider through Pi 1.12.0.
- The session scope includes the engine version, so each room starts a new Pi
  session after the update.
