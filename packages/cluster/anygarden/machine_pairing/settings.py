"""Whether this server accepts LAN pairing requests, in ``server_settings`` (#1081).

While off the machine-facing endpoints answer 404 and the server does not
advertise itself. #1083 — an integrated node (``anygarden start``) is on
until an admin turns it off, so another computer can join without setup; a
plain ``anygarden server`` deployment stays off unless turned on.
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import ServerSetting

PAIRING_KEY = "machine_pairing"


def default_enabled(config: Any) -> bool:
    return getattr(config, "local_node_data_dir", None) is not None


async def pairing_enabled(db: AsyncSession, default: bool = False) -> bool:
    value = (
        await db.execute(select(ServerSetting.value).where(ServerSetting.key == PAIRING_KEY))
    ).scalar_one_or_none()
    if not isinstance(value, dict) or not isinstance(value.get("enabled"), bool):
        return default
    return value["enabled"]


async def set_pairing_enabled(db: AsyncSession, enabled: bool) -> None:
    row = await db.get(ServerSetting, PAIRING_KEY)
    if row is None:
        db.add(ServerSetting(key=PAIRING_KEY, value={"enabled": enabled}))
    else:
        row.value = {"enabled": enabled}
