# feat(engines): offer gpt-6.3-astra on the codex-cli engine (#1085)

- Commit: `1eafbe7` (1eafbe71dbfd994e598ad3ac74902220c4e0e1ff)
- Author: Changyong Um
- Date: 2026-12-13T17:55:53+09:00
- Issue: #1085

## Situation

codex 0.177.4 introduced GPT-6.3 Astra as the top-listed model, described as
its "most capable and intuitive model". The codex-cli engine catalog did not yet
include it, so users on 0.177.4+ had no way to select it through Anygarden.
GPT-6.2 Sol remained the default, though it was no longer the frontier option.

## Task

- Add `gpt-6.3-astra` to the codex-cli engine catalog with the full low–ultra
  reasoning level set.
- Keep `gpt-6.2-sol` as the default model (astra is the frontier tier; older
  codex installs on 0.170.x would fail with it).
- Do **not** expose codex's new `persistent` reasoning mode (which keeps a job
  running for up to 24 hours) until it is reconciled with the turn timeout and
  report flow.
- Require codex ≥ 0.177.0 (0.170.0 returns "not supported when using Codex
  with a ChatGPT account" for 6.3 ids).
- Update CHANGELOG and tests.

## Action

- `packages/cluster/anygarden/engines/catalog.py` (line ~121–155): added a new
  `EngineModel` entry for `gpt-6.3-astra` with
  `reasoning_levels=("low", "medium", "high", "xhigh", "max", "ultra")` as the
  first model in the codex-cli `models` tuple; added an inline comment block
  explaining the live verification, the minimum codex version, and the rationale
  for omitting `persistent`.
- `packages/cluster/CHANGELOG.md`: added a release note for `gpt-6.3-astra`
  under the Unreleased / Added section, noting codex 0.177.0 minimum and the
  deferred `persistent` level.
- `packages/cluster/tests/test_engine_catalog.py`: extended `test_is_valid_model`
  and `test_is_valid_reasoning_effort` to cover `gpt-6.3-astra` (ultra accepted,
  persistent and minimal rejected); extended `TestEngineModelsEndpoint` to assert
  `gpt-6.3-astra` appears first in the model list and that `ultra` is present
  while `minimal` and `persistent` are absent.

## Decisions

- **Keep gpt-6.2-sol as default**: astra is the frontier/expensive tier and
  fail every turn on machines still running codex 0.170.x ("not supported when
  using Codex with a ChatGPT account"). Changing the default also moves every
  agent with `model=None`, so sol stays and astra is a per-agent choice.
- **Omit `persistent` reasoning level**: codex 0.177.4 does advertise
  `persistent` for GPT-6.3 Astra, but it starts a job that may run for up to
  24 hours. How that interacts with Anygarden's idle turn timeout (#892) and
  the report flow has not been checked, so the level stays out of the catalog
  until it is (unclear from available context how codex streams progress in
  this mode).
- **Minimum codex version 0.177.0**: 0.170.0 rejects the 6.3 model ids outright;
  0.171–0.176 were not tested and are marked as untested in the changelog. Any
  machine on those versions would need an upgrade.
- **Assumption to revisit**: once a `persistent` turn is run end to end through
  an agent and fits the timeout/report flow, add it to the model's levels.

## Result

- `gpt-6.3-astra` is now selectable on the codex-cli engine for users running
  codex ≥ 0.177.0, with reasoning levels low through ultra.
- `persistent` is intentionally absent and documented as a future addition.
- `tests/test_engine_catalog.py`, `test_agent_creation_consistency.py` and
  `test_codex_cli.py` pass (64 tests). The model was live-called with
  `codex exec` (0.177.4: low/ultra/persistent OK, minimal 400; 0.170.0
  rejected). Not yet run through a live agent turn.
- `gpt-6.2-sol` remains the default; existing deployments are unaffected.
