# Anygarden design system

This document describes the current product UI. The working design decision and responsive acceptance criteria are in [the approved redesign plan](docs/plans/2026-09-26-product-ui-ux-redesign-design.md).

## 1. Product character

Anygarden is a workspace for people and AI agents. Its interface should keep the conversation and current task readable, make system state easy to scan, and expose management controls when they are relevant. Supabase's clear navigation hierarchy and Resend's restrained data surfaces informed the layout; Anygarden uses its own identity and components.

The default appearance is light. Teal marks interactive intent. Green, amber and red mark success, caution and errors. Do not use teal as a health indicator or rely on colour alone to communicate state.

## 2. Colour and theme tokens

`packages/cluster/frontend/src/index.css` is the source of truth. Components consume semantic CSS variables through Tailwind classes and shadcn style primitives. Do not add fixed white or black backgrounds to product surfaces.

| Role | Token | Light | Dark |
| --- | --- | --- | --- |
| Page | `--color-background` | `#ffffff` | `#0b1412` |
| Primary text | `--color-foreground` | `#122522` | `#edf6f2` |
| Work surface | `--color-surface` | `#ffffff` | `#101b18` |
| Secondary surface | `--color-surface-alt` | `#f5f8f7` | `#15221e` |
| Raised surface | `--color-surface-elevated` | `#ffffff` | `#1b2b26` |
| Hover | `--color-surface-hover` | `#eef4f1` | `#20332d` |
| Selected | `--color-surface-selected` | `#e6f4f1` | `#183b35` |
| Primary action | `--color-brand` | `#0f766e` | `#0f766e` |
| Link or teal text | `--color-brand-text` | `#0b5f58` | `#5eead4` |
| Divider | `--color-border` | `#dce7e3` | `#30433a` |

The same file defines foreground variants, strong borders, focus, message surfaces, semantic statuses and paired avatar tones. Keep text on teal buttons white through `--color-on-brand`; use `--color-brand-text` for teal labels and links. The theme provider stores `anygarden-theme` and a small `index.html` script applies it before React paints.

## 3. Typography and spacing

The named typography utilities must be registered as font sizes in `lib/utils.ts` (tailwind-merge); otherwise semantic text colours can silently remove them. Use the `Inter` system stack. The named scale is display 48px, title 32px, heading 24px, lead 20px, body 16px, caption 14px and badge 12px. Reserve 12px for compact metadata; forms, descriptions and empty states should normally use at least 14px. Headings use tight tracking and regular body text uses a 1.5 line height.

Interactive controls use the density tokens in `index.css`: `--control-height` is 36px, `--control-sm-height` and `--control-icon-size` are 32px, and `--control-lg-height` is 40px on desktop with a fine pointer. Below 768px and on coarse pointers all four are 44px. Use the shared Button, Input and Select; do not combine `min-height` and padding to approximate their heights. Inputs and selects in the same form must have equal computed heights. Multiline input uses Textarea. Dialog and card titles are 20px; page titles are 24px; the chat room title is 16px so opening a side panel does not resize it.

The spacing scale follows 4px steps. `--space-6` (24px) is the standard page section and card padding on wide screens, reduced on narrow screens. Dividers and surface changes carry hierarchy; elevation is for overlays and raised cards. Radius tokens range from 4px controls to 12px dialogs and full pill badges.

## 4. Components and feedback

Use the shared `components/ui` buttons, inputs, selects, textareas, cards, dialogs, tables and tabs. Inputs use semantic surfaces and a visible focus ring. Primary actions use teal, secondary actions are neutral, and destructive actions use the danger token. Disabled, loading and error states stay visible and explain what happened.

Use `FeedbackProvider` for destructive confirmation and transient notices. Confirmation identifies the affected object and consequence; a failed action shows an actionable error. Dialogs fit within the viewport, scroll internally when needed, and keep actions reachable by touch or keyboard.

## 5. Layout and navigation

`PageShell` provides the shared sidebar and mobile top bar for full page areas. Chat uses its own three part workspace: project and room navigation, conversation, and an optional context rail for responsibilities, tasks and files. Desktop keeps the main work area central. At narrower widths, secondary rails become panels or drawers so they never squeeze the main content to a single character column. On desktop the sidebar and the right rail are resizable from their inner edge; they have no fixed maximum, and instead both shrink toward their minimums (208px and 280px) so the conversation keeps `--chat-min-w` (28rem).

The conversation column is the `chat-column` utility: 768px, 832px once the conversation area is at least 1040px wide, and 896px from 1200px. It follows the space the area actually has through a container query on `<main>`, so collapsing a panel, resizing the right slot, opening a thread and resizing the window all follow one rule. The message list, empty state and composer share it, including its 24px side gutter, so the text and the composer box start and end on the same lines; the thread panel uses the same gutter. Agent replies are unboxed prose that fills the column under their sender row; messages from people keep their bubble, with your own on the right. The 896px cap keeps a line of Korean prose near 72 characters.

The chat context rail prioritizes pending questions and approvals, followed by compact execution and task summaries. Question bodies and approval decisions are revealed together; approval destination, artifact and effect precede decision buttons. Execution usage and management live under Details and actions. Confirmed cancellation and superseded inputs belong in task history, while unconfirmed stopping remains visible as pending. Show three recent completed tasks and preserve remaining records in expandable history. Responsibilities and shared files remain reachable in a collapsed resource section. Disclosure must preserve unsaved answer drafts.

Inbox uses expandable summary rows grouped by needs attention, current work, and results/history. Rows show project, room, type, a two-line title, current state, and last update. Long question bodies, decision controls and task results stay inside details. A direct item link opens its record and remains reachable under filtering. Preserve answer drafts through disclosure and refreshed records; confirmed cancellation, superseded inputs and failed records do not appear as current progress.

Language and theme live in Personal settings beside the signed-in account. Login keeps its own visible language/theme controls. The sidebar header leads with the Anygarden wordmark (body size, semibold); the desktop collapse toggle sits at the end of that header, in the same slot as the mobile close button, and a collapsed desktop sidebar keeps a narrow rail with the expand control at its upper left. Each sidebar section (projects, agents) carries its own create action in its header. The sidebar footer and the message composer share `--footer-min-height` so their top dividers form one line. Menus in scrollable navigation use SidebarMenuPopover so actions stay inside the viewport. The context rail toggle stays at the end of the room header; thread layout is also available in the room menu on small screens.

The master chat (#1073) is the only floating surface. Its round launcher sits in the bottom-right corner at `--space-6` from the edges on every signed-in page, and on room pages it rises above the composer by `--footer-min-height`. It layers above the side rails (`z-40`) and below dialogs (`z-50`) and notices (`z-[70]`). On desktop the panel is a card above the launcher (26rem by 40rem by default, `shadow-deep`) and the page behind stays usable. Its left edge, top edge and top-left corner resize it down to 20rem by 24rem, and the window caps it without rewriting the saved size (#1075); below 768px it fills the screen and the launcher hides until it closes. Escape closes it and returns focus to the launcher. It is hidden on sign-in and guest pages, and from members while no master agent is set.

Page headers show location, title, a short description when useful, then the main action and secondary actions. Empty states offer the next usable action: create a project, create a room, choose a room, add an agent, or upload a file. Forms reveal exceptional settings only when needed. Existing server fields and saved values must remain reachable.

## 6. Responsive behaviour

Check at 375px, 768px, 1024px and 1440px. No action may disappear beyond the horizontal viewport, overlap another action, or require hover on touch devices. A control should have a target of at least 44×44px where space allows. Tables and dense metadata may scroll within their own region; full page horizontal overflow is a defect. Chat input and dialog actions must remain usable with the mobile keyboard.

## 7. Accessibility and language

Text contrast targets WCAG AA (4.5:1 for normal text); focus indicators remain visible in both themes. Icons with no visible label need an accessible name. State is expressed with text or icons as well as colour. Reduced motion preferences apply to decorative animation. Busy signals (spinners, responding indicators) are not decoration: under reduced motion they keep a slow in-place turn or fade rather than stopping.

Fixed interface copy lives in `src/i18n/catalogs/`. The locale provider persists `anygarden_locale`, defaults to Korean for Korean browsers and English otherwise, and changes visible copy without a reload. Use locale aware formatting for dates and numbers. Project names, user messages, agent output and arbitrary server details remain as supplied.

## 8. Verification

After a UI change, run the frontend build and relevant component and browser tests. Inspect the affected route at the four reference widths in both themes and languages. Check the actual pointer target on crowded headers and menus, keyboard focus order, dialog scrolling, empty states and the full login to room flow.

## 9. Setup and management journeys

Machines is an administrator's execution-environment page. Registration leads to installation, server URL, a foreground CLI command, and a live connection check. Existing offline machines can reopen the connection guide. Copying a command does not embed the one-time token. The guide explicitly distinguishes registration from a running daemon and automatic startup. While the one-time token is shown, the guide also offers a connection code for a computer that already runs AnyGarden; on such a node, Machines lists the other servers it serves (text status, running agents) and adds or disconnects them, with confirmation for disconnecting.

CreateAgentDialog owns the initial identity, engine/model, permission and room draft. The selected machine is passed to the server and validated before placement; older API clients may omit it for automatic placement. Description is distinct from optional AGENTS.md instructions. Successful creation leads to agent settings; a partially configured credential never silently creates a duplicate agent on retry.

Agent settings keeps existing sections mounted to preserve unsaved edits and offers direct navigation to overview, connection, instructions, rooms, workspace, responsibilities, tasks and activity. Workspace access follows the existing room/global/local approval model and references registered workspace IDs rather than host paths. Empty states, failure states and retries must remain explicit.


## 10. Agent relationships

The agent overview (`/agents/links`) is the home screen once there are two or more agents: a React Flow map on the left and a side panel on the right. Dagre lays agents out left to right; a person's drags and viewport are saved per user and restored unchanged, and Rearrange and Fit are explicit toolbar actions. Automatic fit leaves room for the toolbar, the zoom controls and the last row's names. On desktop the panel folds and resizes from its left edge with its own stored width; picking something on the map reopens it and pans only when the picked agent would sit outside the map, keeping the zoom. Below `lg` the panel is a bottom sheet and the map refits above it.

An agent is a circle carrying its engine's logo, with the name under it (up to two lines, 124px wide). Each direct outgoing link adds 5% to the 40px diameter, uncapped; text size stays constant. Hover or selection opens a card above the circle with the full name, engine, what it is answering and in which room, and every alert line, each opening its room or item. An unavailable agent has a dashed outline, a greyed logo and no badges. Selection also reads through a semibold name, not only colour or motion.

Links have no arrowheads or labels: a link always leaves the asker's right port and enters the answerer's left one, and a return link takes a separate lane below. Resting links are still, thin `--color-foreground-subtle` curves; the selected agent's reachable paths turn `--color-foreground`. Only a question running now flows (animated dashes, source to target) in `--color-brand-text`, with three answering dots at its midpoint; a question between room members with no link is drawn dashed while it runs. Under reduced motion the dashes stop and the running line stays a thicker solid. Edges keep a 28px hit area and remain focusable; keyboard focus thickens the stroke. Links are created by dragging from the small right port, which has a 24px grab area (44px on touch), and a drop anywhere on another circle counts; the Add link dialog is the keyboard and touch alternative. The agent uses each peer's public description and the current task to choose help.

Rings around a circle are a deliberate use of teal: they mark the agent's own activity, not health. One ring per circle: a comet (the aurora tokens fading in to `--color-aurora-head`) turns while the agent answers, and the full aurora gradient turns slowly around the selected agent. Without motion both rings stay still. Alert badges use status tokens and differ in shape as well as colour: top right shows the single most urgent item, an issue (`!` on `--color-danger-solid`), then waiting on a person (clock on `--color-warning`), then unread (a smaller `--color-foreground` dot); bottom right shows the queued-task count on a neutral pill. The circle's accessible name repeats its state, alert and queue.

With nothing selected the panel summarises what needs the person, which rooms have an agent answering, and rooms with news; empty sections fold. Selecting an agent shows its name and description, an administrator's New conversation action, its previous DM conversations, how many agents it can reach, and its outgoing and incoming links; a name opens that agent and a row's own button removes the link after confirmation. Selecting a conversation opens that existing room; selecting an agent alone never creates a room. Loading, failed and empty history are distinct states.
