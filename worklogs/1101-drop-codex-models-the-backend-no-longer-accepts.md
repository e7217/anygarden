# fix(engines): drop codex models the backend no longer accepts (#1101)

- Commit: `e26c914` (e26c914ba3ec14ab3802baa40a24db62510d0714)
- Author: Changyong Um
- Date: 2026-12-30T10:42:25+09:00
- Issue: #1101

## Situation

The codex-cli catalog still offered `gpt-5.6-sol`, `gpt-5.6-terra` and
`gpt-5.5`. The codex backend now rejects all three for ChatGPT logins, so an
agent that picked one failed every turn. Codex 0.178.0 and 0.180.0 no longer
list them either.

## Task

- Offer only models that answer a live call.
- Keep the default (`gpt-6.2-sol`) and the remaining entries unchanged.

## Action

- `packages/cluster/anygarden/engines/catalog.py`: removed the three entries and
  updated the comments that said they still work.
- `packages/cluster/tests/test_engine_catalog.py`: added the ids to the
  "not offered" test and made the endpoint test compare the whole model list.
- `packages/cluster/docs/agent/examples/profiles/tech-lead.yaml`: moved the
  example from `gpt-5.5` to `gpt-6.2-sol`.
- `packages/cluster/CHANGELOG.md`: noted the removal under Changed.

## Decisions

- **Remove instead of flagging**: this follows #692, which removed models for the
  same reason. The settings screen still shows an agent's current model when the
  catalog lacks it, so pinned agents stay visible and editable.
- **No automatic migration**: a pinned model is an explicit choice, and the
  agent was already failing, so the operator picks the replacement.
- **Keep `gpt-5.6-luna`**: codex still lists it and it answered a live call.

## Result

- Live `codex exec` calls on codex 0.180.0 (2026-12-30): the three removed ids
  failed with "not supported when using Codex with a ChatGPT account"; the nine
  remaining models answered.
- `test_engine_catalog.py`, `test_agent_creation_consistency.py` and
  `test_codex_cli.py`: 65 passed.
