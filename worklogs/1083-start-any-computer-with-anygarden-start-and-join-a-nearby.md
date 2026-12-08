# feat(node): start any computer with `anygarden start` and join a nearby server with one approval (#1083)

- Commit: `fa5cf89` (fa5cf8949aaa167b6282b3676ffe84872d22370a)
- Author: Changyong Um
- Date: 2026-12-08T11:19:00+09:00
- PR: — (issue #1083)

## Situation

Installing anygarden previously required choosing between extras (`anygarden[server]`, `anygarden[agent]`) depending on the intended role, and there was no mechanism for a freshly started node to discover or connect to a server already running on the same LAN. A user setting up a second computer had to manually configure pairing using tokens. Additionally, `anygarden start` defaulted to `127.0.0.1`, making the node unreachable from other machines without an explicit `--host` override.

## Task

- Make `uv tool install anygarden` produce a fully functional install regardless of role (server, machine daemon, agent runtime); retire the extras as empty aliases.
- Change `anygarden start` to bind `0.0.0.0` by default (unless `--host` or config override) and print LAN-accessible URLs after startup.
- On a new node's first interactive `anygarden start`, detect nearby servers via LAN discovery and prompt "join \<server\> / new server"; skip with `--no-join`.
- Joining pairs over the LAN (#1081), saves a machine link (#848), and writes `node-role.json` so the question is never asked again.
- Allow a running node to join a server from its web UI (Machines page: nearby list, address field, wait for approval); hide servers it already serves; leave its own agents and rooms untouched.
- Show "this computer runs agents for \<server\>" with a link in place of the sign-up prompt for joined nodes without an account.
- Let `anygarden pairing` read a local admin token written to the node's data dir at each start, so it needs no API key on the node's computer.
- Document the feature in three READMEs and `machine/operations.md`; add requirements NODE-22..30.

## Action

- **`packages/cluster/anygarden/node/join.py`** (new, 225 lines): `first_run()` checks `is_new_node()` (no DB, no machine links), runs LAN discovery, calls `_choose()` for interactive selection, runs `run_pairing()` from #1081, saves the connection via `save_link()`, and writes `node_role.save()`. `JoinJobs` / `JoinJob` provide async background pairing for the web UI path (start → poll → cancel).
- **`packages/cluster/anygarden/node/role.py`** (new, 46 lines): `NodeRole` frozen dataclass (`role: "server"|"joined"`, `server_name`, `server_url`), `load()`/`save()` with `node-role.json`.
- **`packages/cluster/anygarden/machine_pairing/local_admin.py`** (new, 41 lines): `issue()` writes a random token to `<data-dir>/local-admin.token` on each start; `read()` retrieves it; `matches()` uses `hmac.compare_digest` for constant-time comparison.
- **`packages/cluster/anygarden/cli.py`**: Added `--no-join` flag; default `config.host = "0.0.0.0"` when no override and not set in config (comment `#1083`); calls `first_run(data_dir, interactive=...)` before server start; prints LAN URLs after startup via `advertise_addresses()`.
- **`packages/cluster/anygarden/pairing_cli.py`**: Updated to read local admin token so `anygarden pairing` works from the node's computer without an external API key.
- **`packages/cluster/frontend/src/components/JoinServerDialog.tsx`** (new, 192 lines): Dialog with `searching → choose → job` steps; polls `readJoin()` every 2 s while waiting; cancels on close.
- **`packages/cluster/frontend/src/components/JoinedNodeNotice.tsx`** (new, 39 lines): Banner shown instead of sign-up for joined nodes without an account.
- **`packages/cluster/frontend/src/components/MachineLinksSection.tsx`**: "Join" is the primary action and opens `JoinServerDialog`; pasting an `agmachine1.` code became a secondary "Connect with a code instead" link; each link has an Open button for the other server's web UI.
- **`packages/cluster/frontend/src/hooks/useMachineLinks.ts`**: Added `findNearby`, `startJoin`, `readJoin`, `cancelJoin` hooks backed by the new `/api/v1/machine-links/join/*` endpoints.
- **`packages/cluster/anygarden/api/v1/machine_links.py`**: `GET /nearby` (hides this node and servers it already serves), `POST /join`, `GET|DELETE /join/{id}`.
- **`packages/cluster/anygarden/machine_pairing/service.py`, `machine/cli.py`, `machine/pairing_client.py`**: issuance needs only `approved_by`; `run_pairing()` sends `confirm` itself for older servers; the machine CLI no longer asks y/N and skips the question when one server is found.
- **`packages/cluster/anygarden/machine_pairing/settings.py`**: pairing defaults to on when `local_node_data_dir` is set.
- **`packages/cluster/anygarden/dependencies.py`**: `get_infra_admin_identity` accepts `X-Anygarden-Local-Admin` and acts as the first active admin.
- **`packages/cluster/anygarden/auth/routes.py`**: `/auth/setup` adds `joined` (omitted when absent so existing clients see the same body).
- **`packages/cluster/pyproject.toml`**: Collapsed extras to empty aliases; server/agent/machine deps promoted to default.
- **Tests**: `test_node_join.py` (204 lines), `test_local_admin_token.py` (25 lines), `test_machine_links.py` (104 lines), plus updates to `test_pairing_cli.py`, `test_cli_pair.py`, `test_machine_pairing_api.py`, and `test_machine_pairing_service.py`.

## Decisions

The user set the priority: usability first, security minimized where it costs visible steps. Invisible protections from #1081 (commit-reveal code, sealed token, rate limits, TTL) stay.

- **How a second computer joins** — options: machine daemon only; node kept + machine link (#848); move the node's data into the server. Chosen: node + link, because it covers both "join at first start" and "ran on its own, joins later" with one path and can be undone by disconnecting. Cost accepted: two web UIs, handled by the joined-node notice and Open links. Data migration was left out as too large.
- **Where the question lives** — a separate `anygarden join` command vs. asking on `anygarden start`. Chosen: ask once on the first interactive start of a new node (no DB, no links), saved in `node-role.json`. Non-TTY starts (systemd, Docker) never ask, and `--no-join` turns it off.
- **Machine y/N removed** — #1081 added it against a look-alike server on the LAN. Dropped at the user's request; one admin approval remains, and the code stays visible for anyone who wants to compare. Revisit if public-network use or a wrong auto-placement is reported.
- **Default bind 0.0.0.0 for `anygarden start`** — so other computers can reach the main node without options; the login page is exposed to the LAN as an accepted cost. A host from `--host` or the config file still wins; `anygarden server` is unchanged.
- **Keyless terminal approval** — a token file in the data folder (0600, new on each start), not "trust loopback", because behind a reverse proxy every request looks like loopback. Reading the data folder already means controlling the node.
- **Single install** — everything moved into base dependencies; extras kept empty so `anygarden[server,agent]` (node self-update), `anygarden[machine]` (install manifests) and old docs keep working.

## Result

- Full cluster pytest 4843 passed; full vitest 1404 passed; `npm run build` OK; NODE-19..30 covered.
- Live check with three nodes on one host: A (main, no options) bound 0.0.0.0 with pairing on; fresh B's first `anygarden start` found A, chose join, `anygarden pairing approve 578356` on A with no key, B came online on A and B's login page pointed to A. Independent C (own account and project) listed A and B, hid itself, joined A from its web API, link connected, C's project untouched.
- Fix found during the live check: the nearby list still offered a server the node already served; now hidden.
- Not verified: a second physical computer, Docker bridge networking, WSL2/Windows firewall.
