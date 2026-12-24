# Status, titles and schedules say what happened

## Situation

A screen review on 2026-12-22 found places that contradicted the record. A
run that ended with a failure notice was stored as `completed`, so the
"failed" filter never found it. Run and task titles showed raw mention
tokens such as `<@user:…>` (#961). A search result opened the room but not
the message. A new routine set to 9:00 ran at 9:00 UTC, which is 18:00 in
Seoul. An idle agent could look busy with a request another agent had
already finished.

## Task

Make these views match what happened, without a migration and without
moving the run time of any existing routine.

## Action

- Runs: a reply marked `failed`, `timeout`, `retry_exhausted` or `rejected`
  now ends its turn as `failed` with that reason. The notice is still posted
  once, and the turn is never run again. A lifecycle frame that arrives
  later cannot change the reason. `rejected` (the agent was busy) stays out
  of the overview's problem badge.
- Titles: mention tokens become names when a title is read, for the person
  reading it. Rooms they cannot open stay unnamed. Project executions keep
  the written objective for the change form and return a separate
  `display_objective` to show.
- Search: results carry the room and author names and open the message,
  including replies inside a thread.
- Routines: new cron routines store the browser's time zone. One proposed by
  an agent uses the requester's known zone, or UTC when none is known. Every
  schedule is shown with its zone, and an old routine changes only when its
  owner presses "use my time zone" and saves.
- Activity: a request that only holds another agent's stale completion is
  no longer listed as a running turn.

An independent review found three gaps, each fixed with a regression test:
project executions still showed tokens, a rejected turn that had asked peers
was reopened as completed by its own notice, and a single routine for another
place could set the zone of the next proposal.

## Result

On an isolated node with a stand-in engine and a browser set to Seoul:

| Check | Before | After |
|---|---|---|
| Failed run found by the "failed" filter | 0 of 1 | 1 of 1 |
| Run titles showing an internal ID | 5 of 6 | 0 of 4 |
| Run time of a new "9:00" routine, Seoul time | 18:00 | 09:00 |

That check came before the three review fixes, which only the automated
tests cover. All suites pass with them: 4,892 server tests (2 skipped), 1,457
frontend unit tests and 169 browser tests, plus the type check, production
build and design checks. No real engine was used.

Known limits: failures stored as `completed` before this change stay as they
are, so the failure rate rises from here on. Run history search still matches
the stored text, not the names shown.
