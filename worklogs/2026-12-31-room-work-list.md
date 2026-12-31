# Simplify the room screen around one work list

## Situation

The room screen kept a right panel open with separate sections for tasks,
files, routines and goals, and an eleven-entry room menu. The maintainer, who
mostly works alone, found it crowded and asked for fewer clicks, less text and
a conversation that is not interrupted.

## Task

Show the conversation first and bring work, files and people up only when
asked for, without removing anything people could do before.

## Action

- Replace the four panel sections with one list behind a header button that
  carries the number of unfinished tasks and a dot for waiting questions,
  approvals and goal confirmations. Goals nest their tasks, routines sit below
  a divider and keep their runs in their own detail. Details open in place of
  the list; the list stays mounted so unsent answers survive.
- Expose `campaign_id` on tasks so the list can group them.
- Merge the shared-files and artifact dialogs, move agent management and
  invitations to the participants list, and cut the room menu.
- Gather message actions behind one button on touch screens and show a task's
  state beside its reply count.
- Offer adding an agent in an empty room. Record the request behind a failed
  answer as `retry_message_id`, set only by the server, so its author can send
  it again.
- Unfold the open room's project in the sidebar once per visit.
- Take the in-progress mark from lucide's `loader-circle`; the previous
  `contrast` icon stands for display contrast.

- Fix what an independent review found: the first task's text was lost when a
  request failed or the list reloaded, routine rows kept an old failure and an
  old next time, quiet runs were missing from a routine, the auto-assign result
  vanished at once, Tab stopped at the last control of a detail in a drawer,
  and cards had no way to start a thread on touch.

- Keep a room that was just opened at its newest message while names, work
  traces and task marks load. Comparing screens with 0.33.0 showed it stopping
  up to 73px short.

## Result

The menu has six entries on a desktop and seven on a phone when working alone.
Desktop, tablet, phone and dark screens were checked on an isolated server
with a fake engine. The panel no longer shows tasks and files at the same
time, and routines and goals still start from a form or a slash command; the
follow-up lets people ask for them in the conversation.
