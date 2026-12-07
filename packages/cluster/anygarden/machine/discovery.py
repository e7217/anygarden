"""Find anygarden servers on the LAN over mDNS (#1081).

A server only advertises while an admin has pairing on and it is bound to a
non-loopback address. Being found is not trust: pairing still compares a
code on both screens.
"""

from __future__ import annotations

import asyncio
import ipaddress
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

SERVICE_TYPE = "_anygarden._tcp.local."
SUPPORTED_VERSION = "1"


@dataclass(frozen=True)
class DiscoveredServer:
    name: str
    address: str
    port: int
    scheme: str
    instance_id: str
    # Every advertised IPv4, best first; ``address`` is the one to dial.
    addresses: tuple[str, ...] = field(default=(), compare=False)

    @property
    def base_url(self) -> str:
        return f"{self.scheme}://{self.address}:{self.port}"


def _text(properties: Mapping[Any, Any], key: str) -> str:
    value = properties.get(key.encode(), properties.get(key))
    if isinstance(value, bytes):
        return value.decode(errors="replace")
    return str(value) if value is not None else ""


def parse_service(
    properties: Mapping[Any, Any], addresses: list[str], port: int | None
) -> DiscoveredServer | None:
    """A dialable server from one mDNS record, or ``None`` if unusable."""
    if _text(properties, "v") != SUPPORTED_VERSION or not port:
        return None
    scheme = _text(properties, "scheme") or "http"
    ipv4 = [a for a in addresses if ":" not in a]
    if scheme not in ("http", "https") or not ipv4:
        return None
    return DiscoveredServer(
        name=_text(properties, "name")[:100] or ipv4[0],
        address=ipv4[0],
        port=port,
        scheme=scheme,
        instance_id=_text(properties, "id")[:64],
        addresses=tuple(ipv4),
    )


def _local_networks() -> list[ipaddress.IPv4Network]:
    import ifaddr

    networks = []
    for adapter in ifaddr.get_adapters():
        for ip in adapter.ips:
            if isinstance(ip.ip, str):
                networks.append(
                    ipaddress.ip_network(f"{ip.ip}/{ip.network_prefix}", strict=False)
                )
    return networks


def rank_addresses(
    addresses: tuple[str, ...], networks: list[ipaddress.IPv4Network]
) -> list[str]:
    """Addresses on a subnet this computer shares first, keeping their order.

    A server also lists container bridges such as ``172.17.0.1``; from
    another computer that address is its own bridge, not the server.
    """
    def shared(address: str) -> bool:
        ip = ipaddress.ip_address(address)
        return any(ip in net for net in networks if not net.network_address.is_loopback)

    return sorted(addresses, key=lambda a: not shared(a))


async def _reachable(address: str, port: int, timeout: float = 0.7) -> bool:
    try:
        _, writer = await asyncio.wait_for(asyncio.open_connection(address, port), timeout)
    except (TimeoutError, OSError):
        return False
    writer.close()
    return True


async def choose_address(
    server: DiscoveredServer,
    networks: list[ipaddress.IPv4Network],
    reachable: Callable[[str, int], Any] = _reachable,
) -> DiscoveredServer | None:
    """The server with the first ranked address that accepts a connection."""
    for address in rank_addresses(server.addresses or (server.address,), networks):
        if await reachable(address, server.port):
            return DiscoveredServer(
                name=server.name,
                address=address,
                port=server.port,
                scheme=server.scheme,
                instance_id=server.instance_id,
                addresses=server.addresses,
            )
    return None


async def discover(timeout: float = 3.0) -> list[DiscoveredServer]:
    """Browse for *timeout* seconds; servers sorted by name, one per instance."""
    from zeroconf import ServiceStateChange
    from zeroconf.asyncio import AsyncServiceBrowser, AsyncServiceInfo, AsyncZeroconf

    names: set[str] = set()

    def on_change(zeroconf, service_type, name, state_change) -> None:
        if state_change is ServiceStateChange.Added:
            names.add(name)

    aiozc = AsyncZeroconf()
    browser = AsyncServiceBrowser(aiozc.zeroconf, [SERVICE_TYPE], handlers=[on_change])
    try:
        await asyncio.sleep(timeout)
        found: dict[str, DiscoveredServer] = {}
        for name in sorted(names):
            info = AsyncServiceInfo(SERVICE_TYPE, name)
            if not await info.async_request(aiozc.zeroconf, 1500):
                continue
            server = parse_service(info.properties or {}, info.parsed_addresses(), info.port)
            if server is not None:
                found.setdefault(server.instance_id or server.base_url, server)
        networks = _local_networks()
        chosen = [await choose_address(server, networks) for server in found.values()]
        return sorted((s for s in chosen if s), key=lambda s: (s.name, s.base_url))
    finally:
        await browser.async_cancel()
        await aiozc.async_close()
