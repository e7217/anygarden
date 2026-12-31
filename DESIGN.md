# Anygarden design system

This document describes the current product UI. [PRODUCT.md](PRODUCT.md) records who the product is for and the principles behind these rules. The working design decision and responsive acceptance criteria are in [the approved redesign plan](docs/plans/2026-09-26-product-ui-ux-redesign-design.md).

## 1. Product character

Anygarden is a workspace for people and AI agents. Its interface should keep the conversation and current task readable, make system state easy to scan, and expose management controls when they are relevant. Supabase's clear navigation hierarchy and Resend's restrained data surfaces informed the layout; Anygarden uses its own identity and components.

The default appearance is light. Teal marks interactive intent. Green, amber and red mark success, caution and errors. Do not use teal as a health indicator or rely on colour alone to communicate state.

### Agent workspace brief

See the [current product comparisons](docs/research/workspace-2026/README.md) and [decision log](docs/plans/2026-12-21-workspace-polish.md) for visual examples. The [phase-one reference decisions](docs/design/anygarden-ui-review/references.md) and [interactive study](docs/research/agent-ui/workspace.html) specify the next workspace. The study uses administrator fixtures. The shipped routes and graph are described separately below.

1. A person selects an agent, asks once, and gets the final response from that agent. Preserve the message timeline, composer and existing thread. Put a short expandable progress summary beside the reply count. Open the appropriate question branch when a task is selected. Collapse the summary on completion and keep prior replies available.
2. Keep identity, activity and authority distinct. Use one consistent icon per agent, a named status with an icon for work, a stable outline for selection and a dashed path for a live request. In the mobile study, show the selected agent with immediate callers and peers first. Allow panning the full map separately.
3. Put the recipient, file and audience before the decision. Keep review completion, approval and delivery separate. Only show actions while a decision is possible. When delivery is unknown, retain that uncertainty. Use an explicit retry only when allowed by the server.
4. Group the map, directory and history under Agents. Open settings over the current agent view. Show the return destination on standalone settings pages. Keep project rooms under their projects. Give the main task the most space. Use dividers between groups, reserve framed surfaces for selectable graph objects and decisions, and keep menus and repeated navigation immediate.

## 2. Colour and theme tokens

`packages/cluster/frontend/src/index.css` is the source of truth. Components consume semantic CSS variables through Tailwind classes and shadcn style primitives. Do not add fixed white or black backgrounds to product surfaces.

| Role | Token | Light | Dark |
| --- | --- | --- | --- |
| Page | `--color-background` | `#ffffff` | `#101518` |
| Primary text | `--color-foreground` | `#18242a` | `#edf3f6` |
| Work surface | `--color-surface` | `#ffffff` | `#151b1f` |
| Secondary surface | `--color-surface-alt` | `#f6f8f9` | `#11171b` |
| Raised surface | `--color-surface-elevated` | `#ffffff` | `#20292e` |
| Hover | `--color-surface-hover` | `#edf1f3` | `#263137` |
| Selected | `--color-surface-selected` | `#e1f3ef` | `#173d39` |
| Primary action | `--color-brand` | `#0f766e` | `#0f766e` |
| Link or teal text | `--color-brand-text` | `#0b5f58` | `#5eead4` |
| Divider | `--color-border` | `#dee5e8` | `#303d44` |

The same file defines foreground variants, strong borders, focus, message surfaces, semantic statuses and paired avatar tones. Keep text on teal buttons white through `--color-on-brand`; use `--color-brand-text` for teal labels and links. The theme provider stores `anygarden-theme` and a small `index.html` script applies it before React paints.

For a workspace component, follow the chain from a base value such as `--space-2` through its purpose (`--layout-inline-gap`) to the component (`--agent-node-gap`). Theme-dependent component colors reference semantic tokens on the themed root. Selection uses `--agent-node-selected` from `--color-brand-text`. Approval badges use the warning, success or danger text on their paired soft backgrounds with a label and icon. An approved submission may still be waiting for delivery.

## 3. Typography and spacing

The named typography utilities must be registered as font sizes in `lib/utils.ts` (tailwind-merge); otherwise semantic text colours can silently remove them. Use the `Inter` system stack. The named scale is display 48px, title 32px, heading 24px, lead 20px, body 16px, caption 14px and badge 12px. Reserve 12px for compact metadata. Forms, descriptions and empty states use at least 14px by default. Management screens use the desktop scale below. Headings use tight tracking and regular body text uses a 1.5 line height.

Interactive controls use the density tokens in `index.css`: `--control-height` is 36px, `--control-sm-height` and `--control-icon-size` are 32px, and `--control-lg-height` is 40px on desktop with a fine pointer. Below 768px and on coarse pointers all four are 44px. Use the shared Button, Input and Select; do not combine `min-height` and padding to approximate their heights. Inputs and selects in the same form must have equal computed heights. Multiline input uses Textarea. Default dialog and card titles are 20px. Default page titles are 24px and the chat room title is 16px so opening a side panel does not resize it.

The spacing scale follows 4px steps. `--space-6` (24px) is the standard page section and card padding on wide screens, reduced on narrow screens. Dividers and surface changes carry hierarchy; elevation is for overlays and raised cards. Radius tokens range from 4px accents through 7px controls to 12px dialogs and full pill badges.

### Agent workspace primitives

Apply `workspace-ui` to the management area of PageShell and to the shared sidebar. The compact scale activates at 768px and above with a fine primary pointer. Use the same scope in design previews. Keep the root font size, chat messages (14px), graph labels (12px), file editor and portalled dialogs independent of it. Mobile inputs below 768px retain 16px text. Dimensions below assume a 16px root.

| Element | Utility or token | Compact desktop | Narrow or touch |
| --- | --- | --- | --- |
| Workspace title and selected agent | `text-lead` | 18/24px | 20/28px |
| Administration page title | `text-heading` | 18/24px | 24px with 1.2 line height |
| Settings section heading | `text-section font-semibold` | 13/18px | 16/24px |
| Tabs, menu items, buttons and list labels | `text-caption` | 13/18px | 14/20px |
| Time and status | `text-badge` | 12/16px | 12/16px |
| Agent header | `--agent-header-height` | 52px | 60px |
| Member row minimum | `agent-member-row` on `TableRow` | 52px | 68px |
| Run row minimum including divider | `agent-run-row` on `TableRow` | 48px | 56px |
| Settings input | `settings-field` with Input or Select | 36px | 44px |
| Read-only value minimum | `settings-properties` | 24px | 24px |
| Single option minimum | `settings-option` | 32px | 44px |
| Rail section padding and metadata gap | `--agent-rail-inset-y`, `--agent-metadata-gap` | 10px, 6px | 12px, 8px |
| Connected agent button minimum | `--agent-connection-height` | 38px | 44px |
| Port and edge hit areas | `--agent-port-hit`, `--agent-edge-hit` | 24px, 28px | 44px, 28px |

Choose the layout by what the user can do.

- Use `form-stack` for successive fields (12px) and `form-field` for the label, control and help or error text (4px). A two-line public description starts at 56px. Keep long editors resizable.
- Use `settings-field` for inline editing and `settings-options` for related choices. Inside a container, the 124px label column stacks above its control at 480px or below. Use `settings-option` for a short label and a trailing action.
- Use a `settings-properties` definition list for runtime, machine and connection metadata. Text rows need only 24px plus 4px between values. A button or long value expands its own row. Use `settings-heading` and space between groups. Reserve dividers for panes, decisions or tables.

Rows grow for wrapped translations, errors and multiline controls. Keep the inline gap at 8px, section gap at 24px and panel padding at 16px rising to 20px at 640px. The study uses 158 × 64px node cards, 320px details and a 378px conversation thread. Honor existing user widths in the product. Task rows start at 44px with a 32px default avatar.

The map uses `--agent-canvas`, `--agent-grid`, `--agent-link` and `--agent-active-link` derived on the themed root. Keep these opt-in so login, general forms and existing chat controls retain their defaults.

## 4. Components and feedback

Use neutral surfaces for navigation, messages and metadata. Reserve the teal fill for primary actions and the Sprout mark. The default inline icon is 16px. Use a 7px control radius and a 120ms feedback duration. A labelled outline button uses the quiet control edge. Text inputs use the stronger field edge and a slight fill, a visible focus ring and invalid border. Overlays enter in 150ms and respect reduced motion. Reserve deep shadows for overlays. Table headers use sentence case. Keep the 48px minimum for execution history, which includes a second line. Under coarse pointers preserve 44px control targets even at desktop widths.

Use `DataTable` for lists with a sticky header and a scrollable body. Compose it with the existing table elements inside a column with a bounded height. `--workspace-row-height` sets the minimum to 44px on compact desktops and 56px by default. Use a keyboard-operable button for the primary row action and mark the selected row with `data-state="selected"`.

Use `DetailPanel` with a localized label and close action. The host owns selection, return focus, narrow layout and any resize handle. Map, Members and Runs keep the existing resizable panel and bottom sheet. Inbox uses a 360px panel on wide screens.

`AgentTaskRow` associates a task label with optional detail and status. Provide `onSelect` only if a detail is available. `AgentApproval` takes a question, an impact description and a live status. The parent supplies eligible decisions and controls busy and error states. Omit the decision on expiry, rejection or approval. Keep server actions and permission checks outside these presentation components. Show the previous decision without a second action when the same request appears in multiple places.

In the workspace preview, pointer feedback takes 120ms and uses a small press transform. Frequent keyboard actions have no press animation. Under reduced motion, show the final example reply in full and keep the named peer status icon still.

Use the shared `components/ui` buttons, inputs, selects, textareas, cards, dialogs, tables and tabs. Inputs use semantic surfaces and a visible focus ring. Primary actions use teal, secondary actions are neutral, and destructive actions use the danger token. Disabled, loading and error states stay visible and explain what happened.

Use `density="compact"` on both `Input` and native `Select` in workspace filters alongside `Button size="sm"`. This uses `--control-sm-height` and preserves native `size` semantics. Standard forms use the default density. Let row height grow for translated labels and errors.

Use `FeedbackProvider` for destructive confirmation and transient notices. Confirmation identifies the affected object and consequence; a failed action shows an actionable error. Dialogs fit within the viewport, scroll internally when needed, and keep actions reachable by touch or keyboard.

## 5. Layout and navigation

Agents opens Map (`/agents/links`) and Members (`/agents/members`) with a shared selection. Open the map in radial mode unless the user has selected the left-to-right layout. Store positions and zoom separately for each layout and remember the last choice per user. Members uses a resizable detail panel on desktop and a bottom sheet on mobile. Preserve filters and list position when returning from a chat. Show model, machine, permissions and settings only to administrators. The sidebar has one Inbox entry. Tasks is a tab inside Inbox and keeps the existing `/inbox?type=task` URL. Keep project rooms in their project tree and direct conversations under Agent chats.

`PageShell` provides the shared sidebar and mobile top bar for full page areas. Chat uses its own three part workspace: project and room navigation, conversation, and an optional work panel, closed until asked for. Desktop keeps the main work area central. At narrower widths, secondary rails become panels or drawers so they never squeeze the main content to a single character column. On desktop the sidebar and the right rail are resizable from their inner edge; they have no fixed maximum, and instead both shrink toward their minimums (208px and 280px) so the conversation keeps `--chat-min-w` (28rem).

The conversation column is the `chat-column` utility: 768px, 832px once the conversation area is at least 1040px wide, and 896px from 1200px. It follows the space the area actually has through a container query on `<main>`, so collapsing a panel, resizing the right slot, opening a thread and resizing the window all follow one rule. The message list, empty state and composer share it, including its 24px side gutter, so the text and the composer box start and end on the same lines; the thread panel uses the same gutter. Agent replies are unboxed prose that fills the column under their sender row; messages from people keep their bubble, with your own on the right. The 896px cap keeps a line of Korean prose near 72 characters.

Threads and the work panel share one slot, and it holds one thing at a time. The header's task button swaps an open thread for the list; closing a thread restores the previous panel state. Keep the reply row as the progress entry point when present. Only messages without that row use a separate progress card. Preserve the original conversation, search, attachments, mentions, commands and both composers. Stopping work from the reply row affects all live work in that thread. A branch filter changes what is displayed and leaves the stop scope intact.

The reply count opens the complete thread. A separate disclosure shows successful question counts and the current responder, with secondary counts inside the disclosure at narrow widths. Indent delegated questions under their parents and use the shared task row and status badge. Selecting a question opens its branch in the thread. Keep the thread, filter and draft open when the main summary folds at the end of the chain. Direct replies keep their existing treatment.

The room header shows one task button with the number of unfinished tasks, and an amber dot while a question or an approval waits for the viewer. It opens one list: what waits for the viewer, goals with their tasks nested, other tasks, then routines below a divider. A routine is one row and its runs live in its detail. A row is one line: a kind or status icon, the title, one piece of state (time, score or next run) and who does the work; a dashed outline marks work nobody has, and picks an agent. Adding a task is one field with no kind to choose. The detail opens in place of the list with the state and its actions in the header; edits save as they are made, pausing does not ask, and stopping or deleting does. Question bodies and approval decisions are revealed together; approval destination, artifact and effect precede decision buttons. Confirmed cancellation and superseded inputs belong in the history, while unconfirmed stopping remains visible as pending. Show three recent completed tasks and keep the rest in the history. The list stays mounted under a detail so unsent answers survive. Below 640px the list is a bottom sheet and a detail fills the screen; from there to 1023px both slide over from the right.

Under a message, a small pill opens its thread: the task's status icon when the message became a task, then the number of replies. With a mouse, message actions appear on hover; on touch one button per message holds them. The sidebar unfolds the open room's project once per visit.

Inbox (`인박스`) uses All, Tasks, Questions and Approvals tabs. A single table shows type, title, project, room, status and update time. Tasks replaces type with assignee. On small screens, put project and room under the title and time below status. Put items the viewer can answer, decide or retry first, then other pending requests, then informational items. Sort each group by update time. Only actionable records contribute to My actions and the sidebar count. The sidebar reads that count itself, so it is the same on every screen, including chat. Tasks, questions and approval requests from a room appear beside project work: leave the project blank for a direct chat, offer `Open in room` instead of execution actions, and name an approval by what it does rather than by ids. During a failed fetch, offer Retry and explain whether any visible records are stale. Suppress the empty state and zero-result count when no data could be loaded. Only report a missing item after a successful fetch.

Select a row to open one detail panel. Below 1200px it replaces the list. Escape and the close button restore focus to the row or the search field. A direct link keeps the linked record reachable even outside current filters. Preserve unsent answers across row changes and refreshes while the user, request, input version and permission remain valid. Show target, impact and file before the approval controls. Keep approval separate from delivery.

Personal settings opens a dialog beside the signed-in account. Group language and theme above account security. Returning from password and API key dialogs restores the parent dialog. Group admin destinations under Organization, Infrastructure, Extensions and Usage and cost. Use one destination list for the footer menu and the administrator sidebar. Mark the current page and let administrators collapse the list to reach their projects. Keep Agents and Inbox available.

Keep the room menu to files, run history, a sub-room and editing, then stop, leave and delete after a divider. Offer search there only where the header has no room for it, workspace access only while a folder is requested or connected, and leaving only when the server would allow it. Agents and invitations are managed from the participants list. The files dialog puts files shared with every agent before files from the conversation. The room editor keeps Save and Cancel outside the scrolling body. Put token usage in a disclosure.

Login keeps its own visible language/theme controls. The sidebar header leads with the Anygarden wordmark (body size, semibold); the desktop collapse toggle sits at the end of that header, in the same slot as the mobile close button, and a collapsed desktop sidebar keeps a narrow rail with the expand control at its upper left. Each sidebar section (projects, agents) carries its own create action in its header. The sidebar footer and the message composer share `--footer-min-height` so their top dividers form one line. Menus in scrollable navigation use SidebarMenuPopover so actions stay inside the viewport. The task button stays at the end of the room header.

Maintain a single master chat launcher (#1073). Dock it in the header at every width on Map, Members and Runs so it clears detail actions. Below 768px also dock it in the header on other PageShell routes and the welcome screen. Keep the conversation mounted outside the route when switching hosts. Elsewhere float the button at the bottom right, inset by `--space-6`. Lift it above the room composer by `--footer-min-height`. At 768px and wider, a list-only inbox reserves footer space for the button with at least 8px of bottom clearance. It layers above the side rails (`z-40`) and below dialogs (`z-50`) and notices (`z-[70]`). On desktop the panel is a card above the launcher (26rem by 40rem by default, `shadow-deep`) and the page behind stays usable. Its left edge, top edge and top-left corner resize it down to 20rem by 24rem, and the window caps it without rewriting the saved size (#1075); below 768px it fills the screen and the launcher hides until it closes. It is also hidden while a drawer makes the page behind it inert. Escape closes it and returns focus to the launcher. It is hidden on sign-in and guest pages, and from members while no master agent is set.

Page headers show location, title, a short description when useful, then the main action and secondary actions. Empty states offer the next usable action: for an administrator without agents, only Create agent; with one agent, message it first. Otherwise create a project, create a room, choose a room, add an agent, or upload a file. Forms reveal exceptional settings only when needed. Existing server fields and saved values must remain reachable.

## 6. Responsive behaviour

Check at 375px, 768px, 1024px, 1440px and 1920px. No action may disappear beyond the horizontal viewport, overlap another action, or require hover on touch devices. A control should have a target of at least 44×44px where space allows. Tables and dense metadata may scroll within their own region; full page horizontal overflow is a defect. Chat input and dialog actions must remain usable with the mobile keyboard.

For the workspace, check both pointer types even at desktop width. The `--target-touch` token is the floor for shared controls under the touch rule. Expose the full selected name outside a truncated node so it is available on touch.

## 7. Accessibility and language

Text contrast targets WCAG AA (4.5:1 for normal text); focus indicators remain visible in both themes. Icons with no visible label need an accessible name. State is expressed with text or icons as well as colour. Reduced motion preferences apply to decorative animation. Busy signals (spinners, responding indicators) are not decoration: under reduced motion they keep a slow in-place turn or fade rather than stopping.

Fixed interface copy lives in `src/i18n/catalogs/`. The locale provider persists `anygarden_locale`, defaults to Korean for Korean browsers and English otherwise, and changes visible copy without a reload. Use locale aware formatting for dates and numbers. Project names, user messages, agent output and arbitrary server details remain as supplied. In Korean copy a room is always 룸, never 방 or 대화방.

### Keep text to a minimum

Much text makes a screen look complicated and harder to use. Use text only when nothing else can do the job.

- Before adding copy, check whether an icon, a status mark, a count, the layout or a better default can say it.
- Do not explain a default that works. Explain only when people have to act, or when something is risky or cannot be undone, and do it at that moment, such as in the confirmation.
- Keep what remains short. Buttons and menu items take one to three words, longer only when a decision needs its consequence in the label. Do not repeat a meaning across title, description and button. Moving a long explanation into a tooltip does not count as removing it.
- Use an icon alone for familiar actions such as search, close and add, and for an action whose object is visible on the same row, such as the retry beside a failed answer. It always has an accessible name and a tooltip. Pair the icon with a short name when its meaning is not obvious, or when it costs money or starts agent work that the row does not already name.
- Take icons from `lucide-react` by what they stand for, not by how they look. Do not draw one.

## 8. Verification

After a UI change, run the frontend build and relevant component and browser tests. Inspect the affected route at the five reference widths in both themes and languages. Check the actual pointer target on crowded headers and menus, keyboard focus order, dialog scrolling, empty states and the full login to room flow.

### Workspace preview and review skill

From `packages/cluster/frontend`, run `npm run dev` and open `/design-preview.html` on the local Vite server. This standalone page renders real primitives with sample data and has no application route or persistence. The default view is the graph. Test the Korean workspace journey through member search, settings, chat and approval history. Open `#components` for language and theme switches, field density, node selection and status specimens. Run `npm run test:design` with Playwright Chromium installed to check computed dimensions, overflow and approval text contrast at all five widths, in both languages and themes with mouse and touch. Check the actual impacted routes separately. After changing exported primitives, run `bash .design-sync/build-assets.sh` from the repository root to refresh local sync assets.

For a repeatable review, ask Codex to follow [the Anygarden UI review skill](docs/design/anygarden-ui-review/SKILL.md) for a specific change. To enable repository-local discovery on a new checkout, run these commands from the repository root if the target is unused.

```sh
mkdir -p .agents/skills
ln -s ../../docs/design/anygarden-ui-review .agents/skills/anygarden-ui-review
```

In a session that discovers this folder, invoke `$anygarden-ui-review`. The shared source is under `docs/design/`. Personal skills and runtime agent instructions are separate.

## 9. Setup and management journeys

Machines is an administrator's execution-environment page. Registration leads to installation, server URL, a foreground CLI command, and a live connection check. Existing offline machines can reopen the connection guide. Copying a command does not embed the one-time token. The guide explicitly distinguishes registration from a running daemon and automatic startup. While the one-time token is shown, the guide also offers a connection code for a computer that already runs AnyGarden; on such a node, Machines lists the other servers it serves (text status, running agents) and adds or disconnects them, with confirmation for disconnecting.

CreateAgentDialog owns the initial identity, engine/model, permission and room draft. The selected machine is passed to the server and validated before placement; older API clients may omit it for automatic placement. Description is distinct from optional AGENTS.md instructions. A partially configured credential never silently creates a duplicate agent on retry.

Creation is one screen. By default it shows the name, one summary line of the values that will be used (engine, model, computer, permissions, rooms to join) with a Change button, and Create and chat. Add something to that view only when the person has to act: a sign-in to complete, a provider and model Pi needs, a computer to choose between several, an engine to install, or the trusted-permission warning. Do not add standing help text; a default that works needs no explanation. Open the details when a hidden value was refused or could not be loaded.

Successful creation leads to the conversation: the open room when the agent joined it, otherwise the new 1:1 conversation. Agent settings opens only when the agent still needs setup, such as an API key that was not stored. An empty 1:1 conversation offers three examples that fill the composer and never send.

Use the admin-only `/agents/:agentId/settings` route for all settings entry points. In-app entry opens a modal over the mounted route. At 1024px and above, bound it to 944×700px with a 200px section list and a full-screen toggle. Smaller screens use the full viewport with a labelled native select above the content. Keep identity and the remote machine badge visible. Close explicitly or with Escape or browser Back. Return focus to the opener and preserve the underlying selection, scroll and unsent message. Direct links and reloads render the standalone page with a return button. Keep the originating location in memory only. Keep visited sections mounted. Separate permissions from basic information, model access from instructions, and deletion from day-to-day actions. Delete only from Advanced after confirmation.

Preserve pending instruction and file edits by agent for the current signed-in administrator in memory. Warn before unloading with unsaved edits. Clear drafts when saved, discarded, deleted, signed out or after a change of access. Compare edits with the server copy before saving. Explain conflicts separately from offline machines.

Use seven destinations in this order. General owns identity and links to the selected agent on the map. Runtime groups health, machine, model connection and limits. Permissions groups access, context sharing and master designation. Making an agent the master always asks first: the dialog says who can talk to it and what it can reach, offers to raise permissions or keep the current ones, and starts on Cancel. Indicate partial success if assignment fails. Workspace keeps instructions, skills and files in one tree with explicit saves. Memory and Routines have their own views. Keep sensitive management actions in Advanced.

Offer assigned tasks and activity as administrator dialogs from the shared detail panel. Link the failed response to its activity record. Manage relationships from Map and Members. Keep entry points tied to the selected agent and restore the originating selection, filters and focus on return. After creation, edit membership in the room. Agent-side room links open accessible rooms. Workspace access follows the existing room/global/local approval model and references registered workspace IDs rather than host paths. Empty states, failure states and retries must remain explicit.


## 10. Agent relationships

The agent overview (`/agents/links`) is the home screen once there are two or more agents: a React Flow map on the left and a side panel on the right. The default layout is radial. Dagre supplies the optional left-to-right layout. Save each person's positions and viewport and restore them on return. Rearrange and Fit remain explicit toolbar actions. Automatic fit leaves room for the toolbar, the zoom controls and the last row's names. On desktop the panel folds and resizes from its left edge with its own stored width; picking something on the map reopens it and pans only when the picked agent would sit outside the map, keeping the zoom. Below `lg` the panel is a bottom sheet and the map refits above it.

The workspace preview includes an `AgentNodeCard` for design studies. The agent map keeps circular nodes at every zoom level.

The map uses a circle carrying its engine's logo, with the name under it (up to two lines, 124px wide). At overview zoom, scale the 12px label inversely in tenths up to 2.5× and use a single truncated line inside the same 124 × 40px reservation. Keep full names in the selection details. Group canvas actions above a low-contrast grid. Count distinct agents the agent can ask directly. The diameter in pixels is `round(40 + 32 × (1 − exp(−count / 9)))`. Keep the centre and text size stable when the count changes. Hover or selection opens a card above the circle with the full name, engine, what it is answering and in which room, and every alert line, each opening its room or item. An unavailable agent has a dashed outline, a greyed logo and no badges. Selection also reads through a semibold name, not only colour or motion.

In the left-to-right layout, a link leaves the asker's right port and enters the answerer's left one. A return link takes a separate lane below. In the radial layout, centre each connected group on the agent with the most outgoing links. Draw links between the nearest points on the circles, separating reciprocal links with opposing curves. Show direction on active, highlighted, hovered and keyboard-focused links. Resting links are still, thin `--color-foreground-subtle` curves; the selected agent's reachable paths turn `--color-foreground`. Only a question running now flows (animated dashes, source to target) in `--color-brand-text`, with three answering dots at its midpoint; a question between room members with no link is drawn dashed while it runs. Under reduced motion the dashes stop and the running line stays a thicker solid. Edges keep a 28px hit area and remain focusable; keyboard focus thickens the stroke. Links are created by dragging from the small right port, which has a 24px grab area (44px on touch), and a drop anywhere on another circle counts; the Add link dialog is the keyboard and touch alternative. The agent uses each peer's public description and the current task to choose help.

Rings around a circle are a deliberate use of teal: they mark the agent's own activity, not health. One ring per circle: a comet (the aurora tokens fading in to `--color-aurora-head`) turns while the agent answers, and the full aurora gradient turns slowly around the selected agent. Without motion both rings stay still. Alert badges use status tokens and differ in shape as well as colour: top right shows the single most urgent item, an issue (`!` on `--color-danger-solid`), then waiting on a person (clock on `--color-warning`), then unread (a smaller `--color-foreground` dot); bottom right shows the queued-task count on a neutral pill. The circle's accessible name repeats its state, alert and queue.

With nothing selected the map uses the full width. Compact counters show outstanding decisions, answering agents and rooms with news. Selecting a link opens its direction and management actions.

Map and Members share `AgentDetails`. Show identity, live status and description first, followed by chat actions, assigned tasks and activity, the latest run, runtime shortcuts, outgoing and incoming relationships and accessible project rooms. Engine, model and machine open Runtime. Permission and workspace rows open their respective sections. Display the count and the other agent's current status in each direction. Opening a related agent changes the selection. Removing a link requires confirmation. The map also shows the reachable count and Members provides a shortcut to the map. Keep the desktop panel resizable with a default width of 320px. Below `lg`, move the selected node's room and alert actions into the bottom sheet so the floating card cannot overlap the map toolbar.

Open a single accessible conversation directly. When several exist, Open chat reveals a chooser. Only an explicit New conversation action creates a room. Settings, new conversations, model, machine, permissions and run history are administrator actions or data. Share the selected agent's run query between the map footer and the panel. Opening the latest run selects that record. View runs filters the list by agent. Follow the same permissions and return behaviour from both tabs.
