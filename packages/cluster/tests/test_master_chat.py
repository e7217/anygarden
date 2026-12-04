"""Master chat: the admin-chosen agent every user can reach from any page (#1073)."""

from __future__ import annotations

import secrets
from datetime import UTC, datetime

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from anygarden.app import create_app
from anygarden.config import AnygardenSettings
from anygarden.db.engine import build_engine, build_session_factory
from anygarden.db.models import Agent, Base, Participant, Room
from anygarden.scheduler.lifecycle import AgentLifecycle
from anygarden.scheduler.machine_bus import MachineBus

PASSWORD = "first-password"


@pytest_asyncio.fixture()
async def env(tmp_path):
    config = AnygardenSettings(
        db_url=f"sqlite+aiosqlite:///{tmp_path / 'master.db'}",
        jwt_secret=secrets.token_urlsafe(32),
        log_level="DEBUG",
    )
    engine = build_engine(config.db_url)
    factory = build_session_factory(engine)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    bus = MachineBus()
    app = create_app(config)
    app.state.engine = engine
    app.state.session_factory = factory
    app.state.machine_bus = bus
    app.state.agent_lifecycle = AgentLifecycle(db_factory=factory, machine_bus=bus)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        admin = await _register(client, "admin@example.com")
        member = await _register(client, "member@example.com")
        async with factory() as db:
            agent = Agent(name="Guide", engine="codex", actual_state="running")
            other = Agent(name="Other", engine="codex", actual_state="running")
            db.add_all([agent, other])
            await db.commit()
            agent_id, other_id = agent.id, other.id
        yield {
            "client": client,
            "sessions": factory,
            "admin": _auth(admin["token"]),
            "member": _auth(member["token"]),
            "member_id": member["user_id"],
            "admin_id": admin["user_id"],
            "agent_id": agent_id,
            "other_id": other_id,
        }
    await engine.dispose()


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _register(client: AsyncClient, email: str) -> dict:
    resp = await client.post("/api/v1/auth/register", json={"email": email, "password": PASSWORD})
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _designate(env, agent_id: str | None):
    return await env["client"].put(
        "/api/v1/master-chat/settings", json={"agent_id": agent_id}, headers=env["admin"]
    )


async def _user_dms(env, user_id: str, agent_id: str) -> list[Room]:
    async with env["sessions"]() as db:
        return list((await db.execute(
            select(Room)
            .join(Participant, Participant.room_id == Room.id)
            .where(Room.is_dm.is_(True), Room.representative_agent_id == agent_id,
                   Participant.user_id == user_id)
        )).scalars())


@pytest.mark.req("AGT-13")
async def test_nothing_is_designated_by_default(env):
    resp = await env["client"].get("/api/v1/master-chat", headers=env["member"])
    assert resp.status_code == 200
    assert resp.json() == {"agent": None, "room_id": None, "can_designate": False}
    resp = await env["client"].get("/api/v1/master-chat", headers=env["admin"])
    assert resp.json()["can_designate"] is True

    resp = await env["client"].post("/api/v1/master-chat/room", headers=env["member"])
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "MASTER_NOT_SET"


@pytest.mark.req("AGT-13")
async def test_only_an_admin_designates_the_master(env):
    resp = await env["client"].put(
        "/api/v1/master-chat/settings", json={"agent_id": env["agent_id"]}, headers=env["member"]
    )
    assert resp.status_code == 403

    resp = await _designate(env, "no-such-agent")
    assert resp.status_code == 404

    resp = await _designate(env, env["agent_id"])
    assert resp.status_code == 200
    assert resp.json()["agent"]["id"] == env["agent_id"]
    assert resp.json()["agent"]["name"] == "Guide"


@pytest.mark.req("AGT-13")
async def test_opening_creates_one_dm_for_a_member_and_reuses_it(env):
    await _designate(env, env["agent_id"])

    resp = await env["client"].get("/api/v1/master-chat", headers=env["member"])
    assert resp.json()["agent"]["id"] == env["agent_id"]
    assert resp.json()["room_id"] is None  # reading never creates a room

    first = await env["client"].post("/api/v1/master-chat/room", headers=env["member"])
    assert first.status_code == 200, first.text
    second = await env["client"].post("/api/v1/master-chat/room", headers=env["member"])
    assert first.json()["room_id"] == second.json()["room_id"]

    dms = await _user_dms(env, env["member_id"], env["agent_id"])
    assert [dm.id for dm in dms] == [first.json()["room_id"]]
    async with env["sessions"]() as db:
        members = (await db.execute(
            select(Participant).where(Participant.room_id == first.json()["room_id"])
        )).scalars().all()
    assert {(p.user_id, p.agent_id, p.role) for p in members} == {
        (env["member_id"], None, "owner"),
        (None, env["agent_id"], "member"),
    }

    resp = await env["client"].get("/api/v1/master-chat", headers=env["member"])
    assert resp.json()["room_id"] == first.json()["room_id"]


@pytest.mark.req("AGT-13")
async def test_an_existing_dm_with_the_agent_is_continued(env):
    created = await env["client"].post(
        f"/api/v1/agents/{env['agent_id']}/dms", json={}, headers=env["admin"]
    )
    assert created.status_code == 201
    await _designate(env, env["agent_id"])

    resp = await env["client"].post("/api/v1/master-chat/room", headers=env["admin"])
    assert resp.json()["room_id"] == created.json()["id"]


@pytest.mark.req("AGT-13")
async def test_an_archived_dm_is_not_reused(env):
    await _designate(env, env["agent_id"])
    first = (await env["client"].post("/api/v1/master-chat/room", headers=env["member"])).json()
    async with env["sessions"]() as db:
        room = await db.get(Room, first["room_id"])
        room.archived_at = datetime.now(UTC)
        await db.commit()

    second = (await env["client"].post("/api/v1/master-chat/room", headers=env["member"])).json()
    assert second["room_id"] != first["room_id"]


@pytest.mark.req("AGT-13")
async def test_changing_or_clearing_the_master_follows_the_setting(env):
    await _designate(env, env["agent_id"])
    await _designate(env, env["other_id"])
    resp = await env["client"].post("/api/v1/master-chat/room", headers=env["member"])
    dms = await _user_dms(env, env["member_id"], env["other_id"])
    assert [dm.id for dm in dms] == [resp.json()["room_id"]]

    resp = await _designate(env, None)
    assert resp.status_code == 200 and resp.json()["agent"] is None
    resp = await env["client"].get("/api/v1/master-chat", headers=env["member"])
    assert resp.json() == {"agent": None, "room_id": None, "can_designate": False}


@pytest.mark.req("AGT-13")
async def test_a_deleted_master_reads_as_none(env):
    await _designate(env, env["agent_id"])
    async with env["sessions"]() as db:
        await db.delete(await db.get(Agent, env["agent_id"]))
        await db.commit()

    resp = await env["client"].get("/api/v1/master-chat", headers=env["member"])
    assert resp.json() == {"agent": None, "room_id": None, "can_designate": False}
    resp = await env["client"].post("/api/v1/master-chat/room", headers=env["member"])
    assert resp.status_code == 409


@pytest.mark.req("AGT-13")
async def test_the_member_can_open_the_room_the_server_made(env):
    await _designate(env, env["agent_id"])
    room_id = (await env["client"].post("/api/v1/master-chat/room", headers=env["member"])).json()["room_id"]

    resp = await env["client"].get(f"/api/v1/rooms/{room_id}", headers=env["member"])
    assert resp.status_code == 200, resp.text
    resp = await env["client"].get("/api/v1/rooms?is_dm=true", headers=env["member"])
    assert room_id in {room["id"] for room in resp.json()}
