# Shared agent details in Map and Members

## Situation

The map led with New conversation and link editing. Members showed status,
settings and runtime details. Switching tabs changed how someone resumed the
same agent's work.

## Task

Use the proposed agent detail layout in both tabs. Keep existing permissions,
room access, history filters and link management. Check the rest of the
workspace against the agreed design.

## Action

Render the same agent details from both views. Share the map's recent-run
query with the selected agent's latest record. Show an explicit conversation
chooser for multiple rooms and open a single conversation directly. Present
related agents with their status and keep deletion behind confirmation.
Below the desktop breakpoint, put the selected node's active room and alert
actions in the sheet so they remain reachable when the map shrinks.

## Result

The two views have the same primary actions and information order. Browser
tests cover access restrictions, resuming existing rooms, settings focus,
history navigation, changing selection, editing links and phone alert actions.
The [implementation plan](../docs/plans/2026-12-17-agent-workspace-v2.md)
records screenshots and remaining differences from the prototype.
