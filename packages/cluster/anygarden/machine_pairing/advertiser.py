"""Advertise this server on the LAN over mDNS while pairing is on (#1081).

The record carries only what a machine needs to dial and to tell servers
apart: protocol version, an instance ID, a display name and the scheme. No
agents, engines or accounts. A loopback-bound server is unreachable from
other hosts, so it never advertises.
"""

from __future__ import annotations

import hashlib
import ipaddress
import socket
from collections.abc import Callable
from typing import Any

import structlog

from anygarden.machine.discovery import SERVICE_TYPE, SUPPORTED_VERSION

_ANY_HOSTS = frozenset({"0.0.0.0", "::", ""})

log = structlog.get_logger("machine_pairing.advertiser")


def server_display_name() -> str:
    return socket.gethostname().split(".")[0] or "anygarden"


def instance_id(name: str, port: int) -> str:
    return hashlib.sha256(f"{name}:{port}".encode()).hexdigest()[:16]


def _interface_ipv4s() -> list[str]:
    import ifaddr

    found: list[str] = []
    for adapter in ifaddr.get_adapters():
        for ip in adapter.ips:
            if isinstance(ip.ip, str):
                found.append(ip.ip)
    return found


def advertise_addresses(
    bind_host: str, interface_ips: Callable[[], list[str]] = _interface_ipv4s
) -> list[str]:
    """IPv4 addresses other hosts can dial, or ``[]`` when bound to loopback."""
    candidates = interface_ips() if bind_host in _ANY_HOSTS else [bind_host]
    usable: list[str] = []
    for value in candidates:
        try:
            ip = ipaddress.ip_address(value)
        except ValueError:
            continue
        if ip.version == 4 and not (ip.is_loopback or ip.is_link_local or ip.is_unspecified):
            usable.append(str(ip))
    return sorted(set(usable))


class Advertiser:
    def __init__(
        self,
        *,
        bind_host: str,
        port: int,
        name: str | None = None,
        zeroconf_factory: Callable[[], Any] | None = None,
        interface_ips: Callable[[], list[str]] = _interface_ipv4s,
    ) -> None:
        self.bind_host = bind_host
        self.port = port
        self.name = name or server_display_name()
        self._zeroconf_factory = zeroconf_factory
        self._interface_ips = interface_ips
        self._zeroconf: Any = None
        self._info: Any = None

    @property
    def active(self) -> bool:
        return self._info is not None

    def addresses(self) -> list[str]:
        return advertise_addresses(self.bind_host, self._interface_ips)

    async def start(self) -> bool:
        if self.active:
            return True
        addresses = self.addresses()
        if not addresses:
            log.info("machine_pairing.advertise_skipped", reason="loopback_bind", host=self.bind_host)
            return False
        from zeroconf.asyncio import AsyncServiceInfo, AsyncZeroconf

        label = "".join(ch if ch.isalnum() or ch == "-" else "-" for ch in self.name)[:50]
        info = AsyncServiceInfo(
            SERVICE_TYPE,
            f"{label}-{self.port}.{SERVICE_TYPE}",
            addresses=[socket.inet_aton(a) for a in addresses],
            port=self.port,
            properties={
                "v": SUPPORTED_VERSION,
                "id": instance_id(self.name, self.port),
                "name": self.name,
                "scheme": "http",
            },
            server=f"{label}-{self.port}.local.",
        )
        zc = self._zeroconf_factory() if self._zeroconf_factory else AsyncZeroconf()
        try:
            await zc.async_register_service(info, allow_name_change=True)
        except Exception:
            await zc.async_close()
            log.warning("machine_pairing.advertise_failed", exc_info=True)
            return False
        self._zeroconf, self._info = zc, info
        log.info("machine_pairing.advertising", addresses=addresses, port=self.port)
        return True

    async def stop(self) -> None:
        zc, info = self._zeroconf, self._info
        self._zeroconf = self._info = None
        if zc is None:
            return
        try:
            await zc.async_unregister_service(info)
        finally:
            await zc.async_close()


def get_advertiser(app: Any) -> Advertiser:
    advertiser = getattr(app.state, "machine_pairing_advertiser", None)
    if advertiser is None:
        config = app.state.config
        advertiser = app.state.machine_pairing_advertiser = Advertiser(
            bind_host=config.host, port=config.port
        )
    return advertiser


async def sync_advertising(app: Any, enabled: bool) -> bool:
    """Start or stop advertising to match *enabled*; return whether it is on."""
    advertiser = get_advertiser(app)
    if enabled:
        return await advertiser.start()
    await advertiser.stop()
    return False
