# Create an agent on one screen and land in its conversation

## Situation

On a computer with a signed-in Codex, a name is all a new agent needs. The
dialog still asked for it over three steps, with up to eight fields and
seven standing notes, and then opened agent settings. In the 2026-12-22
screen review a new admin clicked eight times before the conversation was
open, and the empty conversation gave no hint of what to ask.

## Task

Make a name enough, end in the conversation, and keep every setting
reachable. Show something extra only when the person has to act (#1099).

## Action

- Dialog: one screen with the name, a summary line of the values that will
  be used ("Codex · Default model · This computer · Standard permission")
  and a "Change" button for the rest. Pi's provider and model, a Codex
  sign-in, a choice between computers and the trusted-permission warning
  show without opening the details.
- After creating: the server returns `dm_room_id`, the creator's 1:1 room
  with the new agent. The app opens it, or stays in the open room the agent
  joined. Settings opens only when a key was not stored or no 1:1 room
  exists.
- First screen: an admin without agents sees only "Create agent"; with one
  agent, messaging it comes first. An empty 1:1 conversation offers three
  examples that fill the composer and never send.

An independent review found nine defects, all fixed. The ones that mattered
most: closing the dialog after a failed key storage abandoned the agent and
invited a second one; "message" made another conversation when the list had
not loaded; switching computers cleared a Pi setup; a failed machine request
read as "no engine installed"; and the room the dialog was opened from was
dropped while rooms were loading. Testing the fixes on a phone-sized screen
showed one more: with the composer focused, pressing an example folded the
composer and moved the button away before the click landed.

## Result

On a fresh isolated node with a stand-in engine:

| Check | Before | After |
|---|---|---|
| Clicks from the first screen to an open conversation | 8 | 2 |
| Screens in the creation dialog | 3 | 1 |
| Fields shown for a working Codex setup | up to 8 | 1 |

All suites pass: 4,893 server tests (2 skipped), 1,486 frontend unit tests
and 175 browser tests, plus the type check, production build and design
checks. One browser test of the machines page needed an update after the
full run, because the engine field now sits behind "Change".

Known limits: no real engine was used, and a signed-out Codex and a failed
key storage were covered by automated tests only. If the room list fails
while a room page is opening, retrying from the dialog reloads the page and
closes the dialog. One earlier full server run stopped making progress in
one worker under heavy load; the last test it recorded was in
`test_ws_handler.py`, which passes on its own, and the next full run
finished in three minutes. The cause is unknown.
