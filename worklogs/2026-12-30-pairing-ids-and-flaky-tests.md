# Pairing IDs the CLI can read, and two steadier tests

## Situation

`anygarden pairing reject` failed when a request ID started with `-`, since
the CLI took it for an option. Two unrelated server tests also failed once
each in CI on 2026-12-30 and delayed merges.

## Task

Fix the command and remove the causes of both failures, not only the
symptoms (#1109).

## Action

- Pairing request IDs are now hex, which covers `approve` as well. A test
  that forces a leading dash failed before the change.
- The shared test configuration uses a SQLite file per test. In memory, every
  session shares one connection, so the rollback that ends a background read
  also drops another session's uncommitted rows. A small script reproduced
  the CI error that way, and the same steps pass on a file.
- The Pi timeout test allows two seconds for the fake engine's first event
  instead of 0.3. Under heavy CPU load it failed in two of three runs before
  and passed four of four after.

## Result

All 4,917 server tests pass (2 skipped) and the suite takes about as
long as before: 165 and 175 seconds in two runs, against 172.

Known limits: the guest test itself never failed locally, so its cause rests
on the matching error and timing. The Pi test still has a time limit and
could fail on a runner that stalls for seconds.
