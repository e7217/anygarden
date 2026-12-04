"""Create a user's DM room with an agent (#237, #1073)."""

from __future__ import annotations

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import Participant, Room
from anygarden.rooms.membership import ensure_agent_in_room


async def create_dm_room(
    db: AsyncSession,
    request: Request,
    *,
    user_id: str,
    agent_id: str,
    name: str,
) -> Room:
    """Add a DM with ``user_id`` as owner and ``agent_id`` as member.

    The agent joins through ``ensure_agent_in_room`` so its JoinRoomOut
    frame fires, and the lifecycle is re-dispatched so the machine picks
    up the new room. The caller commits.
    """
    room = Room(
        project_id=None,
        name=name,
        is_dm=True,
        representative_agent_id=agent_id,
    )
    db.add(room)
    await db.flush()
    db.add(Participant(room_id=room.id, user_id=user_id, role="owner"))
    await db.flush()

    manager = getattr(request.app.state, "connection_manager", None)
    await ensure_agent_in_room(db, manager, room_id=room.id, agent_id=agent_id, role="member")

    lifecycle = getattr(request.app.state, "agent_lifecycle", None)
    if lifecycle is not None:
        await lifecycle.on_room_added(agent_id)
    return room
