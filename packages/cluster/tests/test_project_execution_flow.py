"""Project execution acceptance flows without a model (#778).

The test plays both agents ("fake engine"): it receives the leased turn
the server delivers over a fake room socket, asks for the native start
permit, then calls the project MCP tools with that turn's proof — the
same protocol a real Codex/Pi runtime follows. Users act through the REST
API. Scenario IDs refer to docs/e2e/2026-09-30-project-room-autonomy-qa.md.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from types import SimpleNamespace
from typing import AsyncIterator
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from anygarden.app import create_app
from anygarden.auth.jwt import create_user_token
from anygarden.auth.token import generate_token, hash_agent_token
from anygarden.config import AnygardenSettings
from anygarden.db.engine import build_engine, build_session_factory
from anygarden.db.models import (
    Agent,
    AgentToken,
    AgentTurn,
    AgentTurnAttempt,
    Base,
    Message,
    Participant,
    Project,
    ProjectExecution,
    Room,
    Task,
    User,
)
from anygarden.project_executions.authorization import lead_reply_root_task
from anygarden.project_executions.stop_service import deliver_pending_stops
from anygarden.turns.service import (
    create_turn,
    deliver_pending_outbox,
    record_lifecycle,
)
from anygarden.turns.start_service import authorize_native_start
from anygarden.ws.manager import ConnectionManager
from anygarden.ws.protocol import LifecycleFrame

GENERATION = 1


class _AgentSocket:
    """Room socket of a fake agent runtime: records every frame it receives."""

    def __init__(self) -> None:
        self.frames: list[dict] = []

    async def send_text(self, payload: str) -> None:
        self.frames.append(json.loads(payload))

    async def close(self, code: int = 1000, reason: str = "") -> None:
        pass


@dataclass
class Turn:
    """A delivered turn the fake agent holds, with its tool-call proof."""

    agent: str
    request_id: str
    attempt: int
    lease: str
    execution_id: str | None
    input_revision: int | None
    frame: dict
    local_execution_id: str = ""

    @property
    def headers(self) -> dict[str, str]:
        return {
            "X-Anygarden-Turn-Request-Id": self.request_id,
            "X-Anygarden-Turn-Attempt": str(self.attempt),
            "X-Anygarden-Turn-Generation": str(GENERATION),
            "X-Anygarden-Turn-Lease": self.lease,
        }


class Harness:
    def __init__(self, app, client: AsyncClient, sessions, ids: dict) -> None:
        self.app = app
        self.client = client
        self.sessions = sessions
        self.ids = ids
        self.manager: ConnectionManager = app.state.connection_manager
        self.sockets: dict[str, _AgentSocket] = {}

    # -- users ---------------------------------------------------------

    def user(self, who: str = "owner") -> dict[str, str]:
        return {"Authorization": f"Bearer {self.ids[f'{who}_token']}"}

    # -- fake agent runtime -------------------------------------------

    async def connect(self, agent: str) -> None:
        """Subscribe the agent's room socket with stop-capable turn control."""
        socket = _AgentSocket()
        self.sockets[agent] = socket
        await self.manager.subscribe(
            self.ids[f"{agent}_room"],
            self.ids[f"{agent}_pid"],
            socket,
            generation=GENERATION,
            turn_control=True,
        )

    async def deliver(self, agent: str) -> Turn:
        """Let the server deliver the agent's next turn and start it natively."""
        socket = self.sockets[agent]
        before = len(socket.frames)
        await deliver_pending_outbox(self.sessions, self.manager, app=self.app)
        delivered = [f for f in socket.frames[before:] if f.get("metadata", {}).get("turn_lease")]
        assert delivered, f"no turn delivered to {agent}: {socket.frames[before:]}"
        frame = delivered[-1]
        meta = frame["metadata"]
        turn = Turn(
            agent=agent,
            request_id=meta["request_id"],
            attempt=meta["turn_attempt"],
            lease=meta["turn_lease"],
            execution_id=meta.get("execution_id"),
            input_revision=meta.get("input_revision"),
            frame=frame,
            local_execution_id=str(uuid4()),
        )
        async with self.sessions() as db:
            permit = await authorize_native_start(
                db,
                agent_id=self.ids[agent],
                room_id=self.ids[f"{agent}_room"],
                participant_id=self.ids[f"{agent}_pid"],
                packet=SimpleNamespace(
                    request_id=turn.request_id,
                    attempt=turn.attempt,
                    generation=GENERATION,
                    lease=turn.lease,
                    local_execution_id=turn.local_execution_id,
                    execution_id=turn.execution_id,
                    input_revision=turn.input_revision,
                ),
            )
            await db.commit()
        assert permit.allowed, permit
        return turn

    async def end_turn(self, turn: Turn, outcome: str = "skipped") -> None:
        """End the turn without a reply, as a runtime does after asking/waiting.

        ``outcome="failed"`` reports a native failure with the terminal
        receipt a runtime attaches: the process finished and the model call
        failed, so the server knows a retry cannot duplicate side effects.
        """
        receipt = {}
        if outcome == "failed":
            receipt = dict(
                local_execution_id=turn.local_execution_id,
                native_process_state="finished",
                native_outcome="failed",
                native_reason_code="MODEL_EXECUTION_FAILED",
            )
        async with self.sessions() as db:
            applied = await record_lifecycle(
                db,
                agent_id=self.ids[turn.agent],
                frame=LifecycleFrame(
                    request_id=turn.request_id,
                    room_id=self.ids[f"{turn.agent}_room"],
                    turn_attempt=turn.attempt,
                    turn_generation=GENERATION,
                    turn_lease=turn.lease,
                    event="handler_finished",
                    outcome=outcome,
                    **receipt,
                ),
            )
            await db.commit()
        assert applied

    async def tool(self, turn: Turn, name: str, **arguments) -> dict:
        """Call a project MCP tool as *turn*'s agent; return structured content."""
        resp = await self.client.post(
            "/mcp/rpc",
            headers={
                "Authorization": f"Bearer {self.ids[f'{turn.agent}_token']}",
                **turn.headers,
            },
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            },
        )
        assert resp.status_code == 200, resp.text
        result = resp.json()["result"]
        assert not result.get("isError"), result["content"]
        return result.get("structuredContent") or result

    async def tool_error_or_ok(self, turn: Turn, name: str, **arguments) -> dict:
        """Call a tool and return the raw result, whether or not it errored."""
        resp = await self.client.post(
            "/mcp/rpc",
            headers={
                "Authorization": f"Bearer {self.ids[f'{turn.agent}_token']}",
                **turn.headers,
            },
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            },
        )
        return resp.json()["result"]

    async def tool_error(self, turn: Turn, name: str, **arguments) -> str:
        resp = await self.client.post(
            "/mcp/rpc",
            headers={
                "Authorization": f"Bearer {self.ids[f'{turn.agent}_token']}",
                **turn.headers,
            },
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            },
        )
        result = resp.json()["result"]
        assert result.get("isError"), result
        return result["content"][0]["text"]

    # -- scenario steps ------------------------------------------------

    async def user_request(self, content: str, thread_root_id: str | None = None) -> str:
        """Owner posts a request in the operating room; the lead gets a turn."""
        async with self.sessions() as db:
            seq = (
                await db.scalar(
                    select(func.coalesce(func.max(Message.seq), 0)).where(
                        Message.room_id == self.ids["lead_room"]
                    )
                )
            ) + 1
            message = Message(
                room_id=self.ids["lead_room"],
                participant_id=self.ids["owner_pid"],
                content=content,
                seq=seq,
                parent_message_id=thread_root_id,
                root_message_id=thread_root_id,
            )
            db.add(message)
            await db.flush()
            await create_turn(
                db,
                room_id=self.ids["lead_room"],
                participant_id=self.ids["lead_pid"],
                agent_id=self.ids["lead"],
                trigger_message_id=message.id,
                thread_root_id=thread_root_id,
            )
            await db.commit()
            return message.id

    async def owner_thread_reply(self, content: str, thread_root_id: str) -> str:
        """Owner answers the lead in a thread, as the room socket handler does."""
        async with self.sessions() as db:
            seq = (
                await db.scalar(
                    select(func.coalesce(func.max(Message.seq), 0)).where(
                        Message.room_id == self.ids["lead_room"]
                    )
                )
            ) + 1
            message = Message(
                room_id=self.ids["lead_room"],
                participant_id=self.ids["owner_pid"],
                content=content,
                seq=seq,
                parent_message_id=thread_root_id,
                root_message_id=thread_root_id,
            )
            db.add(message)
            await db.flush()
            await create_turn(
                db,
                room_id=self.ids["lead_room"],
                participant_id=self.ids["lead_pid"],
                agent_id=self.ids["lead"],
                trigger_message_id=message.id,
                thread_root_id=thread_root_id,
                task_id=await lead_reply_root_task(
                    db,
                    room_id=self.ids["lead_room"],
                    thread_root_id=thread_root_id,
                    participant_id=self.ids["lead_pid"],
                    agent_id=self.ids["lead"],
                ),
            )
            await db.commit()
            return message.id

    async def begin_and_delegate(
        self, objective: str = "Fix the login bug", *,
        thread_root_id: str | None = None, **begin_args
    ) -> dict:
        """QA-03 prefix: lead begins the execution and delegates to the worker."""
        await self.user_request(objective, thread_root_id=thread_root_id)
        lead_turn = await self.deliver("lead")
        execution = await self.tool(
            lead_turn, "begin_project_execution", objective=objective, **begin_args
        )
        delegated = await self.tool(
            lead_turn,
            "delegate_project_task",
            execution_id=execution["execution_id"],
            parent_task_id=execution["root_task_id"],
            target_room_id=self.ids["worker_room"],
            assignee_participant_id=self.ids["worker_pid"],
            delegation_key="fix-login",
            title="Reproduce and fix the login bug",
            spec="Login fails for accounts with uppercase emails.",
        )
        return {"lead_turn": lead_turn, "execution": execution, "delegated": delegated}


@pytest_asyncio.fixture()
async def harness(config: AnygardenSettings, tmp_path) -> AsyncIterator[Harness]:
    config.room_files_dir = tmp_path / "room-files"
    config.artifact_files_dir = tmp_path / "artifacts"
    config.project_action_targets = {
        "mock-portal": {"url": "https://portal.test/submit", "label": "Mock portal",
                        "action_kind": "submission", "supports_idempotency": False},
    }
    engine = build_engine(config.db_url)
    sessions = build_session_factory(engine)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    ids: dict[str, str] = {}
    async with sessions() as db:
        owner = User(email="owner@anygarden.io", password_hash="x")
        outsider = User(email="outsider@anygarden.io", password_hash="x")
        lead = Agent(name="garden-pm", engine="codex-cli", desired_state="running", actual_state="running",
                     generation=GENERATION)
        worker = Agent(name="garden-dev", engine="codex-cli", desired_state="running", actual_state="running",
                       generation=GENERATION)
        releaser = Agent(name="garden-release", engine="codex-cli", desired_state="running", actual_state="running",
                         generation=GENERATION)
        db.add_all([owner, outsider, lead, worker, releaser])
        await db.flush()
        project = Project(name="garden", created_by=owner.id)
        db.add(project)
        await db.flush()
        operating = Room(project_id=project.id, name="operations",
                         representative_agent_id=lead.id)
        db.add(operating)
        await db.flush()
        sub = Room(project_id=project.id, name="development",
                   parent_room_id=operating.id, representative_agent_id=worker.id)
        release = Room(project_id=project.id, name="release",
                       parent_room_id=operating.id, representative_agent_id=releaser.id)
        db.add_all([sub, release])
        await db.flush()
        owner_pid = Participant(room_id=operating.id, user_id=owner.id, role="owner")
        lead_pid = Participant(room_id=operating.id, agent_id=lead.id, role="member")
        worker_pid = Participant(room_id=sub.id, agent_id=worker.id, role="member")
        releaser_pid = Participant(room_id=release.id, agent_id=releaser.id, role="member")
        db.add_all([owner_pid, lead_pid, worker_pid, releaser_pid,
                    Participant(room_id=sub.id, user_id=owner.id, role="owner"),
                    Participant(room_id=release.id, user_id=owner.id, role="owner")])
        for name, agent in (("lead", lead), ("worker", worker), ("releaser", releaser)):
            plain = generate_token()
            token_hash, hint = hash_agent_token(plain)
            db.add(AgentToken(agent_id=agent.id, token_hash=token_hash, lookup_hint=hint))
            ids[f"{name}_token"] = plain
        await db.commit()
        ids.update(
            owner=owner.id, outsider=outsider.id, lead=lead.id, worker=worker.id,
            releaser=releaser.id, project=project.id, lead_room=operating.id,
            worker_room=sub.id, releaser_room=release.id, owner_pid=owner_pid.id,
            lead_pid=lead_pid.id, worker_pid=worker_pid.id, releaser_pid=releaser_pid.id,
            owner_token=create_user_token(owner.id, owner.email, False,
                                          secret=config.jwt_secret),
            outsider_token=create_user_token(outsider.id, outsider.email, False,
                                             secret=config.jwt_secret),
        )

    app = create_app(config)
    app.state.engine = engine
    app.state.session_factory = sessions
    # The lifespan normally installs the manager; ASGITransport skips it.
    app.state.connection_manager = ConnectionManager()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        h = Harness(app, client, sessions, ids)
        await h.connect("lead")
        await h.connect("worker")
        await h.connect("releaser")
        yield h
    await engine.dispose()


# -- QA-03 delegation ---------------------------------------------------------


@pytest.mark.req("EXE-11", "EXE-12")
async def test_lead_delegates_work_to_sub_room_assignee(harness):
    flow = await harness.begin_and_delegate()
    execution, delegated = flow["execution"], flow["delegated"]

    assert execution["operating_room_id"] == harness.ids["lead_room"]
    assert delegated["room_id"] == harness.ids["worker_room"]
    assert delegated["assignee_participant_id"] == harness.ids["worker_pid"]
    assert delegated["execution_id"] == execution["execution_id"]

    # The worker receives the assignment as its own delivered turn, bound to
    # the execution and carrying the task spec.
    worker_turn = await harness.deliver("worker")
    assert worker_turn.execution_id == execution["execution_id"]
    assignment = worker_turn.frame["metadata"]["task_assignment"]
    assert assignment["task_id"] == delegated["task_id"]
    async with harness.sessions() as db:
        task = await db.get(Task, delegated["task_id"])
        # QA-04: the assignee gets the objective, the user's original request
        # and the lead's instructions — not just the lead's summary.
        assert f"Project execution {execution['execution_id']}" in task.spec
        assert "Fix the login bug" in task.spec
        assert "Login fails for accounts with uppercase emails." in task.spec
        turn = await db.get(AgentTurn, worker_turn.request_id)
        assert turn.task_id == task.id


# -- QA-06 input request · QA-09 inbox ---------------------------------------


async def _ask(harness: Harness) -> tuple[dict, Turn, dict]:
    flow = await harness.begin_and_delegate()
    worker_turn = await harness.deliver("worker")
    question = await harness.tool(
        worker_turn,
        "request_project_input",
        task_id=flow["delegated"]["task_id"],
        question_key="email-normalization",
        question="Should emails be lower-cased on write or only compared case-insensitively?",
    )
    return flow, worker_turn, question


@pytest.mark.req("EXE-09")
async def test_worker_question_reaches_operating_room_and_answer_resumes_task(harness):
    flow, worker_turn, question = await _ask(harness)
    task_id = flow["delegated"]["task_id"]
    assert question["status"] == "pending"
    assert question["operating_room_id"] == harness.ids["lead_room"]

    # Asking the same question again does not open a second request; reusing
    # the key for a different question is refused instead of overwriting it.
    again = await harness.tool(
        worker_turn, "request_project_input", task_id=task_id,
        question_key="email-normalization", question=question["question"],
    )
    assert again["id"] == question["id"]
    conflict = await harness.tool_error(
        worker_turn, "request_project_input", task_id=task_id,
        question_key="email-normalization", question="A different question",
    )
    assert "different text" in conflict

    # The owner sees it from the operating room without visiting the sub-room.
    listed = await harness.client.get(
        f"/api/v1/rooms/{harness.ids['lead_room']}/execution-requests",
        headers=harness.user(),
    )
    assert listed.status_code == 200
    assert [r["id"] for r in listed.json() if r["status"] == "pending"] == [question["id"]]

    answer = "Lower-case on write; migrate existing rows."
    resp = await harness.client.post(
        f"/api/v1/execution-requests/{question['id']}/answer",
        json={"answer": answer}, headers=harness.user(),
    )
    assert resp.status_code == 200, resp.text

    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert answer in task.spec
        # The assignee is woken again for the same task.
        resumed = (await db.scalars(select(AgentTurn).where(
            AgentTurn.agent_id == harness.ids["worker"],
            AgentTurn.task_id == task_id,
            AgentTurn.request_id != worker_turn.request_id,
        ))).all()
    assert len(resumed) == 1

    # Answering twice is rejected rather than appended again.
    twice = await harness.client.post(
        f"/api/v1/execution-requests/{question['id']}/answer",
        json={"answer": "Something else"}, headers=harness.user(),
    )
    assert twice.status_code == 409


@pytest.mark.req("INB-01", "INB-02", "INB-03", "EXE-09")
async def test_inbox_lists_open_question_for_members_only(harness):
    _, _, question = await _ask(harness)

    inbox = await harness.client.get("/api/v1/inbox", headers=harness.user())
    assert inbox.status_code == 200
    items = inbox.json()["items"]
    ids = [item["id"] for item in items]
    assert f"question:{question['id']}" in ids
    # One entry per record: the question is not duplicated.
    assert len(ids) == len(set(ids))
    # Items that need the user's action come before informational ones.
    first_info = next((i for i, it in enumerate(items) if it["type"] == "task"), len(items))
    assert first_info < len(items), "an informational task item must be present to order against"
    assert ids.index(f"question:{question['id']}") < first_info

    outsider = await harness.client.get("/api/v1/inbox", headers=harness.user("outsider"))
    assert outsider.status_code == 200
    assert outsider.json()["items"] == []


async def _waiting_for_me(harness: Harness, who: str = "owner") -> list[str]:
    """The current actions in the inbox; the count beside it must agree."""

    listed = await harness.client.get("/api/v1/inbox", headers=harness.user(who))
    counted = await harness.client.get("/api/v1/inbox/count", headers=harness.user(who))
    assert (listed.status_code, counted.status_code) == (200, 200)
    actions = [item["current_action"] for item in listed.json()["items"]
               if item["needs_action"] and item["is_current"] and item["current_action"] in {"answer", "decide", "retry"}]
    assert counted.json() == {"count": len(actions)}
    return actions


@pytest.mark.req("INB-10")
async def test_the_count_includes_questions_of_a_project_execution(harness):
    _, _, question = await _ask(harness)
    assert await _waiting_for_me(harness) == ["answer"]
    assert await _waiting_for_me(harness, "outsider") == []

    answered = await harness.client.post(
        f"/api/v1/execution-requests/{question['id']}/answer",
        json={"answer": "Lower-case on write."}, headers=harness.user(),
    )
    assert answered.status_code == 200, answered.text
    assert await _waiting_for_me(harness) == []


# -- QA-13 cancellation -------------------------------------------------------


async def _cancel(harness: Harness, execution_id: str, who: str = "owner"):
    detail = await harness.client.get(
        f"/api/v1/executions/{execution_id}", headers=harness.user()
    )
    assert detail.status_code == 200, detail.text
    body = detail.json()["execution"]
    return await harness.client.post(
        f"/api/v1/executions/{execution_id}/cancel",
        headers=harness.user(who),
        json={
            "operation_id": str(uuid4()),
            "expected_input_revision": body["input_revision"],
            "expected_state_revision": body["state_revision"],
            "reason": "Requirements changed",
        },
    )


@pytest.mark.req("EXE-07")
async def test_cancel_stops_running_work_and_blocks_new_work(harness):
    flow = await harness.begin_and_delegate()
    execution_id = flow["execution"]["execution_id"]
    worker_turn = await harness.deliver("worker")

    assert (await _cancel(harness, execution_id, who="outsider")).status_code in {403, 404}
    resp = await _cancel(harness, execution_id)
    assert resp.status_code == 200, resp.text

    # The running worker is told to stop its turn (durable stop, delivered by
    # the same background loop the server runs).
    await deliver_pending_stops(harness.sessions, harness.manager)
    stop_frames = [f for f in harness.sockets["worker"].frames if f.get("type") == "turn_stop"]
    assert [f["request_id"] for f in stop_frames] == [worker_turn.request_id]

    # Neither the lead nor the worker can start new work for it.
    error = await harness.tool_error(
        flow["lead_turn"], "delegate_project_task",
        execution_id=execution_id,
        parent_task_id=flow["execution"]["root_task_id"],
        target_room_id=harness.ids["worker_room"],
        assignee_participant_id=harness.ids["worker_pid"],
        delegation_key="after-cancel", title="Late work", spec="Should not start",
    )
    assert error
    error = await harness.tool_error(
        worker_turn, "request_project_input",
        task_id=flow["delegated"]["task_id"],
        question_key="late", question="Still running?",
    )
    assert error
    async with harness.sessions() as db:
        late = await db.scalar(select(func.count()).select_from(Task).where(
            Task.title == "Late work"))
    assert late == 0


# -- QA-08 approval -----------------------------------------------------------


async def _ready_for_approval(harness: Harness) -> dict:
    """Worker delivers an accepted artifact; the releaser holds a submission task."""
    flow = await harness.begin_and_delegate(
        objective="Prepare and submit the release notes",
        allowed_actions=["internal_work", "managed_submission"],
    )
    execution = flow["execution"]
    worker_turn = await harness.deliver("worker")
    work_task = flow["delegated"]["task_id"]
    published = await harness.tool(
        worker_turn, "publish_project_artifact", task_id=work_task,
        filename="release-notes.md", content="# Release notes\n- Fixed login.\n",
    )
    artifact = published["artifacts"][0]
    # Omitted artifacts: the server links this invocation's publications.
    await harness.tool(
        worker_turn, "mark_task_status", task_id=work_task, status="done",
        result_markdown="Release notes written.",
    )
    action = await harness.tool(
        flow["lead_turn"], "delegate_project_task",
        execution_id=execution["execution_id"],
        parent_task_id=execution["root_task_id"],
        target_room_id=harness.ids["releaser_room"],
        assignee_participant_id=harness.ids["releaser_pid"],
        delegation_key="submit-notes", title="Submit release notes",
        spec="Submit the accepted release notes to the mock portal.",
    )
    releaser_turn = await harness.deliver("releaser")
    return {**flow, "work_task": work_task, "artifact": artifact,
            "action_task": action["task_id"], "releaser_turn": releaser_turn}


class _Portal:
    """Stands in for the configured submission target; counts real sends."""

    def __init__(self, monkeypatch) -> None:
        self.requests: list[httpx.Request] = []
        transport = httpx.MockTransport(self._handle)
        real_client = httpx.AsyncClient

        def client(*args, **kwargs):
            kwargs["transport"] = transport
            return real_client(*args, **kwargs)

        monkeypatch.setattr(
            "anygarden.project_executions.action_executor.httpx.AsyncClient", client
        )

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(200, json={"receipt": "PORTAL-1"})


async def _request_approval(harness: Harness, ready: dict) -> dict:
    return await harness.tool(
        ready["releaser_turn"], "request_project_approval",
        task_id=ready["action_task"], action_key="submit-release-notes",
        action_kind="submission", target_alias="mock-portal",
        source_task_id=ready["work_task"], source_result_version=1,
        artifact_id=ready["artifact"]["artifact_id"],
        summary="Submit release notes to the mock portal.",
    )


async def _decide(harness: Harness, approval_id: str, decision: str):
    return await harness.client.post(
        f"/api/v1/execution-approvals/{approval_id}/decision",
        json={"decision": decision}, headers=harness.user(),
    )


@pytest.mark.req("EXE-06")
async def test_external_action_runs_once_and_only_after_approval(harness, monkeypatch):
    portal = _Portal(monkeypatch)
    ready = await _ready_for_approval(harness)
    approval = await _request_approval(harness, ready)
    assert approval["status"] == "pending"

    # No permit before the user decides.
    await harness.tool_error(
        ready["releaser_turn"], "execute_approved_project_action", approval_id=approval["id"]
    )
    assert portal.requests == []

    listed = await harness.client.get(
        f"/api/v1/rooms/{harness.ids['lead_room']}/execution-approvals",
        headers=harness.user(),
    )
    assert listed.status_code == 200, listed.text
    assert approval["id"] in [a["id"] for a in listed.json()]
    assert (await _decide(harness, approval["id"], "approve")).status_code == 200

    # The approval resumes the action task in a fresh turn; only that turn
    # may use the permit.
    await harness.end_turn(ready["releaser_turn"])
    resumed = await harness.deliver("releaser")
    executed = await harness.tool(
        resumed, "execute_approved_project_action", approval_id=approval["id"]
    )
    assert executed["status"] == "succeeded"
    assert len(portal.requests) == 1
    assert portal.requests[0].headers["Idempotency-Key"] == approval["id"]

    # Calling again returns the consumed permit without sending twice.
    await harness.tool(resumed, "execute_approved_project_action", approval_id=approval["id"])
    assert len(portal.requests) == 1


@pytest.mark.req("EXE-06")
async def test_rejected_action_is_never_sent(harness, monkeypatch):
    portal = _Portal(monkeypatch)
    ready = await _ready_for_approval(harness)
    approval = await _request_approval(harness, ready)

    assert (await _decide(harness, approval["id"], "reject")).status_code == 200
    assert (await _decide(harness, approval["id"], "approve")).status_code == 409

    await harness.tool_error(
        ready["releaser_turn"], "execute_approved_project_action", approval_id=approval["id"]
    )
    assert portal.requests == []


@pytest.mark.req("INB-10")
async def test_the_count_includes_approvals_of_a_project_execution(harness, monkeypatch):
    _Portal(monkeypatch)
    approval = await _request_approval(harness, await _ready_for_approval(harness))
    assert await _waiting_for_me(harness) == ["decide"]
    assert (await _decide(harness, approval["id"], "reject")).status_code == 200
    assert "decide" not in await _waiting_for_me(harness)


@pytest.mark.req("INB-10")
async def test_the_count_includes_work_a_person_can_retry(harness):
    await harness.begin_and_delegate()
    await harness.end_turn(await harness.deliver("worker"), outcome="failed")
    assert await _waiting_for_me(harness) == ["retry"]


# -- Execution-managed tasks reject the generic task API ----------------------


@pytest.mark.req("EXE-13")
async def test_generic_task_api_refuses_execution_tasks_with_409(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]

    # Before the registry fix this raised ValueError and answered 500.
    resp = await harness.client.delete(f"/api/v1/tasks/{task_id}", headers=harness.user())
    assert resp.status_code == 409, resp.text
    body = resp.json()
    assert body["code"] == "PROJECT_EXECUTION_TASK_MANAGED"

    async with harness.sessions() as db:
        assert await db.get(Task, task_id) is not None


# -- QA-05 dependencies -------------------------------------------------------


@pytest.mark.req("EXE-01", "EXE-14")
async def test_dependent_task_waits_for_prerequisite_and_receives_its_result(harness):
    flow = await harness.begin_and_delegate()
    execution = flow["execution"]
    prerequisite = flow["delegated"]["task_id"]
    dependent = await harness.tool(
        flow["lead_turn"], "delegate_project_task",
        execution_id=execution["execution_id"],
        parent_task_id=execution["root_task_id"],
        target_room_id=harness.ids["releaser_room"],
        assignee_participant_id=harness.ids["releaser_pid"],
        delegation_key="write-changelog", title="Write the changelog entry",
        spec="Describe the login fix for users.", depends_on=[prerequisite],
    )

    # The prerequisite's assignee is woken; the dependent one is not while
    # the prerequisite is open.
    worker_turn = await harness.deliver("worker")
    assert not [f for f in harness.sockets["releaser"].frames
                if f.get("metadata", {}).get("turn_lease")]
    async with harness.sessions() as db:
        assert (await db.get(Task, dependent["task_id"])).status != "in_progress"

    await harness.tool(
        worker_turn, "mark_task_status", task_id=prerequisite, status="done",
        result_markdown="Root cause: emails compared case-sensitively. Fixed in auth/login.py.",
    )

    # Completing the prerequisite releases the dependent task with its result.
    releaser_turn = await harness.deliver("releaser")
    assert releaser_turn.frame["metadata"]["task_assignment"]["task_id"] == dependent["task_id"]
    async with harness.sessions() as db:
        task = await db.get(Task, dependent["task_id"])
    context = task.spec + json.dumps(releaser_turn.frame)
    assert "emails compared case-sensitively" in context


# -- INB-03 artifact access · QA-07/21 result collection ----------------------


async def _finish_work(harness: Harness, thread_root_id: str | None = None) -> dict:
    flow = await harness.begin_and_delegate(thread_root_id=thread_root_id)
    task_id = flow["delegated"]["task_id"]
    # The lead fixes the required work while planning, before results arrive.
    await harness.tool(
        flow["lead_turn"], "seal_project_plan",
        execution_id=flow["execution"]["execution_id"], required_task_ids=[task_id],
    )
    worker_turn = await harness.deliver("worker")
    published = await harness.tool(
        worker_turn, "publish_project_artifact", task_id=task_id,
        filename="fix-report.md", content="# Fix\\nLower-case emails before compare.\\n",
    )
    await harness.tool(
        worker_turn, "mark_task_status", task_id=task_id, status="done",
        result_markdown="Fixed: emails are lower-cased before comparison.",
    )
    return {**flow, "worker_turn": worker_turn, "artifact": published["artifacts"][0]}


async def test_oversized_artifact_content_is_refused_with_its_limit(harness):
    """#974 — the schema limit is enforced and named, not a storage crash."""
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")
    for content in ("x" * 250_001, "\U0001F600" * 200_000):  # chars / UTF-8 bytes
        result = await harness.tool_error_or_ok(
            worker_turn, "publish_project_artifact", task_id=task_id,
            filename="big.json", content=content,
        )
        assert result["isError"], result["content"]
        assert result["structuredContent"]["code"] == "ARTIFACT_TOO_LARGE"
        assert "250,000 characters" in result["content"][0]["text"]
    small = await harness.tool(
        worker_turn, "publish_project_artifact", task_id=task_id,
        filename="part-1.json", content="x" * 1000,
    )
    assert small["artifacts"]


class _FakeAgentFiles:
    """#975 — stands in for the machine transfer behind the artifact tools."""

    def __init__(self, files: dict[str, bytes] | None = None, error: str | None = None):
        self.files = files or {}
        self.error = error
        self.sent: list[tuple[str, str, bytes]] = []

    async def fetch(self, app, *, agent_id, path, max_bytes):
        from anygarden.workspaces.agent_files import AgentFileError

        if self.error:
            raise AgentFileError(self.error)
        if path not in self.files:
            raise AgentFileError("not_found")
        return self.files[path]

    async def send(self, app, *, agent_id, path, data):
        from anygarden.workspaces.agent_files import AgentFileError

        if self.error:
            raise AgentFileError(self.error)
        self.sent.append((agent_id, path, data))


def _use_agent_files(monkeypatch, fake: _FakeAgentFiles) -> None:
    from anygarden.workspaces import agent_files

    monkeypatch.setattr(agent_files, "fetch_agent_file", fake.fetch)
    monkeypatch.setattr(agent_files, "send_agent_file", fake.send)


@pytest.mark.req("EXE-24")
async def test_large_artifact_published_by_path_and_saved_by_id(harness, monkeypatch):
    """#975 — a file over the content limit travels by path, not tool argument."""
    big = ('{"row": "' + "가" * 400_000 + '"}\n').encode()  # ~1.2 MB of UTF-8
    fake = _FakeAgentFiles({"out/assessments.json": big})
    _use_agent_files(monkeypatch, fake)
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")

    published = await harness.tool(
        worker_turn, "publish_project_artifact", task_id=task_id,
        path="out/assessments.json", mime="application/json",
    )
    [reference, *_] = published["artifacts"]
    assert reference["filename"] == "assessments.json"
    assert reference["sha256"] == hashlib.sha256(big).hexdigest()

    read = await harness.tool(
        worker_turn, "read_project_artifact", task_id=task_id,
        artifact_id=reference["artifact_id"], offset=400_000, limit=100,
    )
    assert read["total_characters"] == len(big.decode())
    assert read["size_bytes"] == len(big)

    saved = await harness.tool(
        worker_turn, "save_project_artifact", task_id=task_id,
        artifact_id=reference["artifact_id"], path="copies/assessments.json",
    )
    assert saved["path"] == "copies/assessments.json"
    assert saved["sha256"] == reference["sha256"]
    assert fake.sent == [(harness.ids["worker"], "copies/assessments.json", big)]


@pytest.mark.req("EXE-24")
@pytest.mark.parametrize(
    ("arguments", "fake", "code"),
    [
        ({"path": "a.md", "content": "x"}, _FakeAgentFiles({"a.md": b"x"}), "ARTIFACT_SOURCE_INVALID"),
        ({}, _FakeAgentFiles(), "ARTIFACT_SOURCE_INVALID"),
        ({"path": "missing.md"}, _FakeAgentFiles(), "ARTIFACT_PATH_INVALID"),
        ({"path": "a.md"}, _FakeAgentFiles(error="offline"), "ARTIFACT_SOURCE_UNAVAILABLE"),
        ({"path": "a.md"}, _FakeAgentFiles(error="too_large"), "ARTIFACT_TOO_LARGE"),
        ({"path": "a.bin"}, _FakeAgentFiles({"a.bin": b"\xff\xfe"}), "ARTIFACT_NOT_TEXT"),
    ],
)
async def test_publish_by_path_refusals_are_coded(harness, monkeypatch, arguments, fake, code):
    _use_agent_files(monkeypatch, fake)
    flow = await harness.begin_and_delegate()
    worker_turn = await harness.deliver("worker")
    result = await harness.tool_error_or_ok(
        worker_turn, "publish_project_artifact",
        task_id=flow["delegated"]["task_id"], filename="a.md", **arguments,
    )
    assert result["isError"], result["content"]
    assert result["structuredContent"]["code"] == code


@pytest.mark.req("EXE-24")
async def test_save_refuses_unreadable_and_existing_targets(harness, monkeypatch):
    fake = _FakeAgentFiles({"a.md": b"# A"})
    _use_agent_files(monkeypatch, fake)
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")
    denied = await harness.tool_error_or_ok(
        worker_turn, "save_project_artifact", task_id=task_id,
        artifact_id="not-an-artifact", path="a.md",
    )
    assert denied["structuredContent"]["code"] == "ARTIFACT_READ_NOT_AUTHORIZED"
    published = await harness.tool(
        worker_turn, "publish_project_artifact", task_id=task_id, path="a.md",
    )
    fake.error = "conflict"
    exists = await harness.tool_error_or_ok(
        worker_turn, "save_project_artifact", task_id=task_id,
        artifact_id=published["artifacts"][0]["artifact_id"], path="a.md",
    )
    assert exists["structuredContent"]["code"] == "ARTIFACT_PATH_EXISTS"
    assert fake.sent == []


@pytest.mark.req("INB-03")
async def test_execution_artifact_is_hidden_from_non_members(harness):
    done = await _finish_work(harness)
    url = done["artifact"]["url"]

    assert (await harness.client.get(url, headers=harness.user())).status_code == 200
    denied = await harness.client.get(url, headers=harness.user("outsider"))
    assert denied.status_code in {403, 404}


@pytest.mark.req("EXE-08", "EXE-15")
async def test_lead_collects_child_result_and_completes_execution(harness):
    done = await _finish_work(harness)
    execution_id = done["execution"]["execution_id"]

    # The lead ends its planning turn; the finished child result wakes it
    # again in the operating room.
    await harness.end_turn(done["lead_turn"])
    lead_turn = await harness.deliver("lead")
    assert "emails are lower-cased" in json.dumps(lead_turn.frame)

    completed = await harness.tool(
        lead_turn, "complete_project_execution", execution_id=execution_id,
        summary="Login bug fixed: emails are normalized before comparison.",
    )
    assert completed["status"] == "completed"

    # The final report is posted in the operating room.
    async with harness.sessions() as db:
        reports = (await db.scalars(select(Message).where(
            Message.room_id == harness.ids["lead_room"],
            Message.content.contains("Login bug fixed"),
        ))).all()
    assert reports

    # A completed execution accepts no further tool calls, so a repeated
    # completion cannot rewrite the report.
    await harness.tool_error(
        lead_turn, "complete_project_execution", execution_id=execution_id,
        summary="A different summary",
    )
    async with harness.sessions() as db:
        assert (await db.scalar(select(func.count()).select_from(Message).where(
            Message.content.contains("A different summary")))) == 0


async def _complete_and_locate(harness: Harness, thread_root_id: str | None) -> dict:
    done = await _finish_work(harness, thread_root_id=thread_root_id)
    execution_id = done["execution"]["execution_id"]
    await harness.end_turn(done["lead_turn"])
    lead_turn = await harness.deliver("lead")
    await harness.tool(
        lead_turn, "complete_project_execution", execution_id=execution_id,
        summary="Login bug fixed.",
    )
    async with harness.sessions() as db:
        execution = await db.get(ProjectExecution, execution_id)
        source = await db.get(Message, execution.source_message_id)
        report = await db.get(Message, execution.final_report_message_id)
        notice = await db.scalar(select(Message).where(
            Message.room_id == harness.ids["lead_room"],
            Message.extra_metadata["execution_id"].as_string() == execution_id,
            Message.extra_metadata["system_origin"].as_string() == "project_execution",
        ))
    return {"source": source, "report": report, "notice": notice}


@pytest.mark.req("EXE-08")
async def test_final_report_for_main_chat_request_lands_in_main_chat(harness):
    """#978 — a top-level request gets its final report in the main chat,
    while the child-result notice stays in the request's thread."""
    found = await _complete_and_locate(harness, thread_root_id=None)
    assert found["source"].root_message_id is None
    assert found["report"].root_message_id is None
    assert found["notice"].root_message_id == found["source"].id

    history = await harness.client.get(
        f"/api/v1/rooms/{harness.ids['lead_room']}/messages", headers=harness.user(),
    )
    assert history.status_code == 200, history.text
    assert found["report"].id in json.dumps(history.json())


@pytest.mark.req("EXE-08")
async def test_final_report_for_thread_request_stays_in_that_thread(harness):
    """#978 — a request made inside a thread is answered in that thread."""
    root_id = await harness.user_request("Earlier discussion")
    await harness.end_turn(await harness.deliver("lead"))
    found = await _complete_and_locate(harness, thread_root_id=root_id)
    assert found["report"].root_message_id == root_id
    assert found["notice"].root_message_id == root_id


# -- QA-12 failure and retry --------------------------------------------------


@pytest.mark.req("EXE-10", "EXE-16")
async def test_failed_task_turn_can_be_retried_once_by_the_user(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")

    await harness.end_turn(worker_turn, outcome="failed")
    async with harness.sessions() as db:
        failed = await db.get(AgentTurn, worker_turn.request_id)
    assert failed.state == "failed"

    body = {
        "operation_id": str(uuid4()),
        "expected_input_revision": 1,
        "expected_request_id": worker_turn.request_id,
        "expected_attempt": worker_turn.attempt,
    }
    url = f"/api/v1/execution-tasks/{task_id}/retry"
    assert (await harness.client.post(url, json=body, headers=harness.user("outsider"))
            ).status_code in {403, 404}
    resp = await harness.client.post(url, json=body, headers=harness.user())
    assert resp.status_code == 200, resp.text
    # Replaying the same operation is idempotent rather than a second retry.
    replay = await harness.client.post(url, json=body, headers=harness.user())
    assert replay.status_code == 200, replay.text

    retried = await harness.deliver("worker")
    assert (retried.request_id, retried.attempt) != (worker_turn.request_id, worker_turn.attempt)
    assert retried.frame["metadata"]["task_assignment"]["task_id"] == task_id
    async with harness.sessions() as db:
        open_turns = (await db.scalars(select(AgentTurn).where(
            AgentTurn.task_id == task_id,
            AgentTurn.state.in_({"pending", "leased", "retrying"}),
        ))).all()
    assert len(open_turns) == 1


# -- QA-20 limits -------------------------------------------------------------


@pytest.mark.req("EXE-17")
async def test_delegation_limit_stops_further_delegation(harness):
    flow = await harness.begin_and_delegate(limits={"max_delegations": 1})
    execution = flow["execution"]

    error = await harness.tool_error(
        flow["lead_turn"], "delegate_project_task",
        execution_id=execution["execution_id"],
        parent_task_id=execution["root_task_id"],
        target_room_id=harness.ids["releaser_room"],
        assignee_participant_id=harness.ids["releaser_pid"],
        delegation_key="second", title="Second task", spec="Over the limit",
    )
    assert error
    async with harness.sessions() as db:
        count = await db.scalar(select(func.count()).select_from(Task).where(
            Task.execution_id == execution["execution_id"],
            Task.id != execution["root_task_id"],
        ))
    assert count == 1


@pytest.mark.req("EXE-17")
async def test_unsupported_limits_and_actions_are_refused_at_begin(harness):
    await harness.user_request("Do something risky")
    lead_turn = await harness.deliver("lead")

    error = await harness.tool_error(
        lead_turn, "begin_project_execution", objective="x",
        allowed_actions=["send_email"],
    )
    assert "send_email" in error


def _release_args(harness, execution: dict) -> dict:
    return dict(
        execution_id=execution["execution_id"],
        parent_task_id=execution["root_task_id"],
        target_room_id=harness.ids["releaser_room"],
        assignee_participant_id=harness.ids["releaser_pid"],
        delegation_key="notes", title="Write release notes",
        spec="Write the notes.", role="release",
    )


@pytest.mark.req("EXE-17")
async def test_release_role_needs_an_external_action_grant(harness):
    """A release task can only finish through an approved managed action, so
    delegating one in an internal-only execution is refused up front instead
    of leaving a task that can never complete (benchmark DL-01, 2026-10-12)."""
    flow = await harness.begin_and_delegate(objective="Write the release notes")

    error = await harness.tool_error(
        flow["lead_turn"], "delegate_project_task", **_release_args(harness, flow["execution"])
    )

    assert "managed_submission" in error and "'work'" in error


@pytest.mark.req("EXE-17")
async def test_release_role_is_accepted_with_a_submission_grant(harness):
    flow = await harness.begin_and_delegate(
        objective="Write and submit the release notes",
        allowed_actions=["internal_work", "managed_submission"],
    )

    accepted = await harness.tool(
        flow["lead_turn"], "delegate_project_task", **_release_args(harness, flow["execution"])
    )

    assert accepted["task_id"]


async def test_only_the_rooms_representative_can_begin_an_execution(harness):
    """#802 — the operating lead is the room's representative agent."""
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")
    async with harness.sessions() as db:
        (await db.get(Room, harness.ids["lead_room"])).representative_agent_id = None
        await db.commit()

    error = await harness.tool_error(
        lead_turn, "begin_project_execution", objective="Fix the login bug",
    )
    assert "configured lead must begin" in error


# -- F1: an answer that arrives before the asking turn ends -------------------


async def _ask_then_answer_early(harness: Harness, *, worker_blocks: bool):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")
    question = await harness.tool(
        worker_turn, "request_project_input", task_id=task_id,
        question_key="release-date", question="What is the release date?",
    )
    # The user answers while the asking turn is still running.
    resp = await harness.client.post(
        f"/api/v1/execution-requests/{question['id']}/answer",
        json={"answer": "2026-10-20"}, headers=harness.user(),
    )
    assert resp.status_code == 200, resp.text
    if worker_blocks:
        # Live runtimes may report the waiting task as blocked before ending.
        stale = await harness.tool_error_or_ok(
            worker_turn, "mark_task_status", task_id=task_id, status="blocked",
            error="Waiting for the release date from the user",
        )
        # The answer already resumed the task in a newer turn.
        assert stale.get("isError"), stale
        assert "TASK_TURN_SUPERSEDED" in stale["content"][0]["text"]
    await harness.end_turn(worker_turn)
    return task_id


@pytest.mark.req("EXE-18")
@pytest.mark.parametrize("worker_blocks", [False, True])
async def test_early_answer_still_resumes_the_task(harness, worker_blocks):
    task_id = await _ask_then_answer_early(harness, worker_blocks=worker_blocks)

    resumed = await harness.deliver("worker")
    assert resumed.frame["metadata"]["task_assignment"]["task_id"] == task_id
    # The resumed turn owns the task and can finish it.
    await harness.tool(
        resumed, "mark_task_status", task_id=task_id, status="done",
        result_markdown="Release notes dated 2026-10-20.",
    )
    async with harness.sessions() as db:
        assert (await db.get(Task, task_id)).status == "done"


# -- F2: a worker's deliberate block is not an unknown failure ----------------


@pytest.mark.req("EXE-19")
async def test_worker_block_is_reported_as_task_blocked(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    execution_id = flow["execution"]["execution_id"]
    worker_turn = await harness.deliver("worker")
    await harness.tool(
        worker_turn, "mark_task_status", task_id=task_id, status="blocked",
        error="Need the v2.4 change list; none was provided.",
    )

    tasks = await harness.client.get(
        f"/api/v1/rooms/{harness.ids['worker_room']}/tasks", headers=harness.user())
    row = next(t for t in tasks.json() if t["id"] == task_id)
    detail = await harness.client.get(f"/api/v1/executions/{execution_id}", headers=harness.user())
    detail_row = next(t for t in detail.json()["tasks"] if t["id"] == task_id)
    inbox = await harness.client.get("/api/v1/inbox", headers=harness.user())
    inbox_task = next(i["task"] for i in inbox.json()["items"]
                      if i.get("task", {}).get("id") == task_id)

    assert row["status"] == "blocked"
    assert row["error"] == detail_row["error"] == inbox_task["error"] == "TASK_BLOCKED"
    # The free text never leaks through the public error field.
    assert "change list" not in json.dumps([row["error"], detail_row["error"], inbox_task["error"]])


# -- F3: a rejected action returns control to the lead ------------------------


@pytest.mark.req("EXE-20")
async def test_rejection_wakes_the_lead_with_the_reason(harness, monkeypatch):
    portal = _Portal(monkeypatch)
    ready = await _ready_for_approval(harness)
    approval = await _request_approval(harness, ready)
    await harness.end_turn(ready["lead_turn"])

    assert (await _decide(harness, approval["id"], "reject")).status_code == 200

    # Earlier child outcomes (the finished release notes) are delivered to
    # the lead first, in order; the rejection notice follows.
    notices = []
    for _ in range(3):
        lead_turn = await harness.deliver("lead")
        notices.append(json.dumps(lead_turn.frame, ensure_ascii=False))
        if ready["action_task"] in notices[-1]:
            break
        await harness.end_turn(lead_turn)
    assert ready["action_task"] in notices[-1]
    assert "APPROVAL_REJECTED" in notices[-1]

    tasks = await harness.client.get(
        f"/api/v1/rooms/{harness.ids['releaser_room']}/tasks", headers=harness.user())
    action = next(t for t in tasks.json() if t["id"] == ready["action_task"])
    assert (action["status"], action["error"]) == ("blocked", "APPROVAL_REJECTED")
    assert portal.requests == []


# -- EXE-21: a worker's deliberate block returns control to the lead ----------


@pytest.mark.req("EXE-21")
async def test_worker_block_wakes_the_lead_once_with_the_public_reason(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    await harness.end_turn(flow["lead_turn"])
    worker_turn = await harness.deliver("worker")
    raw = "Need the v2.4 change list; none was provided."
    await harness.tool(worker_turn, "mark_task_status", task_id=task_id,
                       status="blocked", error=raw)

    # The lead is woken with the closed public reason, never the free text.
    lead_turn = await harness.deliver("lead")
    notice = json.dumps(lead_turn.frame, ensure_ascii=False)
    assert task_id in notice
    assert "TASK_BLOCKED" in notice
    assert "change list" not in notice
    await harness.end_turn(lead_turn)

    # The same block delivered again wakes nobody a second time.
    await harness.tool_error_or_ok(worker_turn, "mark_task_status", task_id=task_id,
                                   status="blocked", error=raw)
    before = len(harness.sockets["lead"].frames)
    await deliver_pending_outbox(harness.sessions, harness.manager, app=harness.app)
    assert not [f for f in harness.sockets["lead"].frames[before:]
                if f.get("metadata", {}).get("turn_lease")]
    async with harness.sessions() as db:
        notices = (await db.scalars(select(Message).where(
            Message.room_id == harness.ids["lead_room"],
            Message.content.contains(f"delegated task {task_id}")))).all()
    assert len(notices) == 1
    assert "change list" not in notices[0].content

    # The user still sees the blocked task in the inbox.
    inbox = await harness.client.get("/api/v1/inbox", headers=harness.user())
    inbox_task = next(i["task"] for i in inbox.json()["items"]
                      if i.get("task", {}).get("id") == task_id)
    assert inbox_task["error"] == "TASK_BLOCKED"


# -- EXE-08 redelivered completion · EXE-10 automatic recovery ----------------


@pytest.mark.req("EXE-08")
async def test_redelivered_completion_changes_nothing(harness):
    from anygarden.db.models import TaskResult

    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    await harness.end_turn(flow["lead_turn"])
    worker_turn = await harness.deliver("worker")
    done = {"task_id": task_id, "status": "done", "result_markdown": "Fixed: emails normalized."}
    await harness.tool(worker_turn, "mark_task_status", **done)

    async def snapshot():
        async with harness.sessions() as db:
            task = await db.get(Task, task_id, populate_existing=True)
            results = (await db.scalars(select(TaskResult).where(
                TaskResult.task_id == task_id))).all()
            reports = await db.scalar(select(func.count()).select_from(Message).where(
                Message.content.contains(f"delegated task {task_id}")))
            return (task.status, task.result_version, task.result_markdown,
                    [(r.version, r.result_sha256) for r in results], reports)

    before = await snapshot()
    assert before[0] == "done" and before[1] == 1 and len(before[3]) == 1

    # The transport delivers the same completion again, then a conflicting one.
    await harness.tool_error_or_ok(worker_turn, "mark_task_status", **done)
    await harness.tool_error_or_ok(
        worker_turn, "mark_task_status", **{**done, "result_markdown": "Something else"})
    assert await snapshot() == before

    # The lead is woken once with the original result, not with each replay.
    lead_turn = await harness.deliver("lead")
    assert "Fixed: emails normalized." in json.dumps(lead_turn.frame)
    assert "Something else" not in json.dumps(lead_turn.frame)
    await harness.end_turn(lead_turn)
    before_frames = len(harness.sockets["lead"].frames)
    await deliver_pending_outbox(harness.sessions, harness.manager, app=harness.app)
    assert not [f for f in harness.sockets["lead"].frames[before_frames:]
                if f.get("metadata", {}).get("turn_lease")]
    assert await snapshot() == before


async def _fail_worker(harness: Harness, turn: Turn, *, reason_code: str = "MODEL_TRANSIENT_FAILURE",
                       transient: bool = True) -> None:
    """The worker's engine call failed before any side effect with this receipt."""
    async with harness.sessions() as db:
        assert await record_lifecycle(db, agent_id=harness.ids["worker"], frame=LifecycleFrame(
            request_id=turn.request_id, room_id=harness.ids["worker_room"],
            turn_attempt=turn.attempt, turn_generation=GENERATION, turn_lease=turn.lease,
            event="handler_finished", outcome="failed",
            local_execution_id=turn.local_execution_id, native_process_state="finished",
            native_outcome="failed", native_reason_code=reason_code,
            native_transient=transient,
        ))
        await db.commit()


async def _recover_and_release_retry(harness: Harness, request_id: str) -> float:
    """Run recovery, then let the scheduled retry become deliverable.

    Returns how many seconds after recovery the retry was scheduled.
    """
    from datetime import UTC, datetime, timedelta

    from anygarden.db.models import AgentTurnOutbox
    from anygarden.turns.service import recover_stalled_turns

    recovered = await recover_stalled_turns(harness.sessions, harness.manager)
    assert recovered.redispatched == 1
    now = datetime.now(UTC)
    async with harness.sessions() as db:
        outbox = (await db.scalars(select(AgentTurnOutbox).where(
            AgentTurnOutbox.turn_id == request_id,
            AgentTurnOutbox.state == "pending"))).one()
        delay = (outbox.available_at - now).total_seconds()
        outbox.available_at = now - timedelta(seconds=1)
        await db.commit()
    return delay


async def _worker_recovery(harness: Harness, task_id: str) -> dict:
    tasks = await harness.client.get(
        f"/api/v1/rooms/{harness.ids['worker_room']}/tasks", headers=harness.user())
    return next(t for t in tasks.json() if t["id"] == task_id)


@pytest.mark.req("EXE-10")
async def test_transient_failures_are_retried_with_backoff_then_exhaustion_is_reported(harness):
    from datetime import datetime

    from anygarden.turns.service import (
        MAX_TRANSIENT_RETRIES,
        TRANSIENT_RETRY_BACKOFF_SEC,
    )

    assert MAX_TRANSIENT_RETRIES == 3
    assert TRANSIENT_RETRY_BACKOFF_SEC == (30, 60, 120)
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    await harness.end_turn(flow["lead_turn"])

    # A provider capacity blip: three consecutive transient failures before
    # any side effect are each retried for the same task and request, with
    # a growing wait that the task's recovery state shows.
    first = await harness.deliver("worker")
    turn = first
    for index, expected in enumerate((30, 60, 120)):
        await _fail_worker(harness, turn)
        waiting = await _worker_recovery(harness, task_id)
        assert waiting["status"] == "blocked"
        assert waiting["recovery"]["state"] == "retry_wait"
        assert waiting["recovery"]["reason_code"] == "MODEL_TRANSIENT_FAILURE"
        shown = datetime.fromisoformat(waiting["recovery"]["next_retry_at"])
        assert expected - 5 <= (shown - datetime.now(shown.tzinfo)).total_seconds() <= expected
        delay = await _recover_and_release_retry(harness, first.request_id)
        assert expected - 5 <= delay <= expected
        retried = await harness.deliver("worker")
        assert retried.request_id == first.request_id
        assert retried.attempt == turn.attempt + 1
        assert retried.frame["metadata"]["task_assignment"]["task_id"] == task_id
        recovery = (await _worker_recovery(harness, task_id))["recovery"]
        assert recovery["transient_retry_count"] == index + 1
        assert recovery["max_transient_retries"] == 3
        turn = retried

    # The fourth transient failure exhausts the transient budget: the task
    # stops with a public reason ...
    await _fail_worker(harness, turn)
    row = await _worker_recovery(harness, task_id)
    assert row["status"] == "failed"
    recovery = row["recovery"]
    assert row["error"] == recovery["reason_code"] == "MODEL_TRANSIENT_FAILURE"
    assert recovery["transient_retry_count"] == recovery["max_transient_retries"] == 3
    assert recovery["attempt_count"] == 4
    assert (recovery["state"], recovery["can_retry"]) == ("failed", False)

    # ... the worker gets no fifth attempt, and the lead is woken to report
    # why the work stopped.
    worker_frames = len(harness.sockets["worker"].frames)
    lead_turn = await harness.deliver("lead")
    assert not [f for f in harness.sockets["worker"].frames[worker_frames:]
                if f.get("metadata", {}).get("turn_lease")]
    notice = json.dumps(lead_turn.frame)
    assert task_id in notice
    assert "MODEL_TRANSIENT_FAILURE" in notice
    assert "retry limit is exhausted" in notice
    assert "transient model retries consumed: 3/3" in notice


@pytest.mark.req("EXE-10")
async def test_non_transient_failure_receipt_is_never_retried(harness):
    from anygarden.turns.service import recover_stalled_turns

    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    await harness.end_turn(flow["lead_turn"])
    worker_turn = await harness.deliver("worker")
    await _fail_worker(harness, worker_turn, reason_code="MODEL_EXECUTION_FAILED",
                       transient=False)

    recovered = await recover_stalled_turns(harness.sessions, harness.manager)
    assert recovered.redispatched == 0
    assert await _no_turn_delivered(harness, "worker")
    row = await _worker_recovery(harness, task_id)
    assert row["error"] == "MODEL_EXECUTION_FAILED"
    assert row["recovery"]["attempt_count"] == 1
    assert row["recovery"]["transient_retry_count"] == 0


@pytest.mark.req("EXE-10", "ENG-03")
async def test_transient_retries_leave_the_single_lease_retry_untouched(harness):
    from datetime import UTC, datetime, timedelta

    from anygarden.turns.service import recover_stalled_turns

    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    await harness.end_turn(flow["lead_turn"])
    first = await harness.deliver("worker")
    await _fail_worker(harness, first)
    await _recover_and_release_retry(harness, first.request_id)
    second = await harness.deliver("worker")

    async def expire(turn: Turn) -> None:
        async with harness.sessions() as db:
            attempt = await db.scalar(select(AgentTurnAttempt).where(
                AgentTurnAttempt.turn_id == turn.request_id,
                AgentTurnAttempt.attempt_number == turn.attempt))
            attempt.lease_expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await db.commit()

    # A lost lease without any terminal receipt (the native call never
    # started) still gets its one retry, even after a transient retry ...
    async with harness.sessions() as db:
        attempt = await db.scalar(select(AgentTurnAttempt).where(
            AgentTurnAttempt.turn_id == second.request_id,
            AgentTurnAttempt.attempt_number == second.attempt))
        attempt.local_execution_id = None
        await db.commit()
    await expire(second)
    delay = await _recover_and_release_retry(harness, first.request_id)
    assert delay <= 5
    third = await harness.deliver("worker")
    assert third.attempt == 3

    # ... and only one: the next lost lease ends the task.
    async with harness.sessions() as db:
        attempt = await db.scalar(select(AgentTurnAttempt).where(
            AgentTurnAttempt.turn_id == third.request_id,
            AgentTurnAttempt.attempt_number == third.attempt))
        attempt.local_execution_id = None
        await db.commit()
    await expire(third)
    recovered = await recover_stalled_turns(harness.sessions, harness.manager)
    assert (recovered.redispatched, recovered.failed) == (0, 1)
    async with harness.sessions() as db:
        turn = await db.get(AgentTurn, first.request_id)
        assert (turn.state, turn.terminal_reason) == ("failed", "retry_exhausted")
    row = await _worker_recovery(harness, task_id)
    assert row["status"] == "failed"


@pytest.mark.req("INB-01")
async def test_task_progress_and_completion_share_one_inbox_item(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")

    async def task_items() -> list[dict]:
        inbox = await harness.client.get("/api/v1/inbox", headers=harness.user())
        assert inbox.status_code == 200, inbox.text
        return [i for i in inbox.json()["items"]
                if i["type"] == "task" and i["task_id"] == task_id]

    running = await task_items()
    assert len(running) == 1
    assert running[0]["task"]["status"] == "in_progress"

    await harness.tool(
        worker_turn, "mark_task_status", task_id=task_id, status="done",
        result_markdown="Fixed: emails are lower-cased before comparison.",
    )
    finished = await task_items()
    assert len(finished) == 1
    assert finished[0]["id"] == running[0]["id"]
    assert finished[0]["task"]["status"] == "done"
    assert "lower-cased" in finished[0]["task"]["result_markdown"]


@pytest.mark.req("EXE-16")
async def test_failed_turn_without_terminal_receipt_cannot_be_retried(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    worker_turn = await harness.deliver("worker")
    # The runtime reports failure but no terminal receipt proving the native
    # process finished, so a retry could duplicate unknown side effects.
    async with harness.sessions() as db:
        assert await record_lifecycle(db, agent_id=harness.ids["worker"], frame=LifecycleFrame(
            request_id=worker_turn.request_id, room_id=harness.ids["worker_room"],
            turn_attempt=worker_turn.attempt, turn_generation=GENERATION,
            turn_lease=worker_turn.lease, event="handler_finished", outcome="failed",
        ))
        await db.commit()

    resp = await harness.client.post(
        f"/api/v1/execution-tasks/{task_id}/retry",
        json={
            "operation_id": str(uuid4()),
            "expected_input_revision": 1,
            "expected_request_id": worker_turn.request_id,
            "expected_attempt": worker_turn.attempt,
        },
        headers=harness.user(),
    )
    assert resp.status_code == 409, resp.text
    assert "PROCESS_OUTCOME_UNKNOWN" in resp.text
    before = len(harness.sockets["worker"].frames)
    await deliver_pending_outbox(harness.sessions, harness.manager, app=harness.app)
    assert not [f for f in harness.sockets["worker"].frames[before:]
                if f.get("metadata", {}).get("turn_lease")]


# -- EXE-21: the lead resumes a worker-blocked task with guidance -------------

_BLOCK_TEXT = "Need the v2.4 change list; none was provided."


async def _block_then_wake_lead(harness: Harness) -> dict:
    """Worker blocks its sealed required task; the lead is woken once."""
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    execution_id = flow["execution"]["execution_id"]
    await harness.tool(flow["lead_turn"], "seal_project_plan",
                       execution_id=execution_id, required_task_ids=[task_id])
    await harness.end_turn(flow["lead_turn"])
    worker_turn = await harness.deliver("worker")
    await harness.tool(worker_turn, "mark_task_status", task_id=task_id,
                       status="blocked", error=_BLOCK_TEXT)
    lead_turn = await harness.deliver("lead")
    return {**flow, "task_id": task_id, "execution_id": execution_id,
            "worker_turn": worker_turn, "lead_turn": lead_turn}


async def _worker_task_turns(harness: Harness, task_id: str) -> list[AgentTurn]:
    async with harness.sessions() as db:
        return list((await db.scalars(select(AgentTurn).where(
            AgentTurn.task_id == task_id,
            AgentTurn.target_participant_id == harness.ids["worker_pid"],
        ))).all())


async def _no_turn_delivered(harness: Harness, agent: str) -> bool:
    before = len(harness.sockets[agent].frames)
    await deliver_pending_outbox(harness.sessions, harness.manager, app=harness.app)
    return not [f for f in harness.sockets[agent].frames[before:]
                if f.get("metadata", {}).get("turn_lease")]


@pytest.mark.req("EXE-21")
async def test_lead_resumes_blocked_task_with_guidance_and_finishes(harness):
    flow = await _block_then_wake_lead(harness)
    task_id, lead_turn = flow["task_id"], flow["lead_turn"]
    # The wake notice names the way to continue the same task.
    assert "resume_project_task" in json.dumps(lead_turn.frame, ensure_ascii=False)
    await harness.end_turn(flow["worker_turn"])
    turns_before = await _worker_task_turns(harness, task_id)

    guidance = "Use the v2.4 tag diff in the repository as the change list."
    resumed = await harness.tool(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance=guidance,
    )
    assert resumed["task_id"] == task_id
    assert resumed["status"] == "in_progress"
    assert resumed["resume_count"] == 1

    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert task.error is None
        assert guidance in task.spec
        assert "Login fails for accounts with uppercase emails." in task.spec
        assert "change list; none was provided" not in task.spec
    # Exactly one new turn for the assignee, bound to the task.
    assert len(await _worker_task_turns(harness, task_id)) == len(turns_before) + 1
    worker_turn = await harness.deliver("worker")
    assert worker_turn.frame["metadata"]["task_assignment"]["task_id"] == task_id
    assert await _no_turn_delivered(harness, "worker")

    # The resumed worker finishes; the lead collects and completes.
    await harness.tool(worker_turn, "mark_task_status", task_id=task_id, status="done",
                       result_markdown="Fixed using the v2.4 tag diff.")
    await harness.end_turn(lead_turn)
    collect = await harness.deliver("lead")
    assert "Fixed using the v2.4 tag diff." in json.dumps(collect.frame)
    completed = await harness.tool(
        collect, "complete_project_execution", execution_id=flow["execution_id"],
        summary="Login bug fixed with the v2.4 change list.",
    )
    assert completed["status"] == "completed"


async def _execution_thread_root(harness: Harness, execution_id: str) -> str:
    async with harness.sessions() as db:
        execution = await db.get(ProjectExecution, execution_id)
        source = await db.get(Message, execution.source_message_id)
        return source.root_message_id or source.id


@pytest.mark.req("EXE-25")
async def test_lead_resumes_blocked_task_from_the_owners_thread_answer(harness):
    """#994 — the lead asks the owner, and the owner's answer can resume."""
    flow = await _block_then_wake_lead(harness)
    task_id, execution_id = flow["task_id"], flow["execution_id"]
    notice = json.dumps(flow["lead_turn"].frame, ensure_ascii=False)
    assert "in this thread" in notice
    # The lead cannot decide alone: it asks in the thread and ends its turn.
    await harness.end_turn(flow["worker_turn"])
    await harness.end_turn(flow["lead_turn"])

    await harness.owner_thread_reply(
        "Use the v2.4 tag diff in the repository as the change list.",
        await _execution_thread_root(harness, execution_id),
    )
    answer_turn = await harness.deliver("lead")
    assert answer_turn.execution_id == execution_id
    resumed = await harness.tool(
        answer_turn, "resume_project_task", execution_id=execution_id,
        task_id=task_id, guidance="Use the v2.4 tag diff as the change list.",
    )
    assert resumed["status"] == "in_progress"

    worker_turn = await harness.deliver("worker")
    await harness.tool(worker_turn, "mark_task_status", task_id=task_id, status="done",
                       result_markdown="Fixed using the v2.4 tag diff.")
    await harness.end_turn(answer_turn)
    collect = await harness.deliver("lead")
    completed = await harness.tool(
        collect, "complete_project_execution", execution_id=execution_id,
        summary="Login bug fixed with the v2.4 change list.",
    )
    assert completed["status"] == "completed"


async def _reply_root(harness: Harness, thread_root_id: str, agent: str = "lead") -> str | None:
    async with harness.sessions() as db:
        return await lead_reply_root_task(
            db, room_id=harness.ids["lead_room"], thread_root_id=thread_root_id,
            participant_id=harness.ids[f"{agent}_pid"], agent_id=harness.ids[agent],
        )


@pytest.mark.req("EXE-25")
async def test_thread_answer_outside_the_execution_stays_an_ordinary_turn(harness):
    """#994 — a bound turn that would be refused must not replace the reply."""
    flow = await _block_then_wake_lead(harness)
    execution_id = flow["execution_id"]
    root_thread = await _execution_thread_root(harness, execution_id)
    await harness.end_turn(flow["worker_turn"])
    await harness.end_turn(flow["lead_turn"])
    assert await _reply_root(harness, root_thread) is not None

    # Another thread of the same room, and an agent that is not the lead.
    other_thread = await harness.owner_thread_reply("Unrelated question", root_thread)
    assert await _reply_root(harness, other_thread) is None
    assert await _reply_root(harness, root_thread, agent="worker") is None
    await harness.end_turn(await harness.deliver("lead"))

    # The execution is no longer running: the reply is plain conversation.
    async with harness.sessions() as db:
        (await db.get(ProjectExecution, execution_id)).status = "stopped"
        await db.commit()
    assert await _reply_root(harness, root_thread) is None
    await harness.owner_thread_reply("Any news?", root_thread)
    late_turn = await harness.deliver("lead")
    assert late_turn.execution_id is None


@pytest.mark.req("EXE-21")
async def test_resume_refuses_a_task_that_is_not_worker_blocked(harness):
    flow = await harness.begin_and_delegate()
    execution = flow["execution"]
    task_id = flow["delegated"]["task_id"]
    # In progress: nothing to resume.
    text = await harness.tool_error(
        flow["lead_turn"], "resume_project_task", execution_id=execution["execution_id"],
        task_id=task_id, guidance="Keep going.",
    )
    assert "TASK_NOT_BLOCKED" in text
    # Blocked only by an unmet prerequisite: resumes by itself, not by the lead.
    dependent = await harness.tool(
        flow["lead_turn"], "delegate_project_task",
        execution_id=execution["execution_id"], parent_task_id=execution["root_task_id"],
        target_room_id=harness.ids["releaser_room"],
        assignee_participant_id=harness.ids["releaser_pid"],
        delegation_key="write-changelog", title="Write the changelog entry",
        spec="Describe the login fix for users.", depends_on=[task_id],
    )
    assert dependent["status"] == "blocked"
    text = await harness.tool_error(
        flow["lead_turn"], "resume_project_task", execution_id=execution["execution_id"],
        task_id=dependent["task_id"], guidance="Start now.",
    )
    assert "TASK_WAITING_FOR_PREREQUISITES" in text
    # Empty guidance is refused.
    text = await harness.tool_error(
        flow["lead_turn"], "resume_project_task", execution_id=execution["execution_id"],
        task_id=task_id, guidance="   ",
    )
    assert "RESUME_INPUT_INVALID" in text


@pytest.mark.req("EXE-21")
async def test_only_the_lead_can_resume_a_blocked_task(harness):
    flow = await _block_then_wake_lead(harness)
    # The blocking worker's own turn is not the execution's lead turn.
    text = await harness.tool_error(
        flow["worker_turn"], "resume_project_task", execution_id=flow["execution_id"],
        task_id=flow["task_id"], guidance="I will continue myself.",
    )
    assert "EXECUTION_LEAD_REQUIRED" in text
    async with harness.sessions() as db:
        task = await db.get(Task, flow["task_id"])
        assert task.status == "blocked"
        assert "I will continue myself." not in task.spec


@pytest.mark.req("EXE-21")
async def test_resume_replay_is_idempotent(harness):
    flow = await _block_then_wake_lead(harness)
    task_id, lead_turn = flow["task_id"], flow["lead_turn"]
    await harness.end_turn(flow["worker_turn"])
    args = {"execution_id": flow["execution_id"], "task_id": task_id,
            "guidance": "Use the v2.4 tag diff as the change list."}
    first = await harness.tool(lead_turn, "resume_project_task", **args)
    replay = await harness.tool(lead_turn, "resume_project_task", **args)
    assert replay == first

    from anygarden.db.models import ProjectExecutionEvent

    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert task.spec.count(args["guidance"]) == 1
        events = (await db.scalars(select(ProjectExecutionEvent).where(
            ProjectExecutionEvent.task_id == task_id,
            ProjectExecutionEvent.event_type == "task_resumed_by_lead"))).all()
        assert len(events) == 1
        assert "change list; none was provided" not in json.dumps(events[0].details)
    await harness.deliver("worker")
    assert await _no_turn_delivered(harness, "worker")
    # Different guidance for a task that is already running is not a replay.
    text = await harness.tool_error(
        lead_turn, "resume_project_task", **{**args, "guidance": "Something else."})
    assert "TASK_NOT_BLOCKED" in text


@pytest.mark.req("EXE-21")
async def test_resume_is_capped_per_task(harness):
    flow = await _block_then_wake_lead(harness)
    task_id, lead_turn = flow["task_id"], flow["lead_turn"]
    worker_turn = flow["worker_turn"]
    for n in (1, 2):
        await harness.end_turn(worker_turn)
        resumed = await harness.tool(
            lead_turn, "resume_project_task", execution_id=flow["execution_id"],
            task_id=task_id, guidance=f"Guidance round {n}.",
        )
        assert resumed["resume_count"] == n
        await harness.end_turn(lead_turn)
        worker_turn = await harness.deliver("worker")
        await harness.tool(worker_turn, "mark_task_status", task_id=task_id,
                           status="blocked", error=f"Still stuck {n}.")
        # Each new block after a resume wakes the lead again.
        lead_turn = await harness.deliver("lead")
        notice = json.dumps(lead_turn.frame, ensure_ascii=False)
        assert task_id in notice and "TASK_BLOCKED" in notice
        assert "Still stuck" not in notice

    await harness.end_turn(worker_turn)
    text = await harness.tool_error(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance="One more try.",
    )
    assert "TASK_RESUME_LIMIT" in text
    async with harness.sessions() as db:
        assert (await db.get(Task, task_id)).status == "blocked"


# -- EXE-21: the lead restarts a task whose worker's engine call failed -------


async def _engine_fail_then_wake_lead(harness: Harness) -> dict:
    """The worker's engine call fails on a sealed required task; the lead wakes."""
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    execution_id = flow["execution"]["execution_id"]
    await harness.tool(flow["lead_turn"], "seal_project_plan",
                       execution_id=execution_id, required_task_ids=[task_id])
    await harness.end_turn(flow["lead_turn"])
    worker_turn = await harness.deliver("worker")
    await harness.end_turn(worker_turn, outcome="failed")
    lead_turn = await harness.deliver("lead")
    return {**flow, "task_id": task_id, "execution_id": execution_id,
            "worker_turn": worker_turn, "lead_turn": lead_turn}


@pytest.mark.req("EXE-21")
async def test_lead_resumes_task_after_engine_failure_and_finishes(harness):
    flow = await _engine_fail_then_wake_lead(harness)
    task_id, lead_turn, failed_turn = flow["task_id"], flow["lead_turn"], flow["worker_turn"]
    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert (task.status, task.error) == ("blocked", "MODEL_EXECUTION_FAILED")

    # The final recovery notice tells the lead it may restart the same task.
    notice = json.dumps(lead_turn.frame, ensure_ascii=False)
    assert task_id in notice
    assert "MODEL_EXECUTION_FAILED" in notice
    assert "resume_project_task" in notice
    assert "Do not retry this worker from the lead turn" not in notice
    turns_before = await _worker_task_turns(harness, task_id)

    guidance = "The engine call failed transiently; start again from the task spec."
    resumed = await harness.tool(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance=guidance,
    )
    assert resumed["task_id"] == task_id
    assert resumed["status"] == "in_progress"
    assert resumed["resume_count"] == 1

    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert task.error is None
        assert guidance in task.spec
        # The failed request and its attempt stay recorded.
        old = await db.get(AgentTurn, failed_turn.request_id)
        assert old.state == "failed"
    turns_after = await _worker_task_turns(harness, task_id)
    assert len(turns_after) == len(turns_before) + 1

    # Exactly one new bound assignee turn; the old turn cannot touch the task.
    worker_turn = await harness.deliver("worker")
    assert worker_turn.request_id != failed_turn.request_id
    assert worker_turn.frame["metadata"]["task_assignment"]["task_id"] == task_id
    assert await _no_turn_delivered(harness, "worker")
    await harness.tool_error(failed_turn, "mark_task_status", task_id=task_id,
                             status="done", result_markdown="Stale result.")

    # A user retry of the superseded failed request is refused.
    retry = await harness.client.post(
        f"/api/v1/execution-tasks/{task_id}/retry",
        json={"operation_id": str(uuid4()), "expected_input_revision": 1,
              "expected_request_id": failed_turn.request_id,
              "expected_attempt": failed_turn.attempt},
        headers=harness.user(),
    )
    assert retry.status_code == 409, retry.text

    await harness.tool(worker_turn, "mark_task_status", task_id=task_id, status="done",
                       result_markdown="Fixed after the engine retry.")
    await harness.end_turn(lead_turn)
    collect = await harness.deliver("lead")
    assert "Fixed after the engine retry." in json.dumps(collect.frame)
    assert "Stale result." not in json.dumps(collect.frame)
    completed = await harness.tool(
        collect, "complete_project_execution", execution_id=flow["execution_id"],
        summary="Login bug fixed after one engine retry.",
    )
    assert completed["status"] == "completed"


@pytest.mark.req("EXE-21")
async def test_resume_refuses_a_failure_with_unknown_process_outcome(harness):
    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    execution_id = flow["execution"]["execution_id"]
    await harness.tool(flow["lead_turn"], "seal_project_plan",
                       execution_id=execution_id, required_task_ids=[task_id])
    await harness.end_turn(flow["lead_turn"])
    worker_turn = await harness.deliver("worker")
    # Failure without a terminal receipt: the engine may still be running.
    async with harness.sessions() as db:
        assert await record_lifecycle(db, agent_id=harness.ids["worker"], frame=LifecycleFrame(
            request_id=worker_turn.request_id, room_id=harness.ids["worker_room"],
            turn_attempt=worker_turn.attempt, turn_generation=GENERATION,
            turn_lease=worker_turn.lease, event="handler_finished", outcome="failed",
        ))
        await db.commit()
    lead_turn = await harness.deliver("lead")
    notice = json.dumps(lead_turn.frame, ensure_ascii=False)
    assert "PROCESS_OUTCOME_UNKNOWN" in notice
    assert "resume_project_task" not in notice

    text = await harness.tool_error(
        lead_turn, "resume_project_task", execution_id=execution_id,
        task_id=task_id, guidance="Try again.",
    )
    assert "PROCESS_OUTCOME_UNKNOWN" in text
    assert await _no_turn_delivered(harness, "worker")
    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert task.status == "blocked"
        assert "Try again." not in task.spec


@pytest.mark.req("EXE-21")
async def test_engine_failure_resumes_share_the_cap_with_worker_block_resumes(harness):
    flow = await _block_then_wake_lead(harness)
    task_id, lead_turn = flow["task_id"], flow["lead_turn"]
    await harness.end_turn(flow["worker_turn"])
    first = await harness.tool(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance="Use the v2.4 tag diff.",
    )
    assert first["resume_count"] == 1

    # Each following engine failure wakes the lead, which restarts once more.
    for n in (2, 3):
        await harness.end_turn(lead_turn)
        worker_turn = await harness.deliver("worker")
        await harness.end_turn(worker_turn, outcome="failed")
        lead_turn = await harness.deliver("lead")
        notice = json.dumps(lead_turn.frame)
        assert "MODEL_EXECUTION_FAILED" in notice
        # The notice offers the restart only while resumes remain.
        assert ("resume_project_task" in notice) == (n == 2)
        if n == 2:
            resumed = await harness.tool(
                lead_turn, "resume_project_task", execution_id=flow["execution_id"],
                task_id=task_id, guidance="Restart after the engine failure.",
            )
            assert resumed["resume_count"] == 2

    text = await harness.tool_error(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance="One more engine retry.",
    )
    assert "TASK_RESUME_LIMIT" in text
    assert await _no_turn_delivered(harness, "worker")
    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert (task.status, task.error) == ("blocked", "MODEL_EXECUTION_FAILED")


@pytest.mark.req("EXE-21")
async def test_resume_refuses_a_task_whose_automatic_retries_are_exhausted(harness):
    from anygarden.turns.service import MAX_TRANSIENT_RETRIES

    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    execution_id = flow["execution"]["execution_id"]
    await harness.tool(flow["lead_turn"], "seal_project_plan",
                       execution_id=execution_id, required_task_ids=[task_id])
    await harness.end_turn(flow["lead_turn"])

    first = await harness.deliver("worker")
    turn = first
    for _ in range(MAX_TRANSIENT_RETRIES):
        await _fail_worker(harness, turn)
        await _recover_and_release_retry(harness, first.request_id)
        turn = await harness.deliver("worker")
    await _fail_worker(harness, turn)

    # Exhausted automatic recovery is a reported failure, not a lead restart.
    lead_turn = await harness.deliver("lead")
    notice = json.dumps(lead_turn.frame)
    assert "retry limit is exhausted" in notice
    assert "resume_project_task" not in notice
    text = await harness.tool_error(
        lead_turn, "resume_project_task", execution_id=execution_id,
        task_id=task_id, guidance="Try once more.",
    )
    assert "TASK_NOT_BLOCKED" in text
    assert await _no_turn_delivered(harness, "worker")
    async with harness.sessions() as db:
        assert (await db.get(Task, task_id)).status == "failed"


# -- EXE-21: the lead restarts an approval continuation that failed in the engine


async def _approve_then_fail_continuation(harness: Harness, *, execute: bool = False,
                                          before_failure=None) -> dict:
    """Release worker gets approval; its approval-continuation turn fails in the engine.

    With ``execute=True`` the continuation sends the approved action
    successfully before its engine call fails. ``before_failure(approval_id,
    continuation)`` runs just before the engine failure is recorded.
    """
    ready = await _ready_for_approval(harness)
    execution_id = ready["execution"]["execution_id"]
    await harness.tool(ready["lead_turn"], "seal_project_plan", execution_id=execution_id,
                       required_task_ids=[ready["work_task"], ready["action_task"]])
    approval = await _request_approval(harness, ready)
    await harness.end_turn(ready["releaser_turn"])
    assert (await _decide(harness, approval["id"], "approve")).status_code == 200
    continuation = await harness.deliver("releaser")
    if execute:
        executed = await harness.tool(continuation, "execute_approved_project_action",
                                      approval_id=approval["id"])
        assert executed["status"] == "succeeded"
    if before_failure is not None:
        await before_failure(approval["id"], continuation)
    await harness.end_turn(continuation, outcome="failed")
    return {**ready, "execution_id": execution_id, "approval": approval,
            "continuation": continuation}


async def _lead_notice_for(harness: Harness, lead_turn: Turn, task_id: str) -> Turn:
    """End the open lead turn and take lead turns until one is about *task_id*."""
    await harness.end_turn(lead_turn)
    for _ in range(3):
        turn = await harness.deliver("lead")
        if f"delegated task {task_id}" in json.dumps(turn.frame, ensure_ascii=False):
            return turn
        await harness.end_turn(turn)
    raise AssertionError(f"lead was not woken about {task_id}")


@pytest.mark.req("EXE-21")
async def test_lead_resumes_failed_approval_continuation_and_action_runs_once(harness, monkeypatch):
    portal = _Portal(monkeypatch)
    flow = await _approve_then_fail_continuation(harness)
    task_id, approval_id = flow["action_task"], flow["approval"]["id"]
    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert (task.status, task.error) == ("blocked", "MODEL_EXECUTION_FAILED")
    assert portal.requests == []

    lead_turn = await _lead_notice_for(harness, flow["lead_turn"], task_id)
    notice = json.dumps(lead_turn.frame, ensure_ascii=False)
    assert "MODEL_EXECUTION_FAILED" in notice
    assert "resume_project_task" in notice
    assert "Do not retry this worker from the lead turn" not in notice
    # The decided approval is named; nothing waits for a user review.
    assert "Required action: review_approval" not in notice
    assert "no user review is pending" in notice
    assert "has not been executed yet" in notice

    resumed = await harness.tool(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance="The engine was at capacity; continue the approved submission.",
    )
    assert (resumed["status"], resumed["resume_count"]) == ("in_progress", 1)

    # The resumed worker is told the approval is granted and not yet executed.
    worker_turn = await harness.deliver("releaser")
    assert worker_turn.frame["metadata"]["task_assignment"]["task_id"] == task_id
    assert await _no_turn_delivered(harness, "releaser")
    async with harness.sessions() as db:
        spec = (await db.get(Task, task_id)).spec
    assert approval_id in spec.split("LEAD GUIDANCE")[-1]
    assert "already granted" in spec
    assert "not been executed" in spec

    # The superseded continuation can no longer use the permit.
    await harness.tool_error(flow["continuation"], "execute_approved_project_action",
                             approval_id=approval_id)
    assert portal.requests == []

    executed = await harness.tool(worker_turn, "execute_approved_project_action",
                                  approval_id=approval_id)
    assert executed["status"] == "succeeded"
    again = await harness.tool(worker_turn, "execute_approved_project_action",
                               approval_id=approval_id)
    assert again["status"] == "succeeded"
    assert len(portal.requests) == 1

    await harness.tool(worker_turn, "mark_task_status", task_id=task_id, status="done",
                       result_markdown="Submitted with receipt PORTAL-1.")
    collect = await _lead_notice_for(harness, lead_turn, task_id)
    assert "Submitted with receipt PORTAL-1." in json.dumps(collect.frame)
    completed = await harness.tool(
        collect, "complete_project_execution", execution_id=flow["execution_id"],
        summary="Release notes submitted once after one engine restart.",
    )
    assert completed["status"] == "completed"
    assert len(portal.requests) == 1


@pytest.mark.req("EXE-21")
async def test_resumed_worker_cannot_resend_an_already_executed_action(harness, monkeypatch):
    portal = _Portal(monkeypatch)
    flow = await _approve_then_fail_continuation(harness, execute=True)
    task_id, approval_id = flow["action_task"], flow["approval"]["id"]
    assert len(portal.requests) == 1

    lead_turn = await _lead_notice_for(harness, flow["lead_turn"], task_id)
    assert "resume_project_task" in json.dumps(lead_turn.frame, ensure_ascii=False)
    await harness.tool(lead_turn, "resume_project_task", execution_id=flow["execution_id"],
                       task_id=task_id, guidance="Finish from the recorded receipt.")
    async with harness.sessions() as db:
        spec = (await db.get(Task, task_id)).spec.split("LEAD GUIDANCE")[-1]
    assert "already granted" in spec
    assert "already executed" in spec

    # A resumed worker that calls execute again reads the receipt; no resend.
    worker_turn = await harness.deliver("releaser")
    repeated = await harness.tool(worker_turn, "execute_approved_project_action",
                                  approval_id=approval_id)
    assert repeated["status"] == "succeeded"
    assert len(portal.requests) == 1
    await harness.tool(worker_turn, "mark_task_status", task_id=task_id, status="done",
                       result_markdown="Submitted with receipt PORTAL-1.")
    assert len(portal.requests) == 1


@pytest.mark.req("EXE-21")
async def test_resume_refuses_an_approval_continuation_with_a_pending_approval(harness, monkeypatch):
    portal = _Portal(monkeypatch)
    ready = await _ready_for_approval(harness)
    execution_id = ready["execution"]["execution_id"]
    await harness.tool(ready["lead_turn"], "seal_project_plan", execution_id=execution_id,
                       required_task_ids=[ready["work_task"], ready["action_task"]])
    await _request_approval(harness, ready)
    # The requesting turn fails in the engine while the approval still waits.
    await harness.end_turn(ready["releaser_turn"], outcome="failed")

    text = await harness.tool_error(
        ready["lead_turn"], "resume_project_task", execution_id=execution_id,
        task_id=ready["action_task"], guidance="Try again.",
    )
    assert "TASK_WAITING_FOR_USER" in text
    assert await _no_turn_delivered(harness, "releaser")
    async with harness.sessions() as db:
        task = await db.get(Task, ready["action_task"])
        assert task.status == "blocked"
        assert "Try again." not in task.spec
    assert portal.requests == []


@pytest.mark.req("EXE-21")
@pytest.mark.parametrize("outcome", ["in_flight", "unknown"])
async def test_resume_refuses_an_approval_continuation_with_unknown_action_outcome(
    harness, monkeypatch, outcome,
):
    from anygarden.db.execution_approval_models import ExecutionApproval

    portal = _Portal(monkeypatch)

    async def consume_without_outcome(approval_id: str, continuation: Turn) -> None:
        # The send started and its outcome was never recorded (in flight), or
        # it was recorded as unknown: a restart could send it twice.
        async with harness.sessions() as db:
            row = await db.get(ExecutionApproval, approval_id)
            row.status = "executing" if outcome == "in_flight" else "unknown"
            row.executing_turn_id = continuation.request_id
            if outcome == "unknown":
                row.error = "ACTION_OUTCOME_UNKNOWN"
            await db.commit()

    flow = await _approve_then_fail_continuation(harness, before_failure=consume_without_outcome)
    task_id = flow["action_task"]

    lead_turn = await _lead_notice_for(harness, flow["lead_turn"], task_id)
    assert "resume_project_task" not in json.dumps(lead_turn.frame, ensure_ascii=False)
    text = await harness.tool_error(
        lead_turn, "resume_project_task", execution_id=flow["execution_id"],
        task_id=task_id, guidance="Try again.",
    )
    assert "ACTION_OUTCOME_UNKNOWN" in text
    assert await _no_turn_delivered(harness, "releaser")
    async with harness.sessions() as db:
        task = await db.get(Task, task_id)
        assert task.status == "blocked"
        assert "Try again." not in task.spec
    assert portal.requests == []


@pytest.mark.req("EXE-10")
async def test_transient_fence_closed_by_recovery_then_retried_is_not_counted(harness):
    """A transient fence that recovery closes (no redispatch) spent no
    transient retry. After the user retries that request, the next transient
    failure is the *first* transient retry (30 s, count 1) and the shared
    ``max_retries`` the user retry consumed is not handed back."""
    from datetime import UTC, datetime, timedelta

    from anygarden.turns.service import recover_stalled_turns

    flow = await harness.begin_and_delegate()
    task_id = flow["delegated"]["task_id"]
    await harness.end_turn(flow["lead_turn"])
    first = await harness.deliver("worker")
    await _fail_worker(harness, first)

    # The agent is stopped before recovery runs: recovery fences the
    # transient attempt and closes the turn without a retry.
    async def set_worker_desired(state: str) -> None:
        async with harness.sessions() as db:
            agent = await db.get(Agent, harness.ids["worker"])
            agent.desired_state = state
            await db.commit()

    await set_worker_desired("stopped")
    recovered = await recover_stalled_turns(harness.sessions, harness.manager)
    assert recovered.redispatched == 0
    async with harness.sessions() as db:
        turn = await db.get(AgentTurn, first.request_id)
        assert turn.state in {"failed", "cancelled"}
        assert turn.retry_count == 0
    assert (await _worker_recovery(harness, task_id))["recovery"][
        "transient_retry_count"] == 0
    await set_worker_desired("running")

    retry = await harness.client.post(
        f"/api/v1/execution-tasks/{task_id}/retry",
        json={"operation_id": str(uuid4()), "expected_input_revision": 1,
              "expected_request_id": first.request_id,
              "expected_attempt": first.attempt},
        headers=harness.user(),
    )
    assert retry.status_code == 200, retry.text
    second = await harness.deliver("worker")
    assert (second.request_id, second.attempt) == (first.request_id, 2)

    # The next transient failure is the first transient retry.
    await _fail_worker(harness, second)
    delay = await _recover_and_release_retry(harness, first.request_id)
    assert 25 <= delay <= 30
    recovery = (await _worker_recovery(harness, task_id))["recovery"]
    assert recovery["transient_retry_count"] == 1
    third = await harness.deliver("worker")
    assert third.attempt == 3

    # The user retry spent the single lease retry: a lost lease now ends it.
    async with harness.sessions() as db:
        attempt = await db.scalar(select(AgentTurnAttempt).where(
            AgentTurnAttempt.turn_id == third.request_id,
            AgentTurnAttempt.attempt_number == third.attempt))
        attempt.local_execution_id = None
        attempt.lease_expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await db.commit()
    recovered = await recover_stalled_turns(harness.sessions, harness.manager)
    assert (recovered.redispatched, recovered.failed) == (0, 1)


# -- #901 single-call delegation ---------------------------------------------


async def _set_desired(harness: Harness, agent: str, state: str) -> None:
    async with harness.sessions() as db:
        (await db.get(Agent, harness.ids[agent])).desired_state = state
        await db.commit()


async def _delegate_result(harness: Harness, turn: Turn, **arguments) -> dict:
    return await harness.tool_error_or_ok(turn, "delegate_to_subroom", **arguments)


@pytest.mark.req("EXE-23", "EXE-11", "EXE-12")
async def test_delegate_to_subroom_hands_one_task_over_in_a_single_call(harness):
    # Only the development room has a running agent, so neither the subroom
    # nor the assignee has to be named.
    await _set_desired(harness, "releaser", "stopped")
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")
    lead_frames = len(harness.sockets["lead"].frames)

    result = await harness.tool(
        lead_turn, "delegate_to_subroom",
        spec="Login fails for accounts with uppercase emails.",
    )

    assert result["status"] == "waiting_children"
    assert result["subroom"] == {"room_id": harness.ids["worker_room"], "name": "development"}
    assert result["assignee"] == {"participant_id": harness.ids["worker_pid"], "name": "garden-dev"}
    assert "complete_project_execution" in result["note"]
    async with harness.sessions() as db:
        child = await db.get(Task, result["task_id"])
        assert child.parent_task_id == result["root_task_id"]
        assert child.execution_id == result["execution_id"]
        assert child.role == "work"
        assert child.title == "Login fails for accounts with uppercase emails."
        assert "Fix the login bug" in child.spec
        execution = await db.get(ProjectExecution, result["execution_id"])
        assert execution.plan_sealed
        assert execution.required_task_ids == [child.id]
        assert not execution.requires_qa

    # Both the root and the child task are pushed to the operating room.
    pushed = {f["task"]["id"] for f in harness.sockets["lead"].frames[lead_frames:]
              if f.get("type") == "task.updated"}
    assert {result["root_task_id"], result["task_id"]} <= pushed

    # The assignee receives the assignment as its own leased turn.
    worker_turn = await harness.deliver("worker")
    assert worker_turn.frame["metadata"]["task_assignment"]["task_id"] == result["task_id"]
    assert worker_turn.execution_id == result["execution_id"]


@pytest.mark.req("EXE-23")
async def test_delegate_to_subroom_replay_returns_the_same_task(harness):
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")
    args = {"subroom": "development", "spec": "Normalize emails before comparing.",
            "title": "Fix login"}

    first = await harness.tool(lead_turn, "delegate_to_subroom", **args)
    again = await harness.tool(lead_turn, "delegate_to_subroom", **args)

    assert again["task_id"] == first["task_id"]
    assert again["execution_id"] == first["execution_id"]
    async with harness.sessions() as db:
        children = (await db.scalars(select(Task).where(
            Task.execution_id == first["execution_id"],
            Task.id != first["root_task_id"],
        ))).all()
    assert [t.id for t in children] == [first["task_id"]]


@pytest.mark.req("EXE-23")
async def test_delegate_to_subroom_asks_to_choose_among_several_subrooms(harness):
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")

    rejected = await _delegate_result(harness, lead_turn, spec="Fix it.")

    assert rejected["isError"]
    content = rejected["structuredContent"]
    assert content["code"] == "SUBROOM_CHOICE_REQUIRED"
    assert rejected["content"][0]["text"].startswith("SUBROOM_CHOICE_REQUIRED: ")
    assert {room["name"] for room in content["subrooms"]} == {"development", "release"}
    # Nothing was started: the rejected call leaves no execution behind.
    async with harness.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ProjectExecution)) == 0
        assert await db.scalar(select(func.count()).select_from(Task)) == 0

    # The model retries with the subroom's name and the same turn succeeds.
    result = await harness.tool(lead_turn, "delegate_to_subroom",
                                subroom="release", spec="Fix it.")
    assert result["subroom"]["room_id"] == harness.ids["releaser_room"]
    assert result["assignee"]["participant_id"] == harness.ids["releaser_pid"]


@pytest.mark.req("EXE-23")
async def test_delegate_to_subroom_refuses_a_subroom_without_running_agents(harness):
    await _set_desired(harness, "releaser", "stopped")
    await harness.user_request("Ship the release notes")
    lead_turn = await harness.deliver("lead")

    rejected = await _delegate_result(harness, lead_turn, subroom="release",
                                      spec="Write the notes.")

    assert rejected["isError"]
    assert rejected["structuredContent"]["code"] == "ASSIGNEE_NOT_FOUND"
    assert rejected["structuredContent"]["assignees"] == []
    async with harness.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ProjectExecution)) == 0
        assert await db.scalar(select(func.count()).select_from(Task)) == 0


@pytest.mark.req("EXE-23")
async def test_delegate_to_subroom_names_candidates_for_an_unknown_assignee(harness):
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")

    rejected = await _delegate_result(harness, lead_turn, subroom="development",
                                      assignee="nobody", spec="Fix it.")

    content = rejected["structuredContent"]
    assert content["code"] == "ASSIGNEE_NOT_FOUND"
    assert content["assignees"] == [{"participant_id": harness.ids["worker_pid"],
                                     "agent_id": harness.ids["worker"], "name": "garden-dev"}]

    result = await harness.tool(lead_turn, "delegate_to_subroom", subroom="development",
                                assignee="garden-dev", spec="Fix it.")
    assert result["assignee"]["participant_id"] == harness.ids["worker_pid"]


@pytest.mark.req("EXE-23")
async def test_delegate_to_subroom_requires_the_operating_lead(harness):
    async with harness.sessions() as db:
        (await db.get(Room, harness.ids["lead_room"])).representative_agent_id = None
        await db.commit()
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")

    rejected = await _delegate_result(harness, lead_turn, subroom="development", spec="Fix it.")

    assert rejected["structuredContent"]["code"] == "OPERATING_LEAD_REQUIRED"


@pytest.mark.req("EXE-23")
async def test_delegate_to_subroom_does_not_join_a_multi_task_plan(harness):
    flow = await harness.begin_and_delegate()
    lead_turn, execution = flow["lead_turn"], flow["execution"]
    other = await harness.tool(
        lead_turn, "delegate_project_task",
        execution_id=execution["execution_id"], parent_task_id=execution["root_task_id"],
        target_room_id=harness.ids["releaser_room"],
        assignee_participant_id=harness.ids["releaser_pid"],
        delegation_key="notes", title="Release notes", spec="Write the notes.",
    )
    await harness.tool(lead_turn, "seal_project_plan", execution_id=execution["execution_id"],
                       required_task_ids=[flow["delegated"]["task_id"], other["task_id"]])

    rejected = await _delegate_result(harness, lead_turn, subroom="development", spec="More.")

    assert rejected["structuredContent"]["code"] == "SINGLE_DELEGATION_ONLY"
    async with harness.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Task).where(
            Task.execution_id == execution["execution_id"])) == 3


@pytest.mark.req("EXE-23", "EXE-15")
async def test_delegate_to_subroom_result_wakes_the_lead_to_complete(harness):
    await harness.user_request("Fix the login bug")
    lead_turn = await harness.deliver("lead")
    result = await harness.tool(lead_turn, "delegate_to_subroom", subroom="development",
                                spec="Normalize emails before comparing.")
    await harness.end_turn(lead_turn)

    worker_turn = await harness.deliver("worker")
    await harness.tool(
        worker_turn, "mark_task_status", task_id=result["task_id"], status="done",
        result_markdown="Fixed: emails are lower-cased before comparison.",
    )

    lead_turn = await harness.deliver("lead")
    assert "emails are lower-cased" in json.dumps(lead_turn.frame)
    completed = await harness.tool(
        lead_turn, "complete_project_execution", execution_id=result["execution_id"],
        summary="Login bug fixed: emails are normalized before comparison.",
    )
    assert completed["status"] == "completed"


@pytest.mark.req("EXE-06")
async def test_history_links_only_request_and_delivery_turns(harness, monkeypatch):
    _Portal(monkeypatch)
    ready = await _ready_for_approval(harness)
    approval = await _request_approval(harness, ready)
    async with harness.sessions() as db:
        owner = await db.scalar(select(User).where(User.email == "owner@anygarden.io"))
        owner.is_admin = True
        await db.commit()

    async def check_link(turn):
        response = await harness.client.get(
            f"/api/v1/turns/{turn.request_id}", headers=harness.user(),
        )
        assert response.status_code == 200, response.text
        assert response.json()["approval_room_id"] == harness.ids["lead_room"]
        assert response.json()["approval_ids"] == [approval["id"]]
        url = f"/api/v1/rooms/{harness.ids['lead_room']}/execution-approvals"
        for key, expected in [(turn.request_id, [approval["id"]]), ("unrelated", [])]:
            listed = await harness.client.get(url, params={"request_id": key}, headers=harness.user())
            assert [item["id"] for item in listed.json()] == expected

    await check_link(ready["releaser_turn"])
    assert (await _decide(harness, approval["id"], "approve")).status_code == 200
    await harness.end_turn(ready["releaser_turn"])
    resumed = await harness.deliver("releaser")
    await harness.tool(resumed, "execute_approved_project_action", approval_id=approval["id"])
    await check_link(resumed)


@pytest.mark.req("EXE-06")
async def test_history_disables_approval_after_input_change(harness):
    ready = await _ready_for_approval(harness)
    approval = await _request_approval(harness, ready)
    url = f"/api/v1/rooms/{harness.ids['lead_room']}/execution-approvals"
    params = {"request_id": ready["releaser_turn"].request_id}
    # The ordinary room contract is still accessible without admin rights.
    assert (await harness.client.get(url, headers=harness.user())).status_code == 200
    assert (await harness.client.get(url, params=params, headers=harness.user())).status_code == 403
    async with harness.sessions() as db:
        owner = await db.get(User, harness.ids["owner"])
        owner.is_admin = True
        execution = await db.get(ProjectExecution, ready["execution"]["execution_id"])
        execution.input_revision += 1
        await db.commit()
    listed = await harness.client.get(url, params=params, headers=harness.user())
    row, = listed.json()
    assert not row["is_current"] and not row["can_decide"]
    assert (await _decide(harness, approval["id"], "approve")).status_code == 409
