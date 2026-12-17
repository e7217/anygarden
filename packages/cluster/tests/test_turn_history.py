"""Admin run history uses real role checks and exclusive, stable page boundaries."""

import secrets
from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from anygarden.app import create_app
from anygarden.auth.jwt import create_guest_token, create_user_token
from anygarden.config import AnygardenSettings
from anygarden.db.models import ActivityLog, AgentTurn, RoomInviteLink, User
from anygarden.db.repository import append_message
from anygarden.turns.service import create_turn

from .test_durable_turns import turn_env as turn_env  # noqa: PLC0414  (pytest fixture)
from .test_peer_mention_safety_net import _add_token

pytestmark = [pytest.mark.asyncio, pytest.mark.req("COL-24")]


@pytest_asyncio.fixture
async def history(turn_env):
    env = turn_env
    secret = secrets.token_urlsafe(32)
    app = create_app(AnygardenSettings(db_url="sqlite+aiosqlite://", jwt_secret=secret))
    app.state.engine, app.state.session_factory = env["engine"], env["factory"]
    async with env["factory"]() as db:
        admin = User(email="history@test.com", password_hash="x", is_admin=True)
        db.add(admin)
        await db.flush()
        invite = RoomInviteLink(
            room_id=env["room"],
            created_by_user_id=admin.id,
            token_hash="x",
            lookup_hint="invite",
        )
        db.add(invite)
        tokens = {}
        for user in (
            admin,
            await db.scalar(select(User).where(User.email == "turns@test.com")),
        ):
            tokens["admin" if user.is_admin else "member"] = create_user_token(
                user.id, user.email, user.is_admin, secret=secret
            )
        now = datetime.now(UTC)
        turns = []
        for text in ["로그인 화면 10%", "Review copy", "Another question"]:
            msg = await append_message(db, env["room"], env["user_participant"], text)
            turn = await create_turn(
                db,
                room_id=env["room"],
                participant_id=env["agent_participant"],
                agent_id=env["agent"],
                trigger_message_id=msg.id,
            )
            turn.created_at = now
            db.add(
                ActivityLog(
                    agent_id=env["agent"],
                    room_id=env["room"],
                    request_id=turn.request_id,
                    event_type="message_received",
                    details={"parent_request_id": turns[0]} if len(turns) == 1 else {},
                )
            )
            turns.append(turn.request_id)
        await db.commit()
        tokens["guest"] = create_guest_token(
            user_id="visitor",
            room_id=env["room"],
            invite_id=invite.id,
            display_name="Visitor",
            secret=secret,
            expires_at=now + timedelta(hours=1),
        )
    tokens["agent"] = await _add_token(env["factory"], env["agent_participant"])
    headers = {
        role: {"Authorization": f"Bearer {token}"} for role, token in tokens.items()
    }
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers=headers["admin"],
    ) as client:
        yield client, headers, turns


async def test_history_filters_and_cursor(history):
    client, _, ids = history
    path = "/api/v1/turns"
    params = {"limit": 1}
    for expected in sorted(ids, reverse=True):
        rows = (await client.get(path, params=params)).json()
        assert len(rows) == 1 and rows[0]["request_id"] == expected
        params.update(
            before_request_id=expected, before_created_at=rows[0]["created_at"]
        )
    assert (await client.get(path, params=params)).json() == []
    for query in [
        "before_request_id=x",
        "before_created_at=2026-05-01T00:00:00&before_request_id=x",
    ]:
        assert (await client.get(f"{path}?{query}")).status_code == 422
    for term, count in [
        ("로그인", 1),
        ("%", 1),
        ("REVIEW", 1),
        ("turn-ROOM", 3),
        ("turn-agent", 3),
    ]:
        assert len((await client.get(path, params={"q": term})).json()) == count


async def test_related_and_scoped_events(history, turn_env):
    client, _, (parent, child, other) = history
    detail = (await client.get(f"/api/v1/turns/{parent}")).json()
    assert [t["request_id"] for t in detail["children"]] == [child]
    detail = (await client.get(f"/api/v1/turns/{child}")).json()
    assert [t["request_id"] for t in detail["parents"]] == [parent]
    assert not detail["approval_ids"] and detail["source_message_id"]
    events = await client.get(
        f"/api/v1/agents/{turn_env['agent']}/activity?request_id={child}"
    )
    assert {row["request_id"] for row in events.json()} == {child}
    async with turn_env["factory"]() as db:
        turn = await db.get(AgentTurn, other)
        turn.trigger_message_id = None
        await db.commit()
    detail = (await client.get(f"/api/v1/turns/{other}")).json()
    assert detail["title"] is None and detail["source_message_id"] is None
    assert (await client.get("/api/v1/turns/missing")).status_code == 404


async def test_denied_and_revoked(history, turn_env):
    client, headers, ids = history
    async with turn_env["factory"]() as db:
        admin = await db.scalar(select(User).where(User.email == "history@test.com"))
        admin.is_admin = False
        await db.commit()
    for role, token in headers.items():
        for path in [
            "/api/v1/turns",
            f"/api/v1/turns/{ids[0]}",
            f"/api/v1/agents/{turn_env['agent']}/activity?request_id={ids[0]}",
        ]:
            response = await client.get(path, headers=token)
            assert response.status_code == 403, (role, path, response.text)


async def test_durable_peer_relation_survives_wakeup(history, turn_env):
    from anygarden.db.models import PeerAskGroup, PeerAskTarget

    client, _, (target, caller, wake) = history
    async with turn_env["factory"]() as db:
        group = PeerAskGroup(
            room_id=turn_env["room"],
            caller_participant_id=turn_env["agent_participant"],
            caller_request_id=caller,
            wake_request_id=wake,
            deadline_at=datetime.now(UTC),
        )
        db.add(group)
        await db.flush()
        db.add(
            PeerAskTarget(
                group_id=group.id,
                target_participant_id=turn_env["agent_participant"],
                request_id=target,
                question="Review?",
            )
        )
        await db.commit()
    for request_id in (caller, wake):
        detail = (await client.get(f"/api/v1/turns/{request_id}")).json()
        assert [row["request_id"] for row in detail["children"]] == [target]


async def test_inaccessible_content_is_not_searchable_or_linked(history, monkeypatch):
    from anygarden.api.v1 import turns

    async def hidden(*args, **kwargs):
        return frozenset()

    monkeypatch.setattr(turns, "accessible_room_ids", hidden)
    client, _, (parent, child, _) = history
    for term in ("turn-room", "로그인"):
        assert (await client.get("/api/v1/turns", params={"q": term})).json() == []
    for request_id in (parent, child):
        detail = (await client.get(f"/api/v1/turns/{request_id}")).json()
        for field in ("room_name", "title", "source_message_id", "approval_room_id"):
            assert detail[field] is None
        assert not detail["parents"] and not detail["children"]
