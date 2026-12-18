# Desktop workspace typography and row heights

## Situation

Tall member and run rows limited the number of agents and recent actions
visible beside the shared details panel. The sidebar and conversation used
the same label utilities.

## Task

Fit more information on a desktop while keeping chat, graph labels and
touch controls easy to read and operate.

## Action

Scope the type and spacing tokens to PageShell and the shared sidebar at
768px and above with a fine primary pointer. Set the workspace title to
18px and control labels to 13px. Set minimum heights of 56px for members
and 48px for runs and settings. Allow longer translations, validation and
multiline descriptions to expand. Use the same tokens in the design preview.

## Result

Chromium measured the selected agent name at 18px, details at 13px and
time at 12px. The same room retained 14px message text and a 16px composer
at 375px. Both agent panels fit in 64 viewport, language, theme and pointer
combinations with at least 44px touch targets. The
[comparison and screen captures](../docs/plans/2026-12-17-agent-workspace-v2.md)
use fixture data from the production build running locally.
