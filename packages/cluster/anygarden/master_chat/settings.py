"""Which agent is the master, stored in ``server_settings`` (#1073)."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import ServerSetting

MASTER_KEY = "master_chat"


async def master_agent_id(db: AsyncSession) -> str | None:
    value = (
        await db.execute(select(ServerSetting.value).where(ServerSetting.key == MASTER_KEY))
    ).scalar_one_or_none()
    if not isinstance(value, dict):
        return None
    agent_id = value.get("agent_id")
    return agent_id if isinstance(agent_id, str) else None


async def set_master_agent_id(db: AsyncSession, agent_id: str | None) -> None:
    row = await db.get(ServerSetting, MASTER_KEY)
    if row is None:
        db.add(ServerSetting(key=MASTER_KEY, value={"agent_id": agent_id}))
    else:
        row.value = {"agent_id": agent_id}
