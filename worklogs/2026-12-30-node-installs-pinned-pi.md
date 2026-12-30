# Integrated nodes install the pinned Pi (#1111)

## Situation

The release gate asks for a real Pi agent to answer before a tag. On a node
upgraded from 0.32.0, with only Pi 0.85.1 installed, it did not: the daemon
code that installs the pinned version runs in `MachineDaemon.run()`, and an
integrated node never calls that method.

## Task

Make `anygarden start` install a newly pinned Pi by itself, without delaying
the web UI and without an unexpected npm install on nodes that never used Pi.

## Action

- `ensure_managed_pi` also runs when an earlier managed version is present.
  Before, a machine whose Pi came only from the managed install had no global
  `pi` and was skipped, for machine daemons too.
- `LocalExecutionBackend` starts the install in the background. When an earlier
  managed Pi exists, it registers (which starts the agents) once the install has
  finished, or after 60 seconds at the latest.
- The install uses the daemon's rescan slot, so a rescan from the web UI during
  the install does not start a second npm run.
- The runbook describes the upgrade.

## Result

- With the built wheel and real engines: a healthy node was stopped, only Pi
  0.85.1 was left installed, and the node was started again. The web UI was up
  in about 2 seconds, Pi 1.12.0 was installed in 3.3 seconds, and the Pi agent
  answered. The same check failed before the change.
- Backend suite: 4,921 passed, 2 skipped.
- If the install fails or takes longer than 60 seconds, Pi agents exhaust their
  restarts and have to be started again after Pi is installed.
- Found on the way, not changed here: when an agent uses up its restarts, the
  machine records it as stopped but does not tell the server. The web UI keeps
  showing it as running until someone stops and starts it.
