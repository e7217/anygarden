"""`anygarden machine pair` and pairing from `run` with nothing saved (#1081)."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from anygarden.machine import cli, config
from anygarden.machine.discovery import DiscoveredServer, parse_service
from anygarden.machine.pairing_client import PairingClientError, PairingResult
from click.testing import CliRunner

TOKEN = "mch_" + "b" * 43
SERVER = DiscoveredServer(
    name="home-server", address="192.168.0.10", port=8000, scheme="http", instance_id="abc"
)


@pytest.fixture()
def saved_files(tmp_path, monkeypatch):
    folder = tmp_path / "machine-settings"
    monkeypatch.setattr(config, "ANYGARDEN_DIR", folder)
    monkeypatch.setattr(config, "CONFIG_PATH", folder / "machine.toml")
    monkeypatch.setattr(config, "TOKEN_PATH", folder / "machine.token")
    return folder


class FakeSession:
    instances: list[FakeSession] = []
    polls_before_approval = 1
    fail_begin: str | None = None

    def __init__(self, http, base_url):
        self.base_url = base_url
        self.server_name = "home-server"
        self.confirmed = False
        self.cancelled = False
        self.begin_args = None
        self._polls = 0
        FakeSession.instances.append(self)

    async def begin(self, *, name, hostname):
        if FakeSession.fail_begin:
            raise PairingClientError(FakeSession.fail_begin)
        self.begin_args = (name, hostname)
        return "482913"

    async def confirm(self):
        self.confirmed = True

    async def cancel(self):
        self.cancelled = True

    async def poll(self):
        self._polls += 1
        if self._polls <= FakeSession.polls_before_approval:
            return None
        return PairingResult(machine_id="m-1", token=TOKEN, server_name="home-server")


@pytest.fixture()
def pairing(monkeypatch, saved_files):
    FakeSession.instances = []
    FakeSession.polls_before_approval = 1
    FakeSession.fail_begin = None
    found = [SERVER]
    monkeypatch.setattr(cli, "PairingSession", FakeSession)
    monkeypatch.setattr(cli, "discover", AsyncMock(side_effect=lambda: list(found)))
    monkeypatch.setattr(cli, "_stdin_is_tty", lambda: True)
    monkeypatch.setattr(cli, "PAIRING_POLL_SECONDS", 0)
    monkeypatch.setattr(cli.socket, "gethostname", lambda: "gpu-box")
    return found


def test_pair_finds_the_server_and_saves_after_both_confirm(pairing):
    result = CliRunner().invoke(cli.main, ["pair"], input="y\ny\n")
    assert result.exit_code == 0, result.output
    assert "482 913" in result.output
    (session,) = FakeSession.instances
    assert session.base_url == "http://192.168.0.10:8000"
    assert session.begin_args == ("gpu-box", "gpu-box")
    assert session.confirmed and not session.cancelled
    saved = config.MachineConfig.load()
    assert saved.machine_id == "m-1"
    assert saved.server_url == "ws://192.168.0.10:8000/ws/machines/m-1"
    assert config.load_token() == TOKEN
    assert TOKEN not in result.output


@pytest.mark.req("NODE-23")
def test_answering_no_cancels_and_saves_nothing(pairing):
    result = CliRunner().invoke(cli.main, ["pair"], input="y\nn\n")
    assert result.exit_code != 0
    assert "Nothing was saved" in result.output
    (session,) = FakeSession.instances
    assert session.cancelled and not session.confirmed
    assert not config.CONFIG_PATH.exists() and not config.TOKEN_PATH.exists()


def test_the_default_answer_is_no(pairing):
    result = CliRunner().invoke(cli.main, ["pair"], input="y\n\n")
    assert result.exit_code != 0
    assert FakeSession.instances[0].cancelled


def test_pair_with_server_skips_discovery(pairing):
    result = CliRunner().invoke(
        cli.main, ["pair", "--server", "http://10.8.0.2:8100/", "--name", "lab"], input="y\n"
    )
    assert result.exit_code == 0, result.output
    cli.discover.assert_not_called()
    assert FakeSession.instances[0].base_url == "http://10.8.0.2:8100"
    assert config.MachineConfig.load().name == "lab"


def test_choose_among_several_servers(pairing):
    other = DiscoveredServer(
        name="office", address="192.168.0.20", port=8000, scheme="http", instance_id="def"
    )
    pairing.append(other)
    result = CliRunner().invoke(cli.main, ["pair"], input="2\ny\n")
    assert result.exit_code == 0, result.output
    assert FakeSession.instances[0].base_url == "http://192.168.0.20:8000"


def test_nothing_found_explains_how_to_continue(pairing):
    pairing.clear()
    result = CliRunner().invoke(cli.main, ["pair"])
    assert result.exit_code != 0
    assert "--server" in result.output and "pairing enable" in result.output


def test_server_errors_are_shown_plainly(pairing):
    FakeSession.fail_begin = "This server does not accept pairing requests."
    result = CliRunner().invoke(cli.main, ["pair"], input="y\n")
    assert result.exit_code != 0
    assert "does not accept pairing requests" in result.output


def test_pair_needs_a_terminal(pairing, monkeypatch):
    monkeypatch.setattr(cli, "_stdin_is_tty", lambda: False)
    result = CliRunner().invoke(cli.main, ["pair", "--server", "http://10.0.0.1:8000"])
    assert result.exit_code != 0
    assert "interactive terminal" in result.output


def test_pair_refuses_to_replace_an_existing_connection(pairing):
    config.MachineConfig(machine_id="old", name="old", server_url="ws://x/ws/machines/old").save()
    result = CliRunner().invoke(cli.main, ["pair"], input="y\ny\n")
    assert result.exit_code != 0 and "--replace" in result.output
    assert FakeSession.instances == []


def test_run_without_a_connection_pairs_then_starts(pairing, monkeypatch):
    started = {}

    class FakeDaemon:
        def __init__(self, **kwargs):
            started.update(kwargs)

        async def run(self):
            return None

    monkeypatch.setattr(cli, "MachineDaemon", FakeDaemon)
    result = CliRunner().invoke(cli.main, ["run"], input="y\ny\n")
    assert result.exit_code == 0, result.output
    assert started["machine_id"] == "m-1"
    assert started["server_url"] == "ws://192.168.0.10:8000/ws/machines/m-1"
    assert started["machine_token"] == TOKEN


def test_run_without_a_terminal_keeps_the_old_error(pairing, monkeypatch):
    monkeypatch.setattr(cli, "_stdin_is_tty", lambda: False)
    result = CliRunner().invoke(cli.main, ["run"])
    assert result.exit_code == 1
    assert "anygarden machine pair" in result.output
    assert FakeSession.instances == []


def test_parse_service_reads_a_record():
    server = parse_service(
        {b"v": b"1", b"name": b"home", b"id": b"abc", b"scheme": b"http"},
        ["fe80::1", "192.168.0.10"],
        8000,
    )
    assert server == DiscoveredServer("home", "192.168.0.10", 8000, "http", "abc")
    assert server.base_url == "http://192.168.0.10:8000"
    assert parse_service({b"v": b"2"}, ["192.168.0.10"], 8000) is None
    assert parse_service({b"v": b"1", b"scheme": b"ftp"}, ["192.168.0.10"], 8000) is None
    assert parse_service({b"v": b"1"}, ["fe80::1"], 8000) is None


def test_rank_prefers_a_shared_subnet():
    import ipaddress

    from anygarden.machine.discovery import rank_addresses

    nets = [ipaddress.ip_network("192.168.100.0/24"), ipaddress.ip_network("127.0.0.0/8")]
    ranked = rank_addresses(("172.17.0.1", "172.40.11.253", "192.168.100.81"), nets)
    assert ranked[0] == "192.168.100.81"
    assert ranked[1:] == ["172.17.0.1", "172.40.11.253"]


async def test_choose_address_skips_unreachable_ones():
    import ipaddress

    from anygarden.machine.discovery import choose_address

    server = DiscoveredServer(
        "home", "172.17.0.1", 8000, "http", "abc", addresses=("172.17.0.1", "10.0.0.5")
    )
    nets = [ipaddress.ip_network("192.168.0.0/24")]

    async def only_ten(address, port):
        return address.startswith("10.")

    chosen = await choose_address(server, nets, reachable=only_ten)
    assert chosen is not None and chosen.base_url == "http://10.0.0.5:8000"

    async def none(address, port):
        return False

    assert await choose_address(server, nets, reachable=none) is None
