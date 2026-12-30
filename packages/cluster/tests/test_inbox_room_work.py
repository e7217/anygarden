"""The inbox also holds work that never became a project execution.

A room task, the question its agent asked, and an agent's request for
approval wait on a person just like project work does. They appear only for
someone seated in the room, and the count beside the inbox is the same set.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from anygarden.auth.dependencies import Identity
from anygarden.auth.jwt import UserClaims
from anygarden.db.models import (
    Agent,
    Message,
    Participant,
    Project,
    Room,
    Task,
    User,
)
from anygarden.db.task_input_request_models import TaskInputRequest
from anygarden.db.workspace_action_models import WorkspaceActionRequest
from anygarden.messages.service import append_message
from anygarden.project_executions.inbox import count_inbox, list_inbox
from anygarden.project_executions.room_inbox import FINISHED_LIMIT
from anygarden.rooms.authorization import _AUDIT_SESSION_INFO_KEY

pytestmark = pytest.mark.asyncio
NOW = datetime.now(UTC)


def _me(user: User, *, admin: bool = False) -> Identity:
    return Identity(kind="user", id=user.id, claims=UserClaims(user_id=user.id, email=user.email, is_admin=admin))


async def _room(db, name: str = "release", *, role: str = "owner", project: bool = True) -> dict:
    user = User(email=f"{name}@example.com", password_hash="x")
    agent = Agent(name=f"{name}-bot", engine="echo", desired_state="running")
    db.add_all([user, agent])
    await db.flush()
    parent = Project(name=f"{name} project", created_by=user.id) if project else None
    if parent is not None:
        db.add(parent)
        await db.flush()
    room = Room(name=name, project_id=parent.id if parent else None, is_dm=not project)
    db.add(room)
    await db.flush()
    human = Participant(room_id=room.id, user_id=user.id, role=role)
    bot = Participant(room_id=room.id, agent_id=agent.id, role="member")
    db.add_all([human, bot])
    await db.flush()
    return {"user": user, "agent": agent, "project": parent, "room": room, "human": human, "bot": bot}


async def _message(db, env: dict, content: str, root: Message | None = None) -> Message:
    return await append_message(db, env["room"].id, env["human"].id, content, {},
                                thread_root_id=root.id if root else None)


async def _task(db, env: dict, title: str = "배포 노트 정리", status: str = "in_progress", **values) -> Task:
    task = Task(room_id=env["room"].id, title=title, status=status,
                assignee_participant_id=env["bot"].id, **values)
    db.add(task)
    await db.flush()
    return task


async def _question(db, env: dict, *, status: str = "pending") -> tuple[Task, TaskInputRequest]:
    source = await _message(db, env, "배포 노트를 정리해줘")
    task = await _task(db, env, status="blocked" if status == "pending" else "in_progress",
                       source_message_id=source.id)
    asked = await _message(db, env, "버전은?", root=source)
    row = TaskInputRequest(
        task_id=task.id, room_id=env["room"].id, question_key="version", question="어느 버전인가요?",
        status=status, requester_agent_id=env["agent"].id, requester_participant_id=env["bot"].id,
        question_message_id=asked.id,
    )
    db.add(row)
    await db.flush()
    return task, row


async def _request(db, env: dict, action: str = "create_routine", *, asked_by: User | None = None,
                   params: dict | None = None, status: str = "pending", minutes: int = 30) -> WorkspaceActionRequest:
    card = await _message(db, env, "Approval needed")
    row = WorkspaceActionRequest(
        agent_id=env["agent"].id, agent_participant_id=env["bot"].id, room_id=env["room"].id,
        requested_by_user_id=(asked_by or env["user"]).id, action=action,
        params=params or {"title": "아침 보고", "agent_id": env["agent"].id, "report_room_id": env["room"].id},
        summary=f"Create a routine {{'agent_id': '{env['agent'].id}'}}", status=status,
        request_message_id=card.id, expires_at=NOW + timedelta(minutes=minutes),
        decided_at=None if status == "pending" else NOW,
    )
    db.add(row)
    await db.flush()
    return row


async def _items(db, identity: Identity) -> dict[str, dict]:
    listed = await list_inbox(db, identity=identity, targets={})
    mine = [i for i in listed["items"] if i["needs_action"] and i["current_action"] in {"answer", "decide", "retry"}]
    # The number beside the inbox is the number of things in it for me.
    assert await count_inbox(db, identity=identity, targets={}) == len(mine)
    return {item["id"]: item for item in listed["items"]}


@pytest.mark.req("INB-07")
async def test_a_room_task_is_listed_but_is_not_mine_to_do(db) -> None:
    env = await _room(db)
    source = await _message(db, env, "배포 노트를 정리해줘")
    task = await _task(db, env, title=f"<@user:{env['bot'].id}> 배포 노트 정리", source_message_id=source.id)

    item = (await _items(db, _me(env["user"])))[f"task:{task.id}"]

    assert item["execution_id"] is None
    assert item["project_name"] == "release project"
    assert item["task_title"] == item["task"]["title"] == "배포 노트 정리"
    assert item["task"]["assignee_display_name"] == "release-bot"
    assert item["source_href"] == f"/rooms/{env['room'].id}?message={source.id}"
    assert (item["needs_action"], item["current_action"]) == (False, "none")
    assert await count_inbox(db, identity=_me(env["user"]), targets={}) == 0


@pytest.mark.req("INB-07")
async def test_direct_chats_have_no_project(db) -> None:
    env = await _room(db, project=False)
    task = await _task(db, env)
    listed = await list_inbox(db, identity=_me(env["user"]), targets={})
    item = next(i for i in listed["items"] if i["id"] == f"task:{task.id}")
    assert item["project_id"] is None and item["project_name"] is None
    assert item["source_href"] == f"/rooms/{env['room'].id}"
    assert listed["projects"] == []


@pytest.mark.req("INB-07")
async def test_silent_archived_and_old_finished_work_stays_out(db) -> None:
    env = await _room(db)
    silent = await _task(db, env, is_silent=True)
    old = await _task(db, env, status="done", finished_at=NOW - timedelta(days=30), created_at=NOW - timedelta(days=31))
    recent = await _task(db, env, status="done", finished_at=NOW - timedelta(days=1))
    waiting_long = await _task(db, env, status="todo", created_at=NOW - timedelta(days=90))
    closed = await _room(db, "closed")
    closed["room"].archived_at = NOW
    db.add(Participant(room_id=closed["room"].id, user_id=env["user"].id, role="member"))
    hidden = await _task(db, closed)
    await _question(db, closed)
    await _request(db, closed, asked_by=env["user"])

    items = await _items(db, _me(env["user"]))

    assert set(items) == {f"task:{recent.id}", f"task:{waiting_long.id}"}
    assert f"task:{silent.id}" not in items and f"task:{old.id}" not in items and f"task:{hidden.id}" not in items


@pytest.mark.req("INB-07")
async def test_a_busy_routine_cannot_fill_the_inbox(db) -> None:
    env = await _room(db)
    for n in range(FINISHED_LIMIT + 5):
        await _task(db, env, title=f"run {n}", status="done", finished_at=NOW - timedelta(minutes=n))
    items = await _items(db, _me(env["user"]))
    titles = {item["task_title"] for item in items.values()}
    assert len(items) == FINISHED_LIMIT
    assert "run 0" in titles and f"run {FINISHED_LIMIT}" not in titles


@pytest.mark.req("INB-07")
async def test_an_admin_does_not_get_other_peoples_rooms(db) -> None:
    env = await _room(db, project=False)
    await _question(db, env)
    await _request(db, env)
    admin = User(email="admin@example.com", password_hash="x", is_admin=True)
    db.add(admin)
    await db.flush()
    assert await _items(db, _me(admin, admin=True)) == {}


@pytest.mark.req("INB-08")
async def test_a_question_waits_until_it_is_answered(db) -> None:
    env = await _room(db)
    task, row = await _question(db, env)

    item = (await _items(db, _me(env["user"])))[f"question:{row.id}"]
    assert (item["needs_action"], item["current_action"], item["status"]) == (True, "answer", "pending")
    assert item["room_question"]["question"] == "어느 버전인가요?"
    assert item["room_question"]["requester_agent_id"] == env["agent"].id
    assert item["source_href"] == f"/rooms/{env['room'].id}?message={row.question_message_id}"
    assert item["task_href"] == f"/inbox?item=task%3A{task.id}"

    row.status, row.answer, row.answered_at = "answered", "0.33", NOW
    task.status = "in_progress"
    await db.flush()
    item = (await _items(db, _me(env["user"])))[f"question:{row.id}"]
    assert (item["needs_action"], item["current_action"]) == (False, "none")
    assert item["room_question"]["answer"] == "0.33"


@pytest.mark.req("INB-08")
async def test_a_question_nobody_can_answer_any_more_is_dropped(db) -> None:
    env = await _room(db)
    task, row = await _question(db, env)
    task.status = "todo"
    await db.flush()
    assert f"question:{row.id}" not in await _items(db, _me(env["user"]))


@pytest.mark.req("INB-08")
async def test_an_observer_sees_the_question_but_is_not_asked(db) -> None:
    env = await _room(db, role="observer")
    _, row = await _question(db, env)
    item = (await _items(db, _me(env["user"])))[f"question:{row.id}"]
    assert (item["needs_action"], item["current_action"]) == (True, "read")


@pytest.mark.req("INB-09")
async def test_an_approval_names_what_it_does_without_ids(db) -> None:
    env = await _room(db)
    routine = await _request(db, env)
    removal = await _request(db, env, "remove_room_member",
                             params={"room_id": env["room"].id, "agent_id": env["agent"].id})
    archive = await _request(db, env, "archive_room", params={"room_id": env["room"].id})
    goal = await _request(db, env, "create_goal",
                          params={"room_id": env["room"].id, "spec": {"title": "응답 시간 줄이기"}})

    items = await _items(db, _me(env["user"]))

    def shown(row) -> tuple:
        request = items[f"approval:{row.id}"]["action_request"]
        return request["action"], request["subject"]

    assert shown(routine) == ("create_routine", "아침 보고")
    assert shown(removal) == ("remove_room_member", "release-bot · #release")
    assert shown(archive) == ("archive_room", "#release")
    assert shown(goal) == ("create_goal", "응답 시간 줄이기")
    item = items[f"approval:{routine.id}"]
    assert (item["needs_action"], item["current_action"]) == (True, "decide")
    assert item["task_id"] is None and item["task_href"] is None
    assert item["source_href"] == f"/rooms/{env['room'].id}?message={routine.request_message_id}"


@pytest.mark.req("INB-09")
async def test_a_room_the_person_cannot_open_is_not_named(db) -> None:
    env, secret = await _room(db), await _room(db, "secret")
    row = await _request(db, env, "archive_room", params={"room_id": secret["room"].id})
    item = (await _items(db, _me(env["user"])))[f"approval:{row.id}"]
    assert item["action_request"]["subject"] is None
    assert "secret" not in str(item) and secret["room"].id not in str(item)


@pytest.mark.req("INB-09")
async def test_an_archived_room_keeps_its_name_only_for_who_asked(db) -> None:
    env, secret = await _room(db), await _room(db, "secret")
    row = await _request(db, env, "archive_room", params={"room_id": secret["room"].id}, status="executed")
    row.result = {"id": secret["room"].id, "name": "secret"}
    watcher = User(email="watcher@example.com", password_hash="x")
    db.add(watcher)
    await db.flush()
    db.add(Participant(room_id=env["room"].id, user_id=watcher.id, role="observer"))
    await db.flush()

    async def subject(user: User) -> str | None:
        return (await _items(db, _me(user)))[f"approval:{row.id}"]["action_request"]["subject"]

    assert await subject(env["user"]) == "#secret"
    assert await subject(watcher) is None


@pytest.mark.req("INB-09")
async def test_only_the_requester_or_an_admin_is_asked_to_decide(db) -> None:
    env = await _room(db)
    other = User(email="other@example.com", password_hash="x")
    admin = User(email="admin@example.com", password_hash="x", is_admin=True)
    db.add_all([other, admin])
    await db.flush()
    db.add_all([Participant(room_id=env["room"].id, user_id=u.id, role="member") for u in (other, admin)])
    routine = await _request(db, env)
    hire = await _request(db, env, "hire_agent", params={"name": "Scout", "engine": "codex"})

    async def actions(identity) -> tuple:
        items = await _items(db, identity)
        return tuple(items[f"approval:{row.id}"]["current_action"] for row in (routine, hire))

    assert await actions(_me(env["user"])) == ("decide", "read")
    assert await actions(_me(other)) == ("read", "read")
    assert await actions(_me(admin, admin=True)) == ("decide", "decide")


@pytest.mark.req("INB-09")
async def test_expired_requests_leave_and_decided_ones_stay_as_history(db) -> None:
    env = await _room(db)
    expired = await _request(db, env, minutes=-1)
    lapsed = await _request(db, env, status="expired", minutes=-60)
    done = await _request(db, env, status="executed", minutes=-1)
    items = await _items(db, _me(env["user"]))
    assert f"approval:{expired.id}" not in items and f"approval:{lapsed.id}" not in items
    item = items[f"approval:{done.id}"]
    assert (item["status"], item["needs_action"], item["current_action"]) == ("executed", False, "none")


@pytest.mark.req("INB-10")
async def test_counting_without_project_work_leaves_no_audit_row(db) -> None:
    """The sidebar asks for the count all day; an admin's audit log must not."""
    env = await _room(db)
    await _question(db, env)
    admin = User(email="admin@example.com", password_hash="x", is_admin=True)
    db.add(admin)
    await db.flush()
    assert await count_inbox(db, identity=_me(admin, admin=True), targets={}) == 0
    assert _AUDIT_SESSION_INFO_KEY not in db.info


async def test_guests_and_agents_get_no_room_work(db) -> None:
    env = await _room(db)
    await _question(db, env)
    assert await count_inbox(db, identity=Identity(kind="agent", id=env["agent"].id), targets={}) == 0
