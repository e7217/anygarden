# Report agents that used up their restarts (#1114)

## Situation

The 0.33.0 release check left a Pi agent that could not start. Its machine gave
up after four crashes, but the web UI kept showing it as running with no
reason, and the server kept asking for the same start. Main CI also failed once
on `test_manual_run_twice_same_minute_is_idempotent`.

## Task

Show the agent as it is, with the reason, and make the test independent of the
wall clock.

## Action

- The machine tells the server when the restarts are used up, for every restart
  policy. The reason includes the last line the process printed. The frame and
  its server handler (#907) already existed; only the legacy
  `restart_anywhere` policy used them.
- When the server still asks for a start the machine gave up on, the machine
  tells it again. This covers a lost notice and agents already stuck.
- The machine's next report no longer erases the reason.
- The goal test holds the clock. The key is per minute, and in the failed run
  the minute turned between its two calls.

## Result

- Real node, Pi removed: 0.33.0 kept showing the agent as running. The fixed
  build corrected that same agent at start. When a running agent's process was
  killed with Pi missing, it was shown as stopped with "managed Pi install is
  missing" within a second. Starting it after Pi was back worked.
- Backend suite: 4,923 passed, 2 skipped.
- A server older than 0.23.0 still moves an agent to another machine when it
  receives this frame.
