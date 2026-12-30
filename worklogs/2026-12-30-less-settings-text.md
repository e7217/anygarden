# Less explanatory text, and a real question before naming a master

## Situation

The 2026-12-22 screen review found settings, the map and the machines page
explaining defaults that already work. The one choice that carries risk was
explained too little: naming an agent the master raised it to full access by
default, and nothing said that every signed-in user can talk to it.

## Task

Remove copy nobody has to act on, keep warnings, and ask before naming a
master (#1105). Write the rule in `DESIGN.md` so other work follows it.

## Action

- Settings: removed the notes under the public description and the response
  limit. The Codex sign-in text now shows only when sign-in needs attention.
  A response limit outside 30 to 86,400 seconds is refused in the form.
- Master: the button always opens a confirmation that starts on Cancel. It
  says who can talk to the agent and what it can reach, then offers to raise
  its permissions or keep the current ones. The pre-ticked checkbox is gone.
- Map: the empty state is one line instead of a card. It sits below the
  tools with the saving and cycle notices, so wrapped tools never cover it.
- Machines: removed the section introductions. The full connection card
  shows only while a machine is offline.
- Phones: the ID and its copy button stay on one line.

## Result

On an isolated node with a stand-in engine, on desktop and phone sizes,
cancelling or keeping the permissions left them unchanged, and raising them
set both. Focus returned to the button each time.

All suites pass: 1,506 frontend unit tests and 179 browser tests, one of
them new for the hint on a phone, plus the type check, production build and
design checks. No server code changed.

Known limits: permissions raised for a master stay after it is removed; the
confirmation says so. No real engine or phone was used.
