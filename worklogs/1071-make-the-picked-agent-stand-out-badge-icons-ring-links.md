# feat(agent-links): make the picked agent stand out — badge icons, ring, links (#1071)

- Commit: `38e3c1a` (38e3c1a7076cbfc266be982f875c669070cc6f9c)
- Author: Changyong Um
- Date: 2026-12-03T23:58:04+09:00
- PR: #1072 (issue #1071)

## Situation

The agent-links overview lacked sufficient visual differentiation when an agent node was selected. The problem badge was a hand-drawn disc with a hard-coded `'!'` text glyph, inconsistent with the rest of the icon system. When an agent was selected, surrounding connection edges had no visual treatment to separate the selected agent's paths from others, making it hard to trace which links belonged to the picked agent.

## Task

Polish the selection state on the agent-links overview canvas (COL-19 / COL-20):

- Replace hand-drawn badge glyphs with Lucide icons whose filled circle acts as the badge disc
- Make the selection ring grow in and rotate faster (3 s instead of 6 s)
- Fade non-relevant edges (`opacity: 0.35`) when any node is selected, and restore opacity when deselected
- Update requirement COL-19 and e2e test assertions to match

## Action

- `docs/requirements.md` (COL-19 row): updated spec text — ring "커지며 나타나" (grows in), "나머지 연결선은 흐리게" (other links dimmed)
- `packages/cluster/frontend/e2e/agent-links.spec.ts`:
  - Renamed test description to "turning gradient" (was "slow gradient")
  - Changed `animation-duration` assertion `6s` → `3s`
  - Added assertion that `rf__edge-l-1` gains `is-dimmed` class after selection, and loses it after deselection
- `packages/cluster/frontend/src/components/agent-links/AgentLinksCanvas.tsx`:
  - Imported `CircleAlert` from `lucide-react`
  - Badge render: `issue` alert now renders `<CircleAlert strokeWidth={2.5} />` instead of `'!'`; `waiting` alert uses `<Clock3 strokeWidth={2.5} />` (strokeWidth reduced from 3)
  - Edge `className` logic: added `selection && !emphasized && !live && 'is-dimmed'` condition
- `packages/cluster/frontend/src/components/agent-links/agentLinks.css`:
  - `is-emphasized` stroke-width `1.75` → `2`
  - Added `transition: opacity 160ms ease-out` on all edges; `is-dimmed` sets `opacity: 0.35`
  - Selection ring animation-duration `6s` → `3s`; added `agent-link-aurora-in` grow-in keyframe (scale 0.8→1, opacity 0→1, 260 ms cubic-bezier)
  - Badge sizing: `is-issue` / `is-waiting` now `1.25rem × 1.25rem`, no border, icon fills the element; `svg circle` styled with `stroke: surface-elevated`, `fill: danger-solid` / `fill: warning`
  - Removed the separate background colour on `is-waiting`; colour now comes from `svg circle fill`

## Decisions

- **Lucide icon as badge disc vs hand-drawn disc**: `CircleAlert` and `Clock3` already carry a filled circle in their SVG path, so the badge shape is the icon itself. This eliminates maintaining a separate `border-radius + background` rule per badge variant and keeps the visual vocabulary consistent with the rest of the UI. The alternative (keeping the disc and swapping only the inner glyph) would have required more CSS specificity.
- **`opacity` fade via `is-dimmed` vs per-edge colour override**: opacity is applied to the `<path>` element via CSS class, which is simpler than overriding the computed `stroke` colour that is set inline from the graph model. It also composes cleanly with `is-emphasized` and `is-active` because those two classes are mutually exclusive with `is-dimmed` in the edge `className` expression.
- **3 s rotation vs 6 s**: 6 s felt static enough to be confused with a stopped ring. 3 s is visually distinct from both the comet animation (2 s) and a stopped ring, so the selection state reads as "alive but calm" at a glance.
- **`agent-link-aurora-in` grow-in**: the ring appearing abruptly on click was jarring. A short scale+opacity entrance (260 ms) anchors the ring to the click event.

## Result

- Selected agent now has a visually prominent ring (grow-in entrance, 3 s rotation)
- Unrelated edges fade to 35 % opacity when any agent is selected; they restore on deselect
- Badge icons (`CircleAlert`, `Clock3`) match the icon system; no more plain-text glyphs
- E2e test assertions updated and passing for new animation-duration and `is-dimmed` class behaviour
- COL-19 requirement text updated to match implemented behaviour
