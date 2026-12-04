"""Find or make a user's DM with the master agent (#1073)."""

from __future__ import annotations

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import Agent, Participant, Room
from anygarden.master_chat.settings import master_agent_id
from anygarden.rooms.dms import create_dm_room


async def master_agent(db: AsyncSession) -> Agent | None:
    """The designated agent, or ``None`` when unset or since deleted."""
    agent_id = await master_agent_id(db)
    return await db.get(Agent, agent_id) if agent_id else None


async def find_master_dm(db: AsyncSession, *, user_id: str, agent_id: str) -> Room | None:
    """The user's oldest open DM with the agent, so an existing talk continues."""
    return (
        await db.execute(
            select(Room)
            .join(Participant, Participant.room_id == Room.id)
            .where(
                Room.is_dm.is_(True),
                Room.representative_agent_id == agent_id,
                Room.archived_at.is_(None),
                Participant.user_id == user_id,
                Participant.role == "owner",
            )
            .order_by(Room.created_at, Room.id)
            .limit(1)
        )
    ).scalar_one_or_none()


async def ensure_master_dm(
    db: AsyncSession, request: Request, *, user_id: str, agent: Agent
) -> Room:
    """Return the user's master DM, creating it on first use. The caller commits."""
    room = await find_master_dm(db, user_id=user_id, agent_id=agent.id)
    if room is not None:
        return room
    return await create_dm_room(
        db, request, user_id=user_id, agent_id=agent.id, name=f"DM: {agent.name}"
    )
