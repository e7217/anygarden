"""``/api/v1/master-chat`` — read, open and designate the master chat (#1073)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.auth.dependencies import Identity
from anygarden.db.models import Agent
from anygarden.dependencies import get_admin_identity, get_current_identity, get_db
from anygarden.master_chat.service import ensure_master_dm, find_master_dm, master_agent
from anygarden.master_chat.settings import set_master_agent_id

router = APIRouter(prefix="/api/v1/master-chat", tags=["master-chat"])


class MasterAgentOut(BaseModel):
    id: str
    name: str
    engine: str
    avatar_kind: str | None = None
    avatar_value: str | None = None


class MasterChatOut(BaseModel):
    agent: MasterAgentOut | None
    room_id: str | None = None
    # Lets the widget point an admin at the setting while none is chosen.
    can_designate: bool = False


class MasterRoomOut(BaseModel):
    room_id: str


class MasterChatSettings(BaseModel):
    agent_id: str | None


async def require_user(identity: Identity = Depends(get_current_identity)) -> Identity:
    """Signed-in people only: guests are bound to one room and agents have their own."""
    if identity.kind != "user":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Master chat is for signed-in users")
    return identity


def _agent_out(agent: Agent | None) -> MasterAgentOut | None:
    if agent is None:
        return None
    return MasterAgentOut(
        id=agent.id,
        name=agent.name,
        engine=agent.engine,
        avatar_kind=agent.avatar_kind,
        avatar_value=agent.avatar_value,
    )


@router.get("", response_model=MasterChatOut)
async def get_master_chat(
    identity: Identity = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    """The master and this user's DM with it. Reading never creates a room."""
    can_designate = bool(getattr(identity.claims, "is_admin", False))
    agent = await master_agent(db)
    if agent is None:
        return MasterChatOut(agent=None, can_designate=can_designate)
    room = await find_master_dm(db, user_id=identity.id, agent_id=agent.id)
    return MasterChatOut(
        agent=_agent_out(agent),
        room_id=room.id if room else None,
        can_designate=can_designate,
    )


@router.post("/room", response_model=MasterRoomOut)
async def open_master_room(
    request: Request,
    identity: Identity = Depends(require_user),
    db: AsyncSession = Depends(get_db),
):
    """This user's DM with the master, made on first use. Idempotent."""
    agent = await master_agent(db)
    if agent is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            {"code": "MASTER_NOT_SET", "message": "No master agent is designated"},
        )
    room = await ensure_master_dm(db, request, user_id=identity.id, agent=agent)
    await db.commit()
    return MasterRoomOut(room_id=room.id)


@router.put("/settings", response_model=MasterChatOut)
async def put_master_chat_settings(
    body: MasterChatSettings,
    _: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Designate (or clear) the master. Tool settings stay on the agent's own PATCH."""
    agent = None
    if body.agent_id is not None:
        agent = await db.get(Agent, body.agent_id)
        if agent is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent not found")
    await set_master_agent_id(db, body.agent_id)
    await db.commit()
    return MasterChatOut(agent=_agent_out(agent))
