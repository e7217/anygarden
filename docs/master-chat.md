# Master chat

The master chat (#1073) is a chat window that stays in the bottom-right corner of every signed-in page. It talks to one agent that an admin chooses, the **master**. Each user gets their own DM with that agent, so conversations are private and run in parallel: turns are serialized per room, and every user has a different room.

## Choosing the master

1. Open the agent's settings (sidebar agent menu → Settings, or Machines and agents).
2. Under **Master chat**, choose **Make master**.
3. Leave **Also turn on workspace tools and set the permission tier to trusted** checked unless you have a reason not to.
   - Workspace tools let the master create rooms, assign work and look things up for the person writing to it.
   - Codex agents need the `trusted` tier, or their MCP tools are blocked without any error.

Only one agent is the master at a time. Choosing another agent replaces it, and **Stop being master** clears it. With no master, members see no launcher. Admins see one that points to this setting.

## What the master can do

The master is an ordinary agent in an ordinary DM, so the agent's AGENTS.md, skills, engine and machine apply as usual. Workspace tools act **with the rights of the person who wrote to it**, and actions that need approval still post an approval card. Making an agent the master does not give anyone more rights.

A useful AGENTS.md for a master says what it is for. For example: "You are the guide for this workspace. Answer questions about projects, rooms and agents with `workspace_query`, and hand work to the right agent or room instead of doing it yourself."

## How it behaves

- The first time a user opens the chat, the server finds that user's oldest open DM with the master or creates one (`POST /api/v1/master-chat/room`). The DM also appears in the sidebar, and **Open in full view** opens it as a normal room.
- On desktop, drag the panel's left edge, top edge or top-left corner to resize it. The size is kept in the browser, and double-clicking a handle restores the default. The edge handles also take the arrow keys, Home and End.
- The chat connects only while the panel is open. If the same DM is open as the page itself, the panel says so instead of opening a second connection.
- If the master's machine is offline, the panel says the agent cannot answer until it is back.

## API

| Method and path | Who | What |
|---|---|---|
| `GET /api/v1/master-chat` | signed-in users | `{agent, room_id, can_designate}`. Never creates a room |
| `POST /api/v1/master-chat/room` | signed-in users | This user's DM with the master, made on first use. `409 MASTER_NOT_SET` when none is chosen |
| `PUT /api/v1/master-chat/settings` | admins | `{agent_id}` chooses the master, or `null` clears it |
