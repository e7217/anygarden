---
name: anygarden-ui-review
description: Review Anygarden frontend changes and prototypes against DESIGN.md, focusing on UI tokens, role-specific navigation, chat and agent workflows, accessibility and regressions. Use for Anygarden design reviews or checking an implementation. Exclude runtime agent skill configuration and backend-only work.
---

# Anygarden UI review

## Establish the journey

Work from the repository root. Read the relevant sections of `DESIGN.md` and the request. Identify the role, starting screen, selected entity, action, save or cancel behavior and expected return point. Distinguish shipped behavior from a proposed interaction. When reviewing a prototype, label sample data and unverified behavior.

## Review the design brief

For workspace changes, read [the design brief and reference decisions](references.md). Identify the user's next decision, what stays visible, what opens on demand and the state after the action. Use installed project skills where relevant. Review hierarchy and alignment with `design-taste-frontend`, shared controls and accessibility with `baseline-ui`, and interruption, reduced motion and repeated actions with `emil-design-eng`. Keep the scope on the application. Record which reference patterns fit and which would disrupt the workflow.

## Check the implementation

Use `packages/cluster/frontend` as the base for the following paths.

- Start with `src/index.css` and `src/components/ui/`. Trace layout and state values to existing tokens before adding local styles. Check the rendered CSS and `src/lib/utils.ts` when combining typography with color. Compare regular and compact controls. For new shared primitives check `ds-entry.tsx` in the frontend and inspect the repository-root `.design-sync/config.json` and `.design-sync/previews/`.
- Trace the actual entry points and server access rules. Flag duplicate settings destinations, controls exposed to the wrong role, lost filters or drafts, and actions available only on hover. Confirm whether data saves automatically or explicitly. Check cancellation, errors, retries and revoked access where applicable.
- For chat, compare the same request in the timeline, during delegation and when reading a reply. Check attachment, search, thread reply, scope of stop, and return to the previous context panel. A progress row and a separate card must not repeat the same action. Preserve the original conversation and any text being typed.
- For tasks and approvals, follow one request from the original message to the thread and run detail. Show who requested what, the recipient and the impact. Check pending, submitting, rejected, expired, failed and unconfirmed delivery states. After resolution, no stale decision control may remain. An approved action can still fail to reach its destination.
- For the graph, distinguish possible links from active requests. Check long names, keyboard and touch access, selection, unavailable agents, user-saved positions and zoom. Verify rendered size against the layout engine whenever node geometry changes.

## Verify and report

Use the widths, themes, languages and contrast targets in `DESIGN.md` §§6–8. Exercise keyboard navigation and touch, reduced motion, long translations, empty/loading/error/offline states relevant to the change. Use local fixtures for approval or destructive actions. Check the real affected screens as well as any component preview.

Run the relevant Vitest and Playwright cases for code changes and record the build result. For workspace tokens, run `npm run test:design` in the frontend and inspect the dev-only `/design-preview.html` for visual regressions. Use `#components` for bilingual samples and `#graph`, `#members`, `#runs`, `#settings` and `#chat` for the Korean workflow. Include a real product baseline beside the simulated screens. Use `e2e/chat-width.spec.ts`, `e2e/threads.spec.ts`, `e2e/right-rail.spec.ts` and `e2e/agent-links.spec.ts` as starting points for related regressions.

Report findings first, ordered by impact. Include the screen or file, reproduction, observable consequence, expected behavior and smallest useful fix. Attach per-screen captures or measured dimensions and a short list of checks passed, failed or unverified. State when a result comes from a mock. Keep review-only tasks read-only.
