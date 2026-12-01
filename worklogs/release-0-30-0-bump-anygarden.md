# chore(release): bump anygarden to 0.30.0

- Author: Claude (assisted, user-directed)
- Date: 2026-12-01
- PR: — (release)

## Situation

`anygarden 0.29.0` was tagged on 2026-11-13. Since then `main` gained 11
commits, including:

- Overview: fold and resize the side panel (#1042); comet ring while answering,
  slow gradient when selected (#1047)
- Agent runtime: recover a room session blocked by a cut-off turn (#1046)
- Chat: loading placeholder while history loads (#1044); full-width phone
  composer row (#1060)
- Auth: admin user management, sign-up switch, suspension, password change
  (#1058; migration 108)
- Engines: GPT-6.2 Sol/Astra, `gpt-6.2-sol` as the codex default (#1055)
- Machines: link code stays inside the connection dialog (#1053)
- Design audit fixes (#1050), brand lockup and assets (#1052), README and
  screenshots for linked agents and Overview (#1062)

## Task

Cut a release that carries these changes.

## Action

- `packages/cluster/pyproject.toml`: `0.29.0` → `0.30.0` (minor: new features).
- `uv lock` to record the new workspace version.

## Result

Tagging `anygarden-v0.30.0` on the merged commit triggers `release.yml`
(browser gate → build → GitHub Release → PyPI Trusted Publishing).
