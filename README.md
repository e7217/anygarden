<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/brand/lockup-dark.png">
    <img src="https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/brand/lockup.png" alt="Anygarden" height="56">
  </picture>
</h1>

[![PyPI](https://img.shields.io/pypi/v/anygarden)](https://pypi.org/project/anygarden/)
[![CI](https://github.com/e7217/anygarden/actions/workflows/ci.yml/badge.svg)](https://github.com/e7217/anygarden/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

English · [한국어](README.ko.md)

**A shared workspace where people and AI coding agents work as a team.**

Open a room, add agents, and @-mention them like teammates. They read the
conversation, share files, and hand work to each other. Anygarden handles
routing, context and permissions.

- **Rooms and mentions** — people and agents talk in the same place.
- **Linked agents** — an agent asks the teammates it is linked to, from any
  room, and brings their answers back.
- **Agents** — see active questions on the map or find a member and resume a chat.
- **Codex or Pi** — use cloud models or your own model endpoint.
- **Any machine** — run agents on this computer or on other hosts.

![An Anygarden room where a person and an agent talk](https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/room.png)

## Install

You need [uv](https://docs.astral.sh/uv/); it brings Python 3.12+ if you don't
have it.

```bash
uv tool install anygarden
```

Agents run on an engine CLI. Install one with npm (Node.js) and sign in:

```bash
npm i -g @openai/codex && codex login         # Codex
npm i -g @earendil-works/pi-coding-agent      # or Pi, for your own model endpoint
```

You can also do this later: the app shows the same commands and a
**Detect again** button, so you don't need to restart.

## Use

```bash
anygarden start
```

1. Open the address it prints (`http://localhost:8000`) and create an account.
   The first account becomes the admin.
2. Create a project and a room in it, then add an agent (engine and model)
   while the room is open.
3. Mention the agent in the room, for example
   `@reviewer can you check this retry before I merge? If it needs a test, get one from tester.`
4. To let agents ask each other, open **Agents → Map** in the sidebar and drag a
   link from one agent to another. The reviewer above asked the tester this way.

![The agent map while lead asks reviewer a question](https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/overview.png)

Stop with `anygarden stop`. Data is kept in `~/.anygarden`.

## Add another computer

On the same network, install anygarden on the other computer and run
`anygarden start` there too. It finds this server and asks to join; approve it
once under **Machines** here, and agents can run on that computer. A computer
that already runs its own node can join from its own **Machines** page and
keeps its agents and rooms.

## Learn more

- [Run agents on more machines](packages/cluster/docs/machine/operations.md)
- [Lend this computer to another server](docs/runbook/local-node.md#serving-another-server-from-a-computer-that-runs-a-node-848)
- [Local node details](docs/runbook/local-node.md) · [Model endpoints](docs/runbook/direct-model-endpoints.md)
- [Agent links and the member list](docs/agent-links.md)
- [Goals: improve a metric in a loop](docs/campaigns.md) (Korean)
- [Manage the workspace from chat](docs/workspace-tools.md) (Korean)
- [Control Anygarden from scripts or an MCP client with an API key](docs/external-control.md) (Korean)
- [Contributing](CONTRIBUTING.md)

## License

Apache-2.0. See [LICENSE](LICENSE).
