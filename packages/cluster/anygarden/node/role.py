"""What a node was started as: its own server, or joined to another (#1083).

Written once, on the first ``anygarden start`` that asks, so later starts
never ask again. A node that joined still runs as a full node; the role only
changes what its web UI shows before anyone creates an account there.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

ROLE_FILENAME = "node-role.json"


@dataclass(frozen=True)
class NodeRole:
    role: Literal["server", "joined"]
    server_name: str = ""
    server_url: str = ""


def role_path(data_dir: Path) -> Path:
    return Path(data_dir) / ROLE_FILENAME


def load(data_dir: Path) -> NodeRole | None:
    try:
        raw = json.loads(role_path(data_dir).read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict) or raw.get("role") not in ("server", "joined"):
        return None
    return NodeRole(
        role=raw["role"],
        server_name=str(raw.get("server_name") or ""),
        server_url=str(raw.get("server_url") or ""),
    )


def save(data_dir: Path, role: NodeRole) -> None:
    path = role_path(data_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(asdict(role)) + "\n")
