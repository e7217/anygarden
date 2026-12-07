"""Whether this server accepts LAN pairing requests, in ``server_settings`` (#1081).

Off by default: while off the machine-facing endpoints answer 404 and the
server does not advertise itself.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import ServerSetting

PAIRING_KEY = "machine_pairing"


async def pairing_enabled(db: AsyncSession) -> bool:
    value = (
        await db.execute(select(ServerSetting.value).where(ServerSetting.key == PAIRING_KEY))
    ).scalar_one_or_none()
    return isinstance(value, dict) and value.get("enabled") is True


async def set_pairing_enabled(db: AsyncSession, enabled: bool) -> None:
    row = await db.get(ServerSetting, PAIRING_KEY)
    if row is None:
        db.add(ServerSetting(key=PAIRING_KEY, value={"enabled": enabled}))
    else:
        row.value = {"enabled": enabled}
