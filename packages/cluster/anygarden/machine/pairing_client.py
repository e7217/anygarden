"""Machine side of LAN pairing (#1081).

``begin`` sends this machine's public key and a commitment to its nonce,
receives the server's key and nonce, then reveals the nonce; both sides now
show the same six-digit code. An admin approves on the server and ``poll``
returns the machine ID and the token, opened with the agreed key. #1083 —
the machine no longer asks its user to confirm; ``run_pairing`` sends the
confirmation itself for servers that still wait for it.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import httpx

from anygarden.machine import pairing_crypto as pc
from anygarden.machine.config import MachineConfig, MachinePaths, save_connection
from anygarden.machine.link_code import check_machine_token, machine_ws_url

PAIRING_PATH = "/api/v1/machine-pairing/requests"


class PairingClientError(Exception):
    """Pairing cannot continue; the message is shown to the person as is."""


@dataclass(frozen=True)
class PairingResult:
    machine_id: str
    token: str
    server_name: str


_MESSAGES = {
    "PAIRING_DISABLED": "This server does not accept pairing requests. An admin can turn it on under Admin > Machines, or with `anygarden pairing enable`.",
    "PAIRING_LIMIT_EXCEEDED": "This server has too many pairing requests waiting. Try again in a minute.",
    "PAIRING_PROTOCOL_UNSUPPORTED": "This server uses a different pairing version. Update anygarden on both sides.",
}


def _fail(response: httpx.Response) -> PairingClientError:
    try:
        body = response.json()
    except ValueError:
        body = {}
    code = body.get("code") if isinstance(body, dict) else None
    if code in _MESSAGES:
        return PairingClientError(_MESSAGES[code])
    if code == "PAIRING_REQUEST_NOT_FOUND" or response.status_code == 404:
        return PairingClientError(
            "The request was rejected, cancelled or expired. Run the command again to retry."
        )
    message = body.get("message") if isinstance(body, dict) else None
    return PairingClientError(
        f"The server refused the pairing request ({response.status_code}): {message or response.text[:200]}"
    )


class PairingSession:
    def __init__(self, http: httpx.AsyncClient, base_url: str) -> None:
        self._http = http
        self.base_url = base_url.rstrip("/")
        self._private, self._public = pc.new_keypair()
        self._nonce = pc.new_nonce()
        self.request_id: str | None = None
        self.server_name = ""
        self.code = ""
        self._server_public = b""

    def _url(self, suffix: str = "") -> str:
        return f"{self.base_url}{PAIRING_PATH}{suffix}"

    async def _call(self, method: str, suffix: str = "", **kwargs) -> httpx.Response:
        try:
            return await self._http.request(method, self._url(suffix), **kwargs)
        except httpx.HTTPError as exc:
            raise PairingClientError(f"Could not reach {self.base_url}: {exc}") from exc

    async def begin(self, *, name: str, hostname: str) -> str:
        """Run the handshake and return the six-digit code to compare."""
        resp = await self._call(
            "POST",
            json={
                "protocol": pc.PROTOCOL_VERSION,
                "name": name,
                "hostname": hostname,
                "machine_public": pc.encode(self._public),
                "commitment": pc.encode(pc.commitment(self._public, self._nonce)),
            },
        )
        if resp.status_code != 201:
            raise _fail(resp)
        body = resp.json()
        try:
            self._server_public = pc.decode(body["server_public"], pc.KEY_BYTES)
            server_nonce = pc.decode(body["server_nonce"], pc.NONCE_BYTES)
            self.request_id = str(body["request_id"])
        except (KeyError, pc.PairingCryptoError) as exc:
            raise PairingClientError("The server sent an invalid pairing reply") from exc
        self.server_name = str(body.get("server_name") or "")
        # Reveal only now, after the server committed to its key and nonce.
        resp = await self._call(
            "POST",
            f"/{self.request_id}/reveal",
            json={"machine_nonce": pc.encode(self._nonce)},
        )
        if resp.status_code != 200:
            raise _fail(resp)
        self.code = pc.short_code(self._public, self._server_public, self._nonce, server_nonce)
        return self.code

    async def confirm(self) -> None:
        resp = await self._call("POST", f"/{self.request_id}/confirm")
        if resp.status_code != 200:
            raise _fail(resp)

    async def cancel(self) -> None:
        if self.request_id is None:
            return
        try:
            await self._http.delete(self._url(f"/{self.request_id}"))
        except httpx.HTTPError:
            pass  # Expiry removes it anyway.

    async def poll(self) -> PairingResult | None:
        """Return the result once both sides agreed; ``None`` while waiting."""
        resp = await self._call("GET", f"/{self.request_id}")
        if resp.status_code != 200:
            raise _fail(resp)
        body = resp.json()
        if body.get("status") != "approved" or self.request_id is None:
            return None
        key = pc.session_key(
            self._private, self._server_public, self.request_id, self._public, self._server_public
        )
        try:
            token = check_machine_token(
                pc.open_sealed(key, str(body.get("sealed_token") or ""), aad=self.request_id)
            )
        except (pc.PairingCryptoError, ValueError) as exc:
            raise PairingClientError(
                "The token from the server did not open with the agreed key. Do not trust this server."
            ) from exc
        return PairingResult(
            machine_id=str(body["machine_id"]), token=token, server_name=self.server_name
        )


async def run_pairing(
    base_url: str,
    *,
    name: str,
    hostname: str,
    on_code: Callable[[PairingSession], None],
    poll_seconds: float = 2.0,
    http: httpx.AsyncClient | None = None,
) -> PairingResult:
    """Ask *base_url* to pair and wait for an admin; cancel on any exit but success.

    ``on_code`` runs once the code is known, to show it to the person.
    """
    client = http or httpx.AsyncClient(timeout=10)
    try:
        session = PairingSession(client, base_url)
        await session.begin(name=name, hostname=hostname)
        try:
            await session.confirm()
            on_code(session)
            while True:
                result = await session.poll()
                if result is not None:
                    return result
                await asyncio.sleep(poll_seconds)
        except BaseException:
            await session.cancel()
            raise
    finally:
        if http is None:
            await client.aclose()


def save_paired_connection(
    result: PairingResult, base_url: str, name: str, paths: MachinePaths
) -> Path:
    """Store the paired connection like ``anygarden machine connect`` does."""
    config = MachineConfig(
        machine_id=result.machine_id,
        name=name or result.machine_id,
        server_url=machine_ws_url(base_url, result.machine_id),
    )
    save_connection(config, result.token, paths)
    return paths.config
