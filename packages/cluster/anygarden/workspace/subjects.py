"""What a workspace request acts on, in names a person knows.

``WorkspaceActionRequest.summary`` is written for the agent: English, with
the raw parameters. A list or an alert needs one short line instead, so
this gives the name of the thing (a routine's title, a room, an agent) and
the screen adds what happens to it in the reader's language.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import Agent, Room
from anygarden.db.workspace_action_models import WorkspaceActionRequest


def _text(value: object) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


async def request_subjects(
    db: AsyncSession, rows: Iterable[WorkspaceActionRequest], *, visible_room_ids: Collection[str],
    viewer_id: str | None = None,
) -> dict[str, str | None]:
    """Request id → its subject; ``None`` when it has no name to show.

    Rooms outside ``visible_room_ids`` stay unnamed, as in mention titles.
    A room is out of sight once it is archived, so the person who asked for
    that or approved it (``viewer_id``) still gets its name from the outcome.
    """

    rows = list(rows)
    params = {row.id: row.params if isinstance(row.params, dict) else {} for row in rows}
    room_ids = {p.get("room_id") for p in params.values()} & set(visible_room_ids)
    agent_ids = {params[row.id].get("agent_id") for row in rows if row.action == "remove_room_member"} - {None}
    rooms = dict((await db.execute(select(Room.id, Room.name).where(Room.id.in_(room_ids)))).all()) if room_ids else {}
    agents = dict((await db.execute(select(Agent.id, Agent.name).where(Agent.id.in_(agent_ids)))).all()) if agent_ids else {}

    def subject(row: WorkspaceActionRequest) -> str | None:
        values = params[row.id]
        room = rooms.get(values.get("room_id"))
        if row.action == "create_goal":
            spec = values.get("spec")
            return _text(spec.get("title")) if isinstance(spec, dict) else None
        if row.action == "archive_room":
            knew = viewer_id is not None and viewer_id in (row.requested_by_user_id, row.decided_by_user_id)
            name = room or (_text((row.result or {}).get("name")) if knew else None)
            return f"#{name}" if name else None
        if row.action == "remove_room_member":
            parts = [agents.get(values.get("agent_id")), f"#{room}" if room else None]
            return " · ".join(part for part in parts if part) or None
        return _text(values.get("title")) or _text(values.get("name"))

    return {row.id: subject(row) for row in rows}


async def param_names(
    db: AsyncSession, params: dict, *, visible_room_ids: Collection[str],
) -> dict[str, str]:
    """Names for the agent and room ids in one request's parameters."""

    room_ids = {params.get("room_id"), params.get("report_room_id")} & set(visible_room_ids)
    names: dict[str, str] = {}
    if room_ids:
        names |= dict((await db.execute(select(Room.id, Room.name).where(Room.id.in_(room_ids)))).all())
    agent_id = params.get("agent_id")
    if isinstance(agent_id, str) and (name := await db.scalar(select(Agent.name).where(Agent.id == agent_id))):
        names[agent_id] = name
    return names
