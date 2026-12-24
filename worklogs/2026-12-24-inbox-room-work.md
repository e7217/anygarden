# The inbox lists room work and shows one count everywhere

## Situation

The inbox knew only project-execution work. A task created in a room, the
question its agent asked, and an agent's request for approval never reached
it, so it could say "0" while an agent was waiting (#1097). The number beside
"Inbox" was computed on some screens only, and the overview's "needs my
attention" chip counted something else.

## Task

List that work for the rooms a person takes part in, let them decide there,
and show the same number on every screen. No migration.

## Action

- Items: `room_inbox.py` adds room tasks, questions and workspace approval
  requests to the inbox. Only rooms the person is seated in count: an admin's
  global access does not pull in other people's direct chats. Finished work
  stays for 7 days, at most 50 tasks.
- Questions: listed while a reply in the thread would still answer them. The
  button opens that thread.
- Approvals: named in the reader's language ("Archive room: #weekly")
  instead of raw parameters, and approved or rejected in the inbox. Someone
  who may not start a goal can still reject it.
- Count: `GET /api/v1/inbox/count` walks the same rows as the list. The
  sidebar reads it itself, so chat shows it too, and it refreshes after every
  decision, including one that failed because someone else was first.
- Archive approval: the outcome held a datetime that could not be stored as
  JSON. The room was archived, but the reply was HTTP 500 and the request
  stayed "running". This was already broken on `main`; clicking through the
  new screen found it.

An independent review found no access leak. It did find that the count was
untested for project executions, stale after a failed decision and costly
with many finished tasks, that an alert opened the task instead of the
question, and that an archived room's name reached people who could not open
it. All are fixed, with tests except for the cost.

## Result

On an isolated node with a stand-in engine, one question and two approval
requests showed as 3 in the chat sidebar, on the overview and in the inbox,
and as 0 once handled. Answering the question resumed its task. Creating a
routine, archiving a room and removing a member all completed from the inbox.
That check came before the review fixes, which only the automated tests cover.

All suites pass: 4,912 server tests (2 skipped), 1,469 frontend unit tests and
170 browser tests, plus the type check, production build and design checks. In
a one-off run, the list and the count were compared after each of 532 steps of
the project-execution tests and always agreed.

Known limits: a request to hire an agent can be approved by an admin only. If
no admin takes part in that room, it is in nobody's "waiting for me" and shows
only as a badge on the overview. A failed room task is listed but not counted,
because there is nothing to press for it.
