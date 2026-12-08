"""First `anygarden start` of a new node may join a server on the LAN (#1083)."""

from __future__ import annotations

import click
import pytest
from click.testing import CliRunner

from anygarden.machine.config import MachineConfig, MachinePaths, load_token
from anygarden.machine.discovery import DiscoveredServer
from anygarden.machine.pairing_client import PairingClientError, PairingResult
from anygarden.node import join as node_join
from anygarden.node import role as node_role

TOKEN = "mch_" + "c" * 43
HOME = DiscoveredServer("home-server", "192.168.0.10", 8000, "http", "abc")
OFFICE = DiscoveredServer("office", "192.168.0.20", 8000, "http", "def")


def _run(data_dir, *, found, interactive=True, input=None, pairing=None, monkeypatch=None):
    calls = {}

    async def find():
        return list(found)

    async def fake_run_pairing(base_url, *, name, hostname, on_code, poll_seconds, http=None):
        calls["base_url"] = base_url
        if isinstance(pairing, BaseException):
            raise pairing
        return PairingResult(machine_id="m-9", token=TOKEN, server_name="home-server")

    monkeypatch.setattr(node_join, "run_pairing", fake_run_pairing)
    monkeypatch.setattr(node_join.socket, "gethostname", lambda: "gpu-box")

    @click.command()
    def cmd():
        calls["role"] = node_join.first_run(data_dir, interactive=interactive, find=find)

    result = CliRunner().invoke(cmd, input=input)
    return result, calls


@pytest.mark.req("NODE-25")
def test_joining_saves_a_machine_link_and_the_role(tmp_path, monkeypatch):
    result, calls = _run(tmp_path, found=[HOME], input="\n", monkeypatch=monkeypatch)
    assert result.exit_code == 0, result.output
    assert calls["base_url"] == "http://192.168.0.10:8000"
    assert calls["role"] == node_role.NodeRole(
        "joined", server_name="home-server", server_url="http://192.168.0.10:8000"
    )
    assert node_role.load(tmp_path) == calls["role"]
    paths = MachinePaths.for_data_dir(tmp_path / "remote-machines" / "m-9")
    saved = MachineConfig.load(paths.config)
    assert saved.server_url == "ws://192.168.0.10:8000/ws/machines/m-9"
    assert saved.name == "gpu-box"
    assert load_token(paths.token) == TOKEN


@pytest.mark.req("NODE-25")
def test_choosing_a_separate_server_remembers_it(tmp_path, monkeypatch):
    result, calls = _run(tmp_path, found=[HOME], input="2\n", monkeypatch=monkeypatch)
    assert result.exit_code == 0, result.output
    assert "base_url" not in calls
    assert node_role.load(tmp_path) == node_role.NodeRole("server")
    assert not (tmp_path / "remote-machines").exists()


@pytest.mark.req("NODE-25")
def test_no_server_nearby_starts_as_a_server(tmp_path, monkeypatch):
    result, calls = _run(tmp_path, found=[], monkeypatch=monkeypatch)
    assert result.exit_code == 0, result.output
    assert calls["role"] == node_role.NodeRole("server")


def test_pick_among_several(tmp_path, monkeypatch):
    result, calls = _run(tmp_path, found=[HOME, OFFICE], input="2\n", monkeypatch=monkeypatch)
    assert result.exit_code == 0, result.output
    assert calls["base_url"] == "http://192.168.0.20:8000"

    other = tmp_path / "other"
    result, calls = _run(other, found=[HOME, OFFICE], input="3\n", monkeypatch=monkeypatch)
    assert calls["role"] == node_role.NodeRole("server")


@pytest.mark.req("NODE-25")
def test_without_a_terminal_nothing_is_asked_or_saved(tmp_path, monkeypatch):
    result, calls = _run(tmp_path, found=[HOME], interactive=False, monkeypatch=monkeypatch)
    assert result.exit_code == 0
    assert calls["role"] is None and node_role.load(tmp_path) is None


@pytest.mark.req("NODE-25")
def test_an_existing_node_is_never_asked(tmp_path, monkeypatch):
    (tmp_path / "anygarden.db").write_text("")
    result, calls = _run(tmp_path, found=[HOME], monkeypatch=monkeypatch)
    assert calls["role"] == node_role.NodeRole("server")
    assert "Looking for" not in result.output


def test_a_saved_role_is_reused(tmp_path, monkeypatch):
    saved = node_role.NodeRole("joined", server_name="home", server_url="http://h:8000")
    node_role.save(tmp_path, saved)
    result, calls = _run(tmp_path, found=[HOME], monkeypatch=monkeypatch)
    assert calls["role"] == saved and "Looking for" not in result.output


def test_a_refused_or_cancelled_join_saves_nothing(tmp_path, monkeypatch):
    result, _ = _run(
        tmp_path,
        found=[HOME],
        input="\n",
        pairing=PairingClientError("This server does not accept pairing requests."),
        monkeypatch=monkeypatch,
    )
    assert result.exit_code != 0 and "does not accept" in result.output
    assert node_role.load(tmp_path) is None

    result, _ = _run(tmp_path, found=[HOME], input="\n", pairing=KeyboardInterrupt(), monkeypatch=monkeypatch)
    assert result.exit_code != 0 and "Nothing was saved" in result.output
    assert node_role.load(tmp_path) is None
    assert not (tmp_path / "remote-machines").exists()


def test_role_file_round_trip_and_garbage(tmp_path):
    assert node_role.load(tmp_path) is None
    node_role.role_path(tmp_path).write_text("{not json")
    assert node_role.load(tmp_path) is None
    node_role.role_path(tmp_path).write_text('{"role": "boss"}')
    assert node_role.load(tmp_path) is None


@pytest.fixture()
def captured_bind(monkeypatch, tmp_path):
    """Run `anygarden start` up to uvicorn and record the bind address."""
    import os

    import uvicorn

    saved_env = dict(os.environ)
    seen = {}

    def fake_run(self):
        seen["host"] = self.config.host

    monkeypatch.setattr(uvicorn.Server, "run", fake_run)
    yield seen
    os.environ.clear()
    os.environ.update(saved_env)


@pytest.mark.req("NODE-30")
@pytest.mark.parametrize(
    ("args", "expected"), [([], "0.0.0.0"), (["--host", "127.0.0.1"], "127.0.0.1")]
)
def test_start_binds_every_interface_unless_told_otherwise(captured_bind, tmp_path, args, expected):
    from anygarden.cli import dispatch

    CliRunner().invoke(
        dispatch, ["start", "--data-dir", str(tmp_path / "node"), "--port", "8799", *args]
    )
    assert captured_bind["host"] == expected


@pytest.mark.req("NODE-29")
def test_the_plain_install_carries_server_machine_and_agent():
    import tomllib
    from pathlib import Path

    project = tomllib.loads(
        (Path(__file__).parents[1] / "pyproject.toml").read_text()
    )["project"]
    base = " ".join(project["dependencies"])
    for needed in ("fastapi", "uvicorn", "sqlalchemy", "websockets", "psutil", "zeroconf"):
        assert needed in base
    extras = project["optional-dependencies"]
    assert extras["server"] == extras["machine"] == extras["agent"] == []


@pytest.mark.req("NODE-27")
def test_setup_status_points_a_joined_node_to_its_server(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from anygarden.app import create_app
    from anygarden.config import AnygardenSettings

    monkeypatch.delenv("WEB_CONCURRENCY", raising=False)
    node_role.save(
        tmp_path,
        node_role.NodeRole("joined", server_name="home-server", server_url="http://192.168.0.10:8000"),
    )
    config = AnygardenSettings(
        local_node_data_dir=tmp_path,
        db_url=f"sqlite+aiosqlite:///{tmp_path / 'node.db'}",
        room_files_dir=tmp_path / "files",
        artifact_files_dir=tmp_path / "artifacts",
    )
    with TestClient(create_app(config)) as client:
        status = client.get("/api/v1/auth/setup").json()
        assert status["joined"] == {"name": "home-server", "url": "http://192.168.0.10:8000"}
        client.post(
            "/api/v1/auth/register",
            json={"email": "owner@example.test", "password": "test-password-123"},
        )
        assert "joined" not in client.get("/api/v1/auth/setup").json()
