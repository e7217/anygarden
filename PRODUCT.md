# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary: an individual developer** who runs Anygarden on their own computer, hands work to several AI coding agents, and comes back to check on it. They are comfortable with a terminal and already use an engine CLI such as Codex.

**The product must be able to grow from there.** The same workspace extends to a small team, more computers and outside guests when the person needs it. When the two conflict, design the default for one person working alone. Members, roles, invitations and node collaboration stay available and appear when they become relevant.

People who do not know what an engine, a model or a terminal is are not the primary target (inferred from choosing the developer first). First use should still be simple for the developer.

## Product Purpose

Anygarden is a self-hosted workspace where a person and AI coding agents work in the same rooms. The person asks once; agents read the conversation, use files, ask each other, and report back.

It succeeds when:

- A new user goes from sign-up to a first agent reply without having to configure anything that has a working default.
- One request is enough for several agents to divide the work and return a single answer.
- Work continues while the person is away, and on return they can tell what finished, what failed and what needs them.

## Positioning

An engine CLI gives one person one agent in one session. Anygarden adds two things, and surfaces should lead with them:

1. **Agents work with each other.** An agent asks the teammates it is linked to, from any room, and brings their answers back. The person can follow or stop the whole chain.
2. **Work can be left running.** Routines run on a schedule. Goals repeat attempts against a measured score until a stated end condition.

Seeing everything in one place and running agents on any machine support these two. They are not the headline.

## Operating Context

- Installed with `uv tool install anygarden`, started with `anygarden start`, opened in a browser. Data stays in `~/.anygarden` on that computer.
- The first account becomes the administrator. A person working alone is therefore usually the administrator too.
- Agents run through an engine CLI that the user installs and signs in to: Codex, or Pi with the user's own model endpoint. Sign-in and usage limits belong to the engine, outside Anygarden's control.
- Agents run on this computer or on others that joined it. Another computer on the same network can ask to join with one approval.
- Typical loop: ask in a room, let agents work for minutes or hours, then return to an answer, a question, an approval request or a failure.
- Used in a browser. Desktop and phone layouts are both supported.

## Capabilities and Constraints

- **Mentions decide who answers.** In a room with two or more agents, nobody answers a person's message without a mention. `@everyone` calls all of them. A direct chat needs no mention.
- **Links decide who can ask whom.** Links between agents are one-way and are managed on the map.
- **External actions wait for approval.** They run at most once after an explicit approval, and never after a rejection.
- **Goals** may have a token budget, but none is set by default. When a score reaches its target, a person confirms the result unless a trusted external evaluation is used.
- **One master agent** can be designated by an administrator. Every signed-in user can talk to it.
- Korean and English are both first-class. Schedules follow the time zone of the person who created them.
- Real work is slow and can fail: turns may run for many minutes, machines go offline, and delivery can be unconfirmed. Surfaces must handle these as normal states.

### Terminology

| Concept | Korean | English | Do not use |
| --- | --- | --- | --- |
| Room | 룸 | Room | 방, 대화방 |
| Scheduled repeating work | 루틴 | Routine | |
| Metric-driven improvement | 목표 | Goal | 캠페인 / Campaign (code and API only) |

### Undecided

- What a person sees first as they move from working alone to working with a team.
- Whether agent-to-agent work or long-running work comes first when one surface has room for only one.

## Brand Commitments

- Name: **Anygarden**. The package and command are lowercase `anygarden`.
- The mark and lockups in `docs/assets/brand/`.
- Current one-line description: "A shared workspace where people and AI coding agents work as a team."
- Voice: short and factual. Say what happened and what the person can do next.

## Evidence on Hand

- Product screenshots: `docs/assets/room.png`, `docs/assets/overview.png`.
- Requirement catalogue with the checks behind each item: `docs/requirements.md`.
- Open source under Apache-2.0, published on PyPI and GitHub.
- There are no testimonials, customer names, usage numbers or user studies. Reviews so far were done by simulated users and the maintainer. Do not present them as user research.

## Product Principles

1. **Start from working defaults.** A setting that works without a decision stays out of the way. A name is enough to create an agent and start talking to it.
2. **Use text only when nothing else will do.** Try an icon, a status mark, a count, placement or a better default first. Explain when the person has to act, when something is risky, or when it cannot be undone. Unfamiliar actions, and actions that cost money or start an agent, keep a short label beside the icon.
3. **Show the state as it is.** Failed, waiting, stopped and unconfirmed are shown as such, with the reason and the next step. Uncertainty is shown as uncertainty.
4. **Prefer ease of use over added security steps.** Setup assumes the person's own trusted network, so connecting and starting take as few steps as possible. Ask for confirmation when an action cannot be undone or widens what an agent can access. This is not a reason to weaken existing access checks.
5. **Grow on demand.** Features for teams, several machines and outside collaborators must not add steps for a person working alone.

## Accessibility & Inclusion

- WCAG AA text contrast in the light and dark themes, with visible keyboard focus.
- State is never conveyed by colour alone. Icon-only controls have an accessible name and a tooltip.
- Reduced-motion settings are respected.
- Touch targets are 44px on phones and coarse pointers.
- Do not add a skip-to-content link. This was an explicit product decision.
