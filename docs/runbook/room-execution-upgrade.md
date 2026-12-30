# Room execution upgrade

Normal `codex-cli` and `pi-cli` room turns now run through
`LocalExecutionManager`, the process supervision and receipt implementation also
used by federation. CLI registration binds the private launch selection before
submission. Existing room wake policy, delegation, room queries, ambient context,
identity/memory/roster prompts, typing and lifecycle handling remain in place.

## Configuration and permissions

The room registration factory selects local room runtime classes. This option is
not a federation payload field. Federation still constructs ordinary Invocation
and isolated runtimes, rejects trusted permissions and external workspace writes,
and suppresses user configuration/skills as before.

Local Codex keeps the effective `CODEX_HOME` staged by the machine, or its existing
host-home fallback. OAuth, config.toml MCP definitions, skills and rules continue
to be read by the installed CLI. No auth/config files are rewritten. Permission
tiers retain the existing native sandbox and approval mapping, including trusted.
A selected native provider is passed as a structured config override. An omitted
Codex model retains the prior adapter default.

Local Pi keeps settings/auth/models under the agent root `.pi/agent` and sessions
under the agent root `sessions`; installation assets are resolved by Pi itself.
Native API-key providers require [per-agent Pi authentication](pi-native-auth.md);
a successful login in the machine user's default Pi directory is insufficient.
Local skills, context files, prompt templates and extensions remain enabled.
Restricted Pi turns select the read/grep/find/ls tool set. Pi does not provide an
OS sandbox; this is not an external-workspace isolation guarantee. The common
capability report continues to advertise no workspace enforcement.

Provider credentials enter through private stdin and are merged into only the
engine child's environment. The parent environment is not mutated. The server
transport token and private endpoint CONFIG/KEY are removed; the separately
staged self-MCP credential remains available. Endpoint key selection, Pi auth
conflict detection and managed-model file preservation still apply in room mode.

## Sessions and upgrade behavior

New receipts and native handles live under `.anygarden-execution/<engine>` inside
the agent root. Session identity includes agent, authority, room, thread,
workspace, permission tier, launch generation, provider/model and endpoint
revision. A process restart with unchanged selection resumes its stored handle.
Changing one of these boundaries starts a different session. A failed or unknown
turn is never automatically retried in a fresh native session.

Pi resumes a stored handle with `--session <id>`. Before #714 the runtime passed
`--resume <id>`; in Pi 0.85.1 `--resume` is a bare flag that opens the interactive
session selector, so every second turn in a conversation ended as
`unknown / missing_terminal_event` without an answer.

### Recovering a scope blocked by an `unknown` receipt

An `unknown` outcome means the runtime cannot prove whether the engine applied
the turn. The manager therefore fences that session scope: later turns in the
same scope fail with `POLICY_DENIED` before launching the engine, even while the
agent process stays Online. This fence is intentional and is not cleared in place.

To recover, stop the agent and start it again (the agent settings Stop and Start
actions, or the lifecycle API). A stop advances the agent's launch generation, and
the generation is part of the session scope, so the next turn opens a new scope
and a new native session. The fenced receipt and its events remain in
`.anygarden-execution/<engine>` as evidence. The new session does not carry
over the blocked session's native history, and the uncertain turn is not
replayed: resend any request that still needs an answer. Do not delete the
receipt database to clear a fence, because that also discards the evidence and
the other scopes' native handles.

Old Codex `.anygarden-engine-sessions.json` maps rooms to handles without recording
provider/model. At most once per room, the upgrade can import a handle when all
of the following are true:

- This is a root-room turn with no direct endpoint.
- Exactly one bounded native session file in the effective Codex home matches its
  UUID; its session metadata confirms that ID, workspace and selected provider.
- Its last turn-context model matches the current effective model.

If metadata is absent, ambiguous, too large to inspect, or incompatible, original
files are preserved and a new session starts. Starting directly with an endpoint
also consumes the old room import opportunity without importing it: later
turning that endpoint off cannot resurrect the old session. Native sessions
already migrated into the scoped manager store do not require another import.
Thus legacy continuation is guaranteed only for metadata-confirmed compatibility.

## Usage and cancellation

Each runtime run owns its measured usage accumulator. Pi sums measured assistant
message usage; invalid/missing token values do not become a measured zero.
Received tokens survive provider errors, abnormal exits, timeout and cancellation,
including process-tree cleanup. The room supervisor emits those measurements on
its existing terminal lifecycle frame. Existing neutral usage-ledger and budget
consumers remain unchanged; this does not add ledger idempotency.

## Validation limits

The room regressions call actual CLI registration, wake policy, supervisor,
manager, subprocess collectors and lifecycle handling, using fake executables.
Direct endpoint tests make HTTP requests only to loopback responders. They cover
Responses for Codex and Pi, and Chat Completions for Pi. Installed CLI version
checks are separate evidence; fake CLI HTTP tests do not demonstrate an installed
CLI completing a model turn. No real provider, deployment, production database
write or merge is part of this change.

## CLI version handling

The Pi adapter accepts an exact verified version. The Codex adapter reads
`codex --version` once when an agent starts, uses it to separate session state,
and attempts execution regardless of the reported version:

| Engine | Supported versions | Package |
|---|---|---|
| `pi-cli` | `1.12.0` | `@earendil-works/pi-coding-agent` |
| `codex-cli` | No version gate; latest CLI is attempted | `@openai/codex` |

The source of truth is `SUPPORTED_VERSIONS` in
`anygarden/agent/runtime/execution/{pi,codex}.py`; the server catalog mirrors it
(`GET /api/v1/agents/engines/{engine}/models` → `supported_versions`) and a test
keeps the two in sync.

An unsupported Pi version fails before a model request with
`UNSUPPORTED_RUNTIME`, and the *Create Agent on Machine* dialog warns about it.
Codex version drift does not block a turn; an incompatible CLI command or event
stream is reported through the ordinary engine failure path. The machine's
*Update engine* action installs the latest Codex CLI.

### Managed Pi install (#688)

Pi agents no longer use the `pi` that happens to be first on `PATH`. The machine
daemon owns a private, version-pinned install:

```
~/.anygarden/engines/pi-cli/<pinned version>/node_modules/.bin/pi
```

- **Provisioning.** When a machine daemon or an integrated node
  (`anygarden start`) starts without the managed install, and the machine
  already uses Pi (a global `pi`, or a managed install of an earlier version)
  or sets `ANYGARDEN_MANAGED_PI=1`, it runs
  `npm install --prefix <that dir> @earendil-works/pi-coding-agent@<pinned>`.
  A failure is only logged; the daemon or node still starts.
  `ANYGARDEN_MANAGED_PI=0` disables this.
- **Upgrading an integrated node** that has an earlier managed Pi: the web UI
  is up at once, and agents start when the new Pi is installed, or after
  60 seconds at the latest. If the install failed, Pi agents don't answer until
  **Update engine** succeeds and they are restarted.
- **Update engine** for Pi (re)installs the pinned version into the managed
  prefix. It never installs `@latest` globally, and it doesn't touch the
  operator's own `pi`.
- **Detection** advertises `pi-cli` from the managed install. A global `pi` is
  considered only with `ANYGARDEN_PI_USE_PATH=1` in the daemon environment.
- **Agents** receive the managed path as `ANYGARDEN_PI_EXECUTABLE`. Without it,
  and without `ANYGARDEN_PI_USE_PATH=1`, a Pi agent refuses to start with
  "managed Pi install is missing". There is no silent `PATH` fallback. Setting
  `ANYGARDEN_PI_EXECUTABLE` in the daemon environment overrides the managed path.
- **Air-gapped nodes.** Pre-seed the prefix, for example
  `npm install --prefix ~/.anygarden/engines/pi-cli/1.12.0 <local tarball or registry package>`,
  or point `ANYGARDEN_MANAGED_ENGINES_DIR` at a pre-populated root.

Operators can upgrade their own global `pi` freely. Moving agents to a new Pi
release is a code change: bump `PI_PINNED_VERSION` (machine) and `ENGINE_VERSION`
(agent) together, which a test enforces. The new version installs into its own
directory next to the old one.

Pi's own MCP support (1.x) stays off: agents run with `--no-mcp`, so servers in
the agent's `.pi/agent/mcp.json` are not started. Pi agents reach anygarden's
tools through the bundled extension instead.

For Pi, supporting a new release remains a pinned-version code change. For
Codex, test new releases against the JSON event stream, isolation flags and
config schema; an untested version can still be attempted.
