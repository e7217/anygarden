"""Approve pairing from the node's own computer without an API key (#1083).

Each start of an integrated node writes a fresh random token to
``<data-dir>/local-admin.token`` (private to the account running the node).
``anygarden pairing`` on that computer reads it and sends it in a header;
the pairing admin endpoints accept it and act as the node's first admin.
Being able to read the node's data directory already means control of the
node, so this adds no new reach.
"""

from __future__ import annotations

import hmac
import secrets
from pathlib import Path

from anygarden.machine.config import _write_private

TOKEN_FILENAME = "local-admin.token"
HEADER = "X-Anygarden-Local-Admin"


def token_path(data_dir: Path) -> Path:
    return Path(data_dir) / TOKEN_FILENAME


def issue(data_dir: Path) -> str:
    token = secrets.token_urlsafe(32)
    _write_private(token_path(data_dir), token + "\n")
    return token


def read(data_dir: Path) -> str | None:
    try:
        return token_path(data_dir).read_text().strip() or None
    except OSError:
        return None


def matches(expected: str | None, presented: str) -> bool:
    return bool(expected) and hmac.compare_digest(expected.encode(), presented.strip().encode())
