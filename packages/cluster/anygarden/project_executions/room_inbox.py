"""Inbox items for work outside project executions.

Three things wait in a room rather than in an execution: its tasks, the
questions their agents asked (#806), and workspace changes an agent asked a
person to approve (#938). They are listed only for someone seated in the
room. An admin may open every room, but other people's direct chats are not
that admin's work, so the global bypass does not apply here.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.auth.dependencies import Identity
from anygarden.db.models import Agent, Participant, Project, Room, Task, User
from anygarden.db.task_input_request_models import TaskInputRequest
from anygarden.db.workspace_action_models import WorkspaceActionRequest
from anygarden.rooms.authorization import (
    ROOM_ROLE_VALUES,
    is_global_admin,
)
from anygarden.workspace import approvals
from anygarden.workspace.subjects import request_subjects

FINISHED_DAYS = 7
"""How long finished work stays in the inbox. The room keeps all of it."""
FINISHED_LIMIT = 50
"""A routine that runs every few minutes must not bury everything else."""

_FINISHED = ("done", "failed", "cancelled")


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


async def seated_rooms(db: AsyncSession, identity: Identity) -> dict[str, tuple[Room, Project | None, str]]:
    """Open rooms the person takes part in: id → (room, project, role).

    Shared-channel rooms are left out: their content is only served by the
    shared-channel API (#593).
    """

    from anygarden.shared_channels.models import ChannelStream

    if identity.kind != "user":
        return {}
    rows = await db.execute(
        select(Room, Project, Participant.role)
        .join(Participant, Participant.room_id == Room.id)
        .outerjoin(Project, Project.id == Room.project_id)
        .where(
            Participant.user_id == identity.id,
            Participant.role.in_(ROOM_ROLE_VALUES),
            Room.archived_at.is_(None),
            Room.id.not_in(select(ChannelStream.local_room_id)),
        )
    )
    return {room.id: (room, project, role) for room, project, role in rows}


async def room_items(
    db: AsyncSession, *, identity: Identity, open_only: bool = False, now: datetime | None = None,
) -> tuple[list[dict], dict[str, str]]:
    """Items from the person's rooms, and the names of the projects they are in.

    ``open_only`` keeps only what can wait on a person, for the count.
    """

    now = now or datetime.now(UTC)
    since = now - timedelta(days=FINISHED_DAYS)
    rooms = await seated_rooms(db, identity)
    if not rooms:
        return [], {}

    def base(kind: str, record_id: str, room: Room, *, title: str, message_id: str | None, task: Task | None) -> dict:
        project = rooms[room.id][1]
        return {
            "id": f"{kind}:{record_id}", "type": kind,
            "project_id": project.id if project else None, "project_name": project.name if project else None,
            "execution_id": None, "operating_room_id": None, "operating_room_name": None,
            "task_id": task.id if task else None, "task_title": title,
            "task_room_id": room.id, "task_room_name": room.name,
            "source_message_id": message_id,
            "task_href": f"/inbox?item=task%3A{task.id}" if task else None,
            "source_href": f"/rooms/{room.id}?message={message_id}" if message_id else f"/rooms/{room.id}",
            "disposition": "current", "is_current": True,
        }

    items = [] if open_only else await _tasks(db, rooms, base, since)
    items += await _questions(db, rooms, base, since, identity=identity, open_only=open_only)
    items += await _requests(db, rooms, base, since, identity=identity, open_only=open_only, now=now)
    used = {item["project_id"]: item["project_name"] for item in items if item["project_id"]}
    return items, used


async def _tasks(db: AsyncSession, rooms: dict, base, since: datetime) -> list[dict]:
    mine = and_(Task.room_id.in_(rooms), Task.execution_id.is_(None), Task.is_silent.is_(False))
    finished_at = Task.finished_at
    still_open = (await db.scalars(select(Task).where(mine, Task.status.not_in(_FINISHED)))).all()
    finished = (await db.scalars(
        select(Task)
        .where(mine, Task.status.in_(_FINISHED),
               or_(finished_at >= since, and_(finished_at.is_(None), Task.created_at >= since)))
        .order_by(finished_at.desc().nulls_last(), Task.created_at.desc(), Task.id)
        .limit(FINISHED_LIMIT)
    )).all()
    tasks = [*still_open, *finished]
    names = await _seat_names(db, {task.assignee_participant_id for task in tasks} - {None})
    items = []
    for task in tasks:
        room = rooms[task.room_id][0]
        item = base("task", task.id, room, title=task.title, message_id=task.source_message_id, task=task)
        seat = names.get(task.assignee_participant_id)
        item.update({
            "status": task.status, "needs_action": False, "current_action": "none",
            "created_at": _iso(task.created_at),
            "updated_at": _iso(max(filter(None, [task.created_at, task.assigned_at, task.started_at, task.finished_at]))),
            "task": {
                "id": task.id, "title": task.title, "status": task.status, "error": task.error,
                "recovery": None, "result_version": 0, "result_markdown": task.result_markdown,
                "result_sha256": None, "artifacts": [],
                "assignee_display_name": seat[1] if seat and seat[0] == task.room_id else None,
            },
        })
        items.append(item)
    return items


async def _questions(
    db: AsyncSession, rooms: dict, base, since: datetime, *, identity: Identity, open_only: bool,
) -> list[dict]:
    pending = TaskInputRequest.status == "pending"
    rows = (await db.execute(
        select(TaskInputRequest, Task, Participant, Agent)
        .join(Task, and_(Task.id == TaskInputRequest.task_id, Task.room_id == TaskInputRequest.room_id))
        .outerjoin(Participant, Participant.id == TaskInputRequest.requester_participant_id)
        .outerjoin(Agent, Agent.id == TaskInputRequest.requester_agent_id)
        .where(
            TaskInputRequest.room_id.in_(rooms), Task.execution_id.is_(None), Task.is_silent.is_(False),
            pending if open_only else or_(pending, TaskInputRequest.answered_at >= since),
        )
    )).all()
    items = []
    for row, task, seat, agent in rows:
        room, _, role = rooms[row.room_id]
        waiting = row.status == "pending"
        # The same conditions under which a thread reply answers it
        # (``general_tasks.answer_from_thread``): otherwise a reply is just
        # conversation, and asking the person for one would be wrong.
        if waiting and not (
            task.status == "blocked" and task.source_message_id is not None
            and seat is not None and task.assignee_participant_id == seat.id
            and seat.agent_id == row.requester_agent_id
        ):
            continue
        may_answer = waiting and (role != "observer" or is_global_admin(identity))
        item = base("question", row.id, room, title=task.title, task=task,
                    message_id=row.question_message_id or task.source_message_id)
        item.update({
            "status": row.status, "needs_action": waiting,
            "current_action": "answer" if may_answer else "read" if waiting else "none",
            "created_at": _iso(row.created_at), "updated_at": _iso(row.answered_at or row.created_at),
            "room_question": {
                "question": row.question, "answer": row.answer,
                "requester_agent_id": row.requester_agent_id,
                "assignee_display_name": agent.name if agent else None,
            },
        })
        items.append(item)
    return items


async def _requests(
    db: AsyncSession, rooms: dict, base, since: datetime, *, identity: Identity, open_only: bool, now: datetime,
) -> list[dict]:
    pending = and_(WorkspaceActionRequest.status == "pending", WorkspaceActionRequest.expires_at > now)
    decided = and_(WorkspaceActionRequest.status.not_in(("pending", "expired")), WorkspaceActionRequest.decided_at >= since)
    found = (await db.execute(
        select(WorkspaceActionRequest, Agent.name)
        .outerjoin(Agent, Agent.id == WorkspaceActionRequest.agent_id)
        .where(WorkspaceActionRequest.room_id.in_(rooms), pending if open_only else or_(pending, decided))
    )).all()
    subjects = {} if open_only else await request_subjects(db, [row for row, _ in found], visible_room_ids=rooms, viewer_id=identity.id)
    items = []
    for row, agent_name in found:
        waiting = row.status == "pending"
        may_decide = waiting and approvals.may_decide(row, identity)
        subject = subjects.get(row.id)
        item = base("approval", row.id, rooms[row.room_id][0], title=subject or "", task=None,
                    message_id=row.request_message_id or row.thread_root_id)
        item.update({
            "status": row.status, "needs_action": waiting,
            "current_action": "decide" if may_decide else "read" if waiting else "none",
            "created_at": _iso(row.created_at), "updated_at": _iso(row.decided_at or row.created_at),
            "action_request": {
                "id": row.id, "action": row.action, "subject": subject,
                "assignee_display_name": agent_name,
            },
        })
        items.append(item)
    return items


async def _seat_names(db: AsyncSession, participant_ids: set[str]) -> dict[str, tuple[str, str]]:
    """Participant id → (room id, name)."""

    if not participant_ids:
        return {}
    rows = await db.execute(
        select(Participant.id, Participant.room_id, Agent.name, User.display_name, User.email)
        .outerjoin(Agent, Agent.id == Participant.agent_id)
        .outerjoin(User, User.id == Participant.user_id)
        .where(Participant.id.in_(participant_ids))
    )
    return {
        pid: (room_id, agent_name or display_name or (email.split("@")[0] if email else "Guest"))
        for pid, room_id, agent_name, display_name, email in rows
    }
