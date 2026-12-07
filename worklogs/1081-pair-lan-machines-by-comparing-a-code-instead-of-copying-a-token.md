# feat(machines): pair LAN machines by comparing a code instead of copying a token (#1081)

- Commit: `6fa21b4` (6fa21b4c73aba90664023b920cecd3f55d3a3351)
- Author: Changyong Um
- Date: 2026-12-07T16:04:21+09:00
- PR: #1081

## Situation

Adding a machine meant creating it in the web UI, then carrying the server URL, machine ID and a one-time token (or an `agmachine1.` code) to the new computer's terminal (`MachineConnectionDialog`, `anygarden machine connect`). Users had to understand URLs and tokens, and copying them was the main hurdle on first use. Nothing let a machine find a server on the same network.

## Task

- Same-LAN machines find the server (mDNS) and ask to connect; no token copying.
- Trust stays human-confirmed: a six-digit code shown on both sides that a man in the middle cannot forge.
- A machine is created only when **both** the person at the machine confirms the code (terminal y/N) and an admin approves (web, or `anygarden pairing approve <code>` with an admin-scope API key).
- Opt-in (off by default), no advertising on loopback binds, unauthenticated endpoints bounded.
- Keep the existing manual connection paths unchanged.

## Action

- `packages/cluster/anygarden/machine/pairing_crypto.py` — X25519 keypairs; commitment `SHA256(label‖A‖Nm)`; code `SHA256(label‖A‖B‖Nm‖Ns)` mod 10⁶; HKDF session key over the X25519 secret bound to the request ID and both public keys; AES-GCM seal/open with the request ID as AAD.
- `packages/cluster/anygarden/machine_pairing/service.py` — in-memory `PairingService`: create → reveal (commitment mismatch drops the request) → `confirm` (machine) / `approve` (admin) in either order → `take_approved` once. TTL 5 min, 2 pending per address, 5 creates/min per address, 20 in total, `find_by_code`.
- `packages/cluster/anygarden/api/v1/machine_pairing.py` — machine side (no auth, 404 `PAIRING_DISABLED` while off): `POST /api/v1/machine-pairing/requests`, `…/{id}/reveal`, `…/{id}/confirm`, `GET …/{id}` (creates machine + token at collection and returns it sealed), `DELETE …/{id}`. Admin side (`get_infra_admin_identity`, admin-scope keys only): `GET /pending`, `POST /pending/{id}/approve|reject`, `POST /approve-by-code`, `GET|PUT /settings`.
- `packages/cluster/anygarden/api/v1/machines.py` — `create_machine_with_token` extracted and shared with web registration.
- `packages/cluster/anygarden/dependencies.py` — `get_infra_admin_identity`: admin, and an API key must have the `admin` scope.
- `packages/cluster/anygarden/machine_pairing/settings.py` — `server_settings` key `machine_pairing` `{enabled}`; `advertiser.py` — `AsyncZeroconf` record `_anygarden._tcp` with `v`, `id`, `name`, `scheme` only; skipped on loopback; started from lifespan in `app.py` when enabled and toggled by `PUT /settings`.
- `packages/cluster/anygarden/machine/discovery.py` — 3 s browse, parse record, rank addresses on a subnet this computer shares first, then TCP-probe for reachability.
- `packages/cluster/anygarden/machine/pairing_client.py` + `machine/cli.py` — `anygarden machine pair [--server] [--name] [--replace]`; `run` pairs on the spot when nothing is saved and stdin is a TTY (otherwise the old error, now pointing to `pair`). The code prompt defaults to N; N cancels the request on the server.
- `packages/cluster/anygarden/pairing_cli.py` + `cli.py` — `anygarden pairing list|approve|reject|status|enable|disable` over REST with `ANYGARDEN_API_KEY`.
- Frontend — `MachinePairingSection.tsx` (switch, advertising/loopback notice, code cards, approve/reject), `useMachinePairing.ts` (3 s polling, 15 s for the sidebar badge), `SidebarAdminMenu.tsx` / `Sidebar.tsx` waiting count, ko/en strings.
- `zeroconf>=0.131` added to the machine extra (the server extra includes it); `PAIRING_*` codes in `errors.py`, `docs/api.md`, `tests/test_api_errors.py`; NODE-19..24 in `docs/requirements.md`.

## Decisions

- **Trust check** — options: approve button only; code from both key fingerprints; commit-then-reveal code. Approve-only cannot tell a fake server or fake machine apart, and a fingerprint-only code can be matched by trying ~10⁶ keys offline. Commit-then-reveal (machine commits before seeing the server nonce, reveals after) leaves a 10⁻⁶ chance per attempt at the same UX cost.
- **Machine-side confirmation** — admin approval alone lets an attacker who advertises a look-alike server approve its own request and drive agents on the victim machine, so the terminal must confirm too; both flags are required, in either order. Code entry (passkey) was rejected as a more complex protocol for the same guarantee.
- **Terminal approval for admins** — reuses the REST API with an `admin`-scope personal key instead of DB access (requests live in process memory) or a new local control channel. Placed at top-level `anygarden pairing` so a server-only install does not need the machine extra.
- **In-memory requests** — no migration for 5-minute data; assumes a single API process (integrated node enforces one worker). Revisit if multi-worker deployments become supported.
- **Machine created at collection** — an approved request that is never collected leaves no orphan machine.
- **Address choice** — found during live testing: the record lists container bridges (`172.17.0.1`) first; from another computer that would dial its own bridge, so discovery prefers a shared subnet and probes reachability.
- Out of scope: federation auto-discovery, QR invites, TLS for `ws://` after pairing.

## Result

- New tests: crypto, service, API end to end through the machine client, advertiser, machine CLI, admin CLI, vitest for the section and badge. Full cluster pytest 4823 passed; full vitest 1399 passed; `npm run build` OK; NODE-19..24 covered.
- Live check on an isolated node (`--host 0.0.0.0`): real mDNS discovery, matching code `471 537` on both sides, terminal y, `anygarden pairing approve` → connection saved, `machine run` came online owned by the approving admin.
- Not verified: a second physical computer, Docker bridge networking, WSL2/Windows firewall. Admins need a web session once to issue the API key.
