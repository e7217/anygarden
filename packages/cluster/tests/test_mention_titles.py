"""Titles never show an internal mention id (#961)."""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient

from anygarden.app import create_app
from anygarden.auth.jwt import create_user_token
from anygarden.config import AnygardenSettings
from anygarden.db.models import Project, Room, Task, User
from anygarden.db.repository import append_message
from anygarden.general_tasks import _title
from anygarden.messages.mentions import clip_title, render_title, render_titles
from anygarden.messages.service import _build_task_ws_payload
from anygarden.turns.service import create_turn

from .test_durable_turns import turn_env as turn_env  # noqa: PLC0414  (pytest fixture)
from .test_project_execution_flow import (
    harness as harness,  # noqa: PLC0414  (pytest fixture)
)

PID = "c316d221-0000-4000-8000-000000000001"
SECRET = "x" * 40


@pytest.mark.req("MSG-12")
@pytest.mark.parametrize("text,expected", [
    (f"<@user:{PID}> 로그인 고쳐줘", "로그인 고쳐줘"),
    (f"<@user:{PID}> <@user:gone>\n로그인 고쳐줘", "로그인 고쳐줘"),
    ("@everyone 상태 알려줘", "상태 알려줘"),
    (f"먼저 <@user:{PID}>에게 물어봐", "먼저 @reviewer에게 물어봐"),
    ("먼저 <@user:gone>에게 물어봐", "먼저 @알 수 없음에게 물어봐"),
    ("<#room:open>와 <#room:hidden> 비교", "#기획와 #방 비교"),
    (f"<@user:{PID}>", "요청 작업"),
    (f"<@user:{PID}> ", "요청 작업"),
    # Titles stored before this change may have been cut inside a token.
    (f"확인 후 <@user:{PID[:9]}…", "확인 후…"),
    ("a < b 인지 확인", "a < b 인지 확인"),
])
def test_title_rules(text, expected) -> None:
    assert render_title(text, {PID: "reviewer"}, {"open": "기획"}) == expected


@pytest.mark.req("MSG-12")
def test_a_limit_never_cuts_a_token() -> None:
    token = f"<@user:{PID}>"
    for lead in range(100, 125):
        title = clip_title("가" * lead + token + "나" * 50, 120)
        assert len(title) <= 120
        assert "<" not in title or token in title


@pytest.mark.req("MSG-12")
def test_new_task_title_drops_only_the_addressee() -> None:
    assert _title(f"<@user:{PID}> README 고쳐줘\n자세히") == "README 고쳐줘"
    assert _title(f"<@user:{PID}>\nREADME 고쳐줘") == "README 고쳐줘"
    # Named when read, so a rename or a hidden room is honoured.
    assert _title(f"<@user:{PID}> <@user:{PID}2>와 <#room:r>") == "와 <#room:r>"
    assert _title(f"검토는 <@user:{PID}>") == f"검토는 <@user:{PID}>"
    assert _title(f"<@user:{PID}>") == "요청 작업"


@pytest.mark.asyncio
@pytest.mark.req("MSG-12")
async def test_run_history_and_tasks_show_names(turn_env) -> None:
    env = turn_env
    app = create_app(AnygardenSettings(db_url="sqlite+aiosqlite://", jwt_secret=SECRET))
    app.state.engine, app.state.session_factory = env["engine"], env["factory"]
    agent_token = f"<@user:{env['agent_participant']}>"
    async with env["factory"]() as db:
        admin = User(email="titles@test.com", password_hash="x", is_admin=True)
        project = Project(name="hidden")
        db.add_all([admin, project])
        await db.flush()
        hidden = Room(project_id=project.id, name="비밀 방")
        db.add(hidden)
        # Six addressees alone are longer than the old 160-character excerpt.
        message = await append_message(
            db, env["room"], env["user_participant"], agent_token * 6 + " " + "가" * 300)
        await create_turn(db, room_id=env["room"], participant_id=env["agent_participant"],
                          agent_id=env["agent"], trigger_message_id=message.id)
        await db.flush()
        task = Task(room_id=env["room"], title=f"{agent_token} {agent_token}와 <#room:{hidden.id}> 정리",
                    status="todo", assignee_participant_id=env["agent_participant"])
        mid = Task(room_id=env["room"], title=f"검토는 {agent_token}, <#room:{hidden.id}>", status="todo",
                   assignee_participant_id=env["agent_participant"])
        db.add_all([task, mid])
        await db.commit()
        token = create_user_token(admin.id, admin.email, True, secret=SECRET)
        room_payload = await _build_task_ws_payload(db, mid, "turn-room")
        assert await render_titles(db, [None, "", "plain"]) == [None, "", "plain"]

    # Everyone in the room gets the same frame: a room they may not see stays unnamed.
    assert room_payload["title"] == "검토는 @turn-agent, #방"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                           headers={"Authorization": f"Bearer {token}"}) as client:
        [run] = (await client.get("/api/v1/turns")).json()
        assert run["title"] == "가" * 159 + "…"
        detail = (await client.get(f"/api/v1/turns/{run['request_id']}")).json()
        assert detail["title"] == run["title"]
        tasks = (await client.get(f"/api/v1/rooms/{env['room']}/tasks")).json()
        assert {t["title"] for t in tasks} == {"와 #방 정리", "검토는 @turn-agent, #방"}
        mine = (await client.get(f"/api/v1/agents/{env['agent']}/tasks")).json()
        assert "검토는 @turn-agent, #비밀 방" in {t["title"] for t in mine}


@pytest.mark.asyncio
@pytest.mark.req("MSG-12")
async def test_project_executions_show_names_and_keep_the_editable_objective(harness) -> None:
    worker = f"<@user:{harness.ids['worker_pid']}>"
    room, private = harness.ids["lead_room"], "<#room:not-yours>"
    await harness.user_request(f"{worker} fix the login bug with {worker} in {private}")
    lead = await harness.deliver("lead")
    run = await harness.tool(lead, "begin_project_execution")
    delegated = await harness.tool(
        lead, "delegate_project_task", execution_id=run["execution_id"],
        parent_task_id=run["root_task_id"], target_room_id=harness.ids["worker_room"],
        assignee_participant_id=harness.ids["worker_pid"], delegation_key="k",
        title=f"Review with {worker}", spec="s",
    )
    turn = await harness.deliver("worker")
    await harness.tool(turn, "request_project_input", task_id=delegated["task_id"],
                       question_key="q", question="Which one?")

    async def read(path: str):
        response = await harness.client.get(path, headers=harness.user())
        assert response.status_code == 200
        return response.json()

    [listed] = await read(f"/api/v1/rooms/{room}/executions")
    detail = await read(f"/api/v1/executions/{run['execution_id']}")
    [question] = await read(f"/api/v1/rooms/{room}/execution-requests")
    [revision] = detail["input_revisions"]
    for row in (listed, detail["execution"], revision):
        shown = row["display_objective"]
        assert shown.startswith("fix the login bug with @") and shown.endswith("in #방")
        # The change form edits this one and sends it back.
        assert worker in row["objective"]
    titles = [*(task["title"] for task in detail["tasks"]), question["task_title"]]
    assert any(title.startswith("Review with @") for title in titles)
    assert not [title for title in titles if "<@user:" in title or "<#room:" in title]

    [task] = [
        row for row in await read(f"/api/v1/rooms/{harness.ids['worker_room']}/tasks")
        if row["id"] == delegated["task_id"]
    ]
    assert task["execution_objective"] == listed["display_objective"]
    async with harness.sessions() as db:
        frame = await _build_task_ws_payload(
            db, await db.get(Task, delegated["task_id"]), room_name="worker")
    assert frame["execution_objective"] == listed["display_objective"]
