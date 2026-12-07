"""mDNS advertising for LAN pairing, with zeroconf replaced (#1081)."""

from __future__ import annotations

import pytest

from anygarden.machine_pairing.advertiser import (
    SERVICE_TYPE,
    Advertiser,
    advertise_addresses,
)


class FakeZeroconf:
    def __init__(self) -> None:
        self.registered = []
        self.closed = False

    async def async_register_service(self, info, allow_name_change=False):
        self.registered.append(info)

    async def async_unregister_service(self, info):
        self.registered.remove(info)

    async def async_close(self):
        self.closed = True


def _ips():
    return ["127.0.0.1", "192.168.0.10", "169.254.1.1", "10.8.0.2", "fe80::1"]


@pytest.mark.req("NODE-19")
@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "::1"])
def test_loopback_binds_have_nothing_to_advertise(host):
    assert advertise_addresses(host, _ips) == []


def test_any_bind_advertises_every_routable_ipv4():
    assert advertise_addresses("0.0.0.0", _ips) == ["10.8.0.2", "192.168.0.10"]
    assert advertise_addresses("192.168.0.10", _ips) == ["192.168.0.10"]


@pytest.mark.req("NODE-19")
async def test_loopback_server_never_registers():
    zc = FakeZeroconf()
    advertiser = Advertiser(bind_host="127.0.0.1", port=8000, zeroconf_factory=lambda: zc)
    assert await advertiser.start() is False
    assert zc.registered == [] and not advertiser.active


async def test_start_registers_minimal_record_and_stop_removes_it():
    zc = FakeZeroconf()
    advertiser = Advertiser(
        bind_host="0.0.0.0",
        port=8100,
        name="home server",
        zeroconf_factory=lambda: zc,
        interface_ips=_ips,
    )
    assert await advertiser.start() is True
    assert await advertiser.start() is True  # idempotent
    (info,) = zc.registered
    assert info.type == SERVICE_TYPE and info.port == 8100
    props = {k.decode(): v.decode() for k, v in info.properties.items()}
    assert set(props) == {"v", "id", "name", "scheme"}
    assert props["name"] == "home server" and props["v"] == "1"
    assert sorted(info.parsed_addresses()) == ["10.8.0.2", "192.168.0.10"]

    await advertiser.stop()
    assert zc.registered == [] and zc.closed and not advertiser.active
    await advertiser.stop()  # stopping twice is harmless
