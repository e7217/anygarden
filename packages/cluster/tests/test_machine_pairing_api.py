"""LAN machine pairing API end to end, driven by the machine's client (#1081)."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from anygarden.app import create_app
from anygarden.auth.jwt import create_user_token
from anygarden.auth.machine_token import verify_machine_token_hash
from anygarden.config import AnygardenSettings
from anygarden.db.engine import build_engine, build_session_factory
from anygarden.db.models import Base, Machine, MachineToken, User
from anygarden.machine import pairing_crypto as pc
from anygarden.machine.config import MachineConfig, MachinePaths, load_token
from anygarden.machine.pairing_client import (
    PairingClientError,
    PairingSession,
    save_paired_connection,
)

BASE = "/api/v1/machine-pairing"


class FakeAdvertiser:
    """Stands in for mDNS so tests never touch the network."""

    name = "test-server"
    port = 8000

    def __init__(self) -> None:
        self.active = False

    def addresses(self) -> list[str]:
        return ["192.168.0.10"]

    async def start(self) -> bool:
        self.active = True
        return True

    async def stop(self) -> None:
        self.active = False


@pytest_asyncio.fixture()
async def env(config: AnygardenSettings, tmp_path) -> AsyncIterator[dict]:
    config.db_url = f"sqlite+aiosqlite:///{tmp_path / f'pair-{uuid.uuid4().hex}.db'}"
    engine = build_engine(config.db_url)
    sessions = build_session_factory(engine)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with sessions() as db:
        member = User(email="member@anygarden.io", password_hash="x")
        admin = User(email="admin@anygarden.io", password_hash="x", is_admin=True)
        db.add_all([member, admin])
        await db.commit()
        for obj in (member, admin):
            await db.refresh(obj)
    app = create_app(config)
    app.state.config = config
    app.state.engine = engine
    app.state.session_factory = sessions
    app.state.machine_pairing_advertiser = FakeAdvertiser()
    secret = config.jwt_secret
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield {
            "app": app,
            "client": client,
            "sessions": sessions,
            "admin": admin,
            "admin_auth": {
                "Authorization": f"Bearer {create_user_token(admin.id, admin.email, True, secret=secret)}"
            },
            "member_auth": {
                "Authorization": f"Bearer {create_user_token(member.id, member.email, False, secret=secret)}"
            },
        }
    await engine.dispose()


async def _enable(env) -> None:
    resp = await env["client"].put(
        f"{BASE}/settings", json={"enabled": True}, headers=env["admin_auth"]
    )
    assert resp.status_code == 200, resp.text


async def _begin(env, name="gpu-box") -> PairingSession:
    session = PairingSession(env["client"], "http://test")
    await session.begin(name=name, hostname=f"{name}.local")
    return session


async def _machines(env) -> list[Machine]:
    async with env["sessions"]() as db:
        return list((await db.execute(select(Machine))).scalars())


@pytest.mark.req("NODE-19")
async def test_machine_endpoints_are_hidden_while_pairing_is_off(env):
    resp = await env["client"].post(
        f"{BASE}/requests",
        json={"machine_public": "x", "commitment": "y"},
    )
    assert resp.status_code == 404
    assert resp.json()["code"] == "PAIRING_DISABLED"
    with pytest.raises(PairingClientError, match="does not accept"):
        await _begin(env)


@pytest.mark.req("NODE-19")
async def test_settings_toggle_drives_advertising(env):
    advertiser = env["app"].state.machine_pairing_advertiser
    await _enable(env)
    assert advertiser.active
    settings = (await env["client"].get(f"{BASE}/settings", headers=env["admin_auth"])).json()
    assert settings == {
        "enabled": True,
        "advertising": True,
        "addresses": ["192.168.0.10"],
        "port": 8000,
        "server_name": "test-server",
    }
    resp = await env["client"].put(
        f"{BASE}/settings", json={"enabled": False}, headers=env["admin_auth"]
    )
    assert resp.json()["enabled"] is False and not advertiser.active


@pytest.mark.req("NODE-21")
@pytest.mark.req("NODE-23")
async def test_one_approval_creates_a_machine_owned_by_the_approver(env, tmp_path):
    await _enable(env)
    session = await _begin(env)

    pending = (await env["client"].get(f"{BASE}/pending", headers=env["admin_auth"])).json()
    assert len(pending) == 1
    assert pending[0]["code"] == session.code  # both screens show the same code
    assert pending[0]["name"] == "gpu-box"
    assert await session.poll() is None  # waiting for the admin
    assert await _machines(env) == []

    resp = await env["client"].post(
        f"{BASE}/pending/{pending[0]['id']}/approve", headers=env["admin_auth"]
    )
    assert resp.status_code == 200 and resp.json()["approved"] is True
    result = await session.poll()
    assert result is not None and result.server_name == "test-server"

    machines = await _machines(env)
    assert [m.id for m in machines] == [result.machine_id]
    assert machines[0].owner_user_id == env["admin"].id
    async with env["sessions"]() as db:
        stored = (await db.execute(select(MachineToken))).scalar_one()
    assert verify_machine_token_hash(result.token, stored.token_hash)

    with pytest.raises(PairingClientError):  # collected once, then gone
        await session.poll()

    paths = MachinePaths.for_data_dir(tmp_path / "machine")
    save_paired_connection(result, "http://192.168.0.10:8000", "gpu-box", paths)
    saved = MachineConfig.load(paths.config)
    assert saved.machine_id == result.machine_id
    assert saved.server_url == f"ws://192.168.0.10:8000/ws/machines/{result.machine_id}"
    assert load_token(paths.token) == result.token


@pytest.mark.req("NODE-23")
async def test_machine_declining_after_approval_creates_nothing(env):
    await _enable(env)
    session = await _begin(env)
    await env["client"].post(
        f"{BASE}/approve-by-code", json={"code": session.code}, headers=env["admin_auth"]
    )
    await session.cancel()
    assert (await env["client"].get(f"{BASE}/pending", headers=env["admin_auth"])).json() == []
    with pytest.raises(PairingClientError, match="rejected, cancelled or expired"):
        await session.poll()
    assert await _machines(env) == []


@pytest.mark.req("NODE-21")
async def test_rejection_creates_nothing(env):
    await _enable(env)
    session = await _begin(env)
    await session.confirm()
    resp = await env["client"].post(
        f"{BASE}/pending/{session.request_id}/reject", headers=env["admin_auth"]
    )
    assert resp.status_code == 204
    with pytest.raises(PairingClientError):
        await session.poll()
    assert await _machines(env) == []


@pytest.mark.req("NODE-24")
async def test_approve_by_code_with_an_admin_api_key(env):
    await _enable(env)
    session = await _begin(env)
    client = env["client"]
    keys = {}
    for scope in ("write", "admin"):
        resp = await client.post(
            "/api/v1/auth/api-keys",
            json={"name": scope, "scope": scope},
            headers=env["admin_auth"],
        )
        keys[scope] = {"Authorization": f"Bearer {resp.json()['key']}"}

    denied = await client.post(
        f"{BASE}/approve-by-code", json={"code": session.code}, headers=keys["write"]
    )
    assert denied.status_code == 403
    assert (await client.get(f"{BASE}/pending", headers=keys["write"])).status_code == 403

    approved = await client.post(
        f"{BASE}/approve-by-code",
        json={"code": pc.format_code(session.code)},
        headers=keys["admin"],
    )
    assert approved.status_code == 200 and approved.json()["id"] == session.request_id
    assert await session.poll() is not None

    unknown = await client.post(
        f"{BASE}/approve-by-code", json={"code": "123456"}, headers=keys["admin"]
    )
    assert unknown.status_code == 404


async def test_non_admins_cannot_see_or_approve(env):
    await _enable(env)
    session = await _begin(env)
    for method, path, body in (
        ("GET", f"{BASE}/pending", None),
        ("POST", f"{BASE}/pending/{session.request_id}/approve", None),
        ("POST", f"{BASE}/approve-by-code", {"code": session.code}),
        ("PUT", f"{BASE}/settings", {"enabled": False}),
    ):
        resp = await env["client"].request(method, path, json=body, headers=env["member_auth"])
        assert resp.status_code == 403, path


@pytest.mark.req("NODE-20")
async def test_a_reveal_that_breaks_the_commitment_is_refused(env):
    await _enable(env)
    _, pub = pc.new_keypair()
    nonce = pc.new_nonce()
    created = await env["client"].post(
        f"{BASE}/requests",
        json={
            "name": "x",
            "machine_public": pc.encode(pub),
            "commitment": pc.encode(pc.commitment(pub, nonce)),
        },
    )
    request_id = created.json()["request_id"]
    resp = await env["client"].post(
        f"{BASE}/requests/{request_id}/reveal",
        json={"machine_nonce": pc.encode(pc.new_nonce())},
    )
    assert resp.status_code == 409
    assert (await env["client"].get(f"{BASE}/requests/{request_id}")).status_code == 404


async def test_malformed_keys_are_rejected(env):
    await _enable(env)
    resp = await env["client"].post(
        f"{BASE}/requests", json={"machine_public": "short", "commitment": "short"}
    )
    assert resp.status_code == 422
    assert resp.json()["code"] == "PAIRING_INVALID_VALUE"


@pytest.mark.req("NODE-19")
async def test_an_integrated_node_accepts_requests_until_turned_off(env, tmp_path):
    env["app"].state.config.local_node_data_dir = tmp_path / "node"
    settings = (await env["client"].get(f"{BASE}/settings", headers=env["admin_auth"])).json()
    assert settings["enabled"] is True
    session = await _begin(env)
    assert session.code
    await env["client"].put(f"{BASE}/settings", json={"enabled": False}, headers=env["admin_auth"])
    with pytest.raises(PairingClientError, match="does not accept"):
        await _begin(env, name="other")
