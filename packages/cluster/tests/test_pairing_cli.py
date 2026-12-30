"""`anygarden pairing …` against a real app through Starlette's TestClient (#1081)."""

from __future__ import annotations

import asyncio
import uuid

import httpx
import pytest
from click.testing import CliRunner
from starlette.testclient import TestClient

from anygarden import pairing_cli
from anygarden.app import create_app
from anygarden.auth.api_key import generate_api_key, hash_api_key
from anygarden.config import AnygardenSettings
from anygarden.db.engine import build_engine, build_session_factory
from anygarden.db.models import Base, User, UserApiKey
from anygarden.machine import pairing_crypto as pc

BASE = "/api/v1/machine-pairing"


class FakeAdvertiser:
    name = "test-server"
    port = 8000
    active = False

    def addresses(self):
        return ["192.168.0.10"]

    async def start(self):
        self.active = True
        return True

    async def stop(self):
        self.active = False


@pytest.fixture()
def env(config: AnygardenSettings, tmp_path, monkeypatch):
    config.db_url = f"sqlite+aiosqlite:///{tmp_path / f'pcli-{uuid.uuid4().hex}.db'}"
    engine = build_engine(config.db_url)
    sessions = build_session_factory(engine)
    keys = {scope: generate_api_key() for scope in ("write", "admin")}

    async def setup():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            admin = User(email="admin@anygarden.io", password_hash="x", is_admin=True)
            db.add(admin)
            await db.flush()
            for scope, key in keys.items():
                hashed, hint = hash_api_key(key)
                db.add(
                    UserApiKey(
                        user_id=admin.id, name=scope, scope=scope, token_hash=hashed, lookup_hint=hint
                    )
                )
            await db.commit()

    asyncio.run(setup())
    app = create_app(config)
    app.state.config = config
    app.state.engine = engine
    app.state.session_factory = sessions
    app.state.machine_pairing_advertiser = FakeAdvertiser()
    client = TestClient(app)

    class SharedClient:
        """The CLI closes its client; keep the shared TestClient open."""

        def __init__(self, headers):
            self.auth = headers

        def request(self, method, url, **kwargs):
            return client.request(method, url, headers=self.auth, **kwargs)

        def close(self):
            pass

    def fake_client(server, headers):
        return SharedClient(headers)

    monkeypatch.setattr(pairing_cli, "_client", fake_client)
    yield {"client": client, "keys": keys, "app": app}
    asyncio.run(engine.dispose())


def _admin(env) -> dict[str, str]:
    return {"Authorization": f"Bearer {env['keys']['admin']}"}


def _run(env, *args, scope="admin", input=None):
    return CliRunner().invoke(
        pairing_cli.pairing_group,
        [*args, "--api-key", env["keys"][scope]],
        input=input,
    )


def _machine_request(client) -> tuple[str, str]:
    """Do the machine's half of the handshake; return (request id, code)."""
    _, pub = pc.new_keypair()
    nonce = pc.new_nonce()
    created = client.post(
        f"{BASE}/requests",
        json={
            "name": "gpu-box",
            "hostname": "gpu-box.local",
            "machine_public": pc.encode(pub),
            "commitment": pc.encode(pc.commitment(pub, nonce)),
        },
    ).json()
    client.post(
        f"{BASE}/requests/{created['request_id']}/reveal",
        json={"machine_nonce": pc.encode(nonce)},
    )
    code = pc.short_code(
        pub,
        pc.decode(created["server_public"], 32),
        nonce,
        pc.decode(created["server_nonce"], 32),
    )
    return created["request_id"], code


@pytest.mark.req("NODE-24")
def test_enable_list_approve_by_code(env):
    enabled = _run(env, "enable")
    assert enabled.exit_code == 0, enabled.output
    assert "192.168.0.10" in enabled.output

    request_id, code = _machine_request(env["client"])
    listed = _run(env, "list")
    assert pc.format_code(code) in listed.output and "gpu-box" in listed.output

    approved = _run(env, "approve", pc.format_code(code), input="y\n")
    assert approved.exit_code == 0, approved.output
    assert "Approved gpu-box" in approved.output
    pending = env["client"].get(f"{BASE}/pending", headers=_admin(env)).json()
    assert pending[0]["id"] == request_id and pending[0]["approved"] is True


def test_approve_asks_first_and_reject_removes(env):
    _run(env, "enable")
    request_id, code = _machine_request(env["client"])
    declined = _run(env, "approve", code, input="n\n")
    assert declined.exit_code != 0
    assert env["client"].get(f"{BASE}/pending", headers=_admin(env)).json()[0]["approved"] is False

    rejected = _run(env, "reject", request_id)
    assert rejected.exit_code == 0, rejected.output
    assert env["client"].get(f"{BASE}/pending", headers=_admin(env)).json() == []


def test_a_request_id_is_never_read_as_an_option(env, monkeypatch):
    """#1109 — a URL-safe ID can start with "-", which the CLI takes for an option."""
    from anygarden.machine_pairing import service

    monkeypatch.setattr(service.secrets, "token_urlsafe", lambda n=None: "-" + "a" * 21)
    _run(env, "enable")
    request_id, _ = _machine_request(env["client"])
    assert not request_id.startswith("-")
    rejected = _run(env, "reject", request_id)
    assert rejected.exit_code == 0, rejected.output


@pytest.mark.req("NODE-24")
def test_write_scope_key_is_refused(env):
    result = _run(env, "list", scope="write")
    assert result.exit_code != 0
    assert "admin scope" in result.output


def test_unknown_code_and_disable(env):
    _run(env, "enable")
    result = _run(env, "approve", "123 456", "--yes")
    assert result.exit_code != 0 and "No waiting request" in result.output
    off = _run(env, "disable")
    assert "Pairing is off" in off.output


def test_unreachable_server_is_explained(monkeypatch):
    def broken(server, headers):
        return httpx.Client(
            base_url=server,
            transport=httpx.MockTransport(lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused"))),
        )

    monkeypatch.setattr(pairing_cli, "_client", broken)
    result = CliRunner().invoke(pairing_cli.pairing_group, ["status", "--api-key", "agu_x"])
    assert result.exit_code != 0
    assert "Could not reach the server" in result.output


@pytest.mark.req("NODE-28")
def test_no_key_on_the_nodes_computer_uses_the_local_token(env, tmp_path):
    from anygarden.machine_pairing import local_admin

    data_dir = tmp_path / "node"
    env["app"].state.local_admin_token = local_admin.issue(data_dir)
    _run(env, "enable")
    request_id, code = _machine_request(env["client"])

    result = CliRunner().invoke(
        pairing_cli.pairing_group, ["approve", code, "--yes", "--data-dir", str(data_dir)]
    )
    assert result.exit_code == 0, result.output
    assert env["client"].get(f"{BASE}/pending", headers=_admin(env)).json()[0]["approved"]


@pytest.mark.req("NODE-28")
def test_a_stale_local_token_is_refused(env, tmp_path):
    from anygarden.machine_pairing import local_admin

    data_dir = tmp_path / "node"
    local_admin.issue(data_dir)  # written by an earlier start
    env["app"].state.local_admin_token = "current-token"
    result = CliRunner().invoke(
        pairing_cli.pairing_group, ["list", "--data-dir", str(data_dir)]
    )
    assert result.exit_code != 0 and "did not accept" in result.output


def test_no_key_and_no_node_explains(tmp_path, monkeypatch):
    monkeypatch.delenv("ANYGARDEN_API_KEY", raising=False)
    result = CliRunner().invoke(
        pairing_cli.pairing_group, ["list", "--data-dir", str(tmp_path / "none")]
    )
    assert result.exit_code != 0 and "--api-key" in result.output
