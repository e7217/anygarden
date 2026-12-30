"""Pending machine pairing requests, kept in memory (#1081).

A request lives at most ``REQUEST_TTL_SECONDS``. The server runs one process
(the integrated node refuses more workers), so memory is enough and a restart
simply drops what was pending; the machine asks again.

Lifecycle: ``create`` (machine sends its key and a commitment) -> ``reveal``
(machine opens the commitment; both sides now know the code) -> an admin
``approve``s -> the machine ``collect``s its sealed token once and the
request is gone. #1083 — one approval is enough; the code stays on both
screens for anyone who wants to compare it. ``confirm`` is kept for machines
that still send it and only records that they did. The machine
itself is only created at collection, so an approved request nobody collects
leaves nothing behind.
"""

from __future__ import annotations

import secrets
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Literal

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

from anygarden.machine import pairing_crypto as pc

REQUEST_TTL_SECONDS = 5 * 60
MAX_PENDING_PER_IP = 2
MAX_PENDING_TOTAL = 20
MAX_CREATES_PER_IP_PER_MINUTE = 5
MAX_NAME_CHARS = 100

Status = Literal["awaiting_reveal", "pending", "approved"]


class PairingError(Exception):
    """Base error; ``code`` is the API error code."""

    code = "PAIRING_ERROR"


class PairingNotFound(PairingError):
    code = "PAIRING_REQUEST_NOT_FOUND"


class PairingLimitExceeded(PairingError):
    code = "PAIRING_LIMIT_EXCEEDED"


class PairingStateError(PairingError):
    code = "PAIRING_INVALID_STATE"


class PairingCodeAmbiguous(PairingError):
    code = "PAIRING_CODE_AMBIGUOUS"


@dataclass
class PairingRequest:
    id: str
    name: str
    hostname: str
    client_ip: str
    machine_public: bytes
    machine_commitment: bytes
    server_private: X25519PrivateKey = field(repr=False)
    server_public: bytes
    server_nonce: bytes
    created_at: float
    expires_at: float
    machine_nonce: bytes | None = None
    code: str | None = None
    machine_confirmed: bool = False
    approved_by: str | None = None

    @property
    def status(self) -> Status:
        if self.code is None:
            return "awaiting_reveal"
        if self.approved_by:
            return "approved"
        return "pending"

    def session_key(self) -> bytes:
        return pc.session_key(
            self.server_private,
            self.machine_public,
            self.id,
            self.machine_public,
            self.server_public,
        )


class PairingService:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._requests: dict[str, PairingRequest] = {}
        self._creates: dict[str, deque[float]] = {}

    # ── machine side ────────────────────────────────────────────────

    def create(
        self,
        *,
        name: str,
        hostname: str,
        client_ip: str,
        machine_public: bytes,
        machine_commitment: bytes,
    ) -> PairingRequest:
        self._sweep()
        now = self._clock()
        recent = self._creates.setdefault(client_ip, deque())
        while recent and recent[0] <= now - 60:
            recent.popleft()
        if len(recent) >= MAX_CREATES_PER_IP_PER_MINUTE:
            raise PairingLimitExceeded("Too many pairing requests from this address")
        if sum(r.client_ip == client_ip for r in self._requests.values()) >= MAX_PENDING_PER_IP:
            raise PairingLimitExceeded("This address already has pairing requests waiting")
        if len(self._requests) >= MAX_PENDING_TOTAL:
            raise PairingLimitExceeded("Too many pairing requests are waiting")
        recent.append(now)
        private, public = pc.new_keypair()
        request = PairingRequest(
            # Hex, so an ID never starts with "-" and reads as a CLI option.
            id=secrets.token_hex(16),
            name=name.strip()[:MAX_NAME_CHARS] or hostname[:MAX_NAME_CHARS] or "machine",
            hostname=hostname.strip()[:MAX_NAME_CHARS],
            client_ip=client_ip,
            machine_public=machine_public,
            machine_commitment=machine_commitment,
            server_private=private,
            server_public=public,
            server_nonce=pc.new_nonce(),
            created_at=now,
            expires_at=now + REQUEST_TTL_SECONDS,
        )
        self._requests[request.id] = request
        return request

    def reveal(self, request_id: str, machine_nonce: bytes) -> PairingRequest:
        request = self.get(request_id)
        if request.code is not None:
            raise PairingStateError("The nonce was already revealed")
        if not pc.verify_commitment(
            request.machine_commitment, request.machine_public, machine_nonce
        ):
            # A mismatch is either a bug or an attack: never let it be retried.
            del self._requests[request_id]
            raise PairingStateError("The revealed nonce does not match the commitment")
        request.machine_nonce = machine_nonce
        request.code = pc.short_code(
            request.machine_public,
            request.server_public,
            machine_nonce,
            request.server_nonce,
        )
        return request

    def confirm(self, request_id: str) -> PairingRequest:
        request = self._revealed(request_id)
        request.machine_confirmed = True
        return request

    def cancel(self, request_id: str) -> None:
        self._sweep()
        self._requests.pop(request_id, None)

    def take_approved(self, request_id: str) -> PairingRequest | None:
        """Remove and return the request once an admin approved it, else ``None``."""
        request = self.get(request_id)
        if request.status != "approved":
            return None
        del self._requests[request_id]
        return request

    # ── admin side ──────────────────────────────────────────────────

    def pending(self) -> list[PairingRequest]:
        self._sweep()
        return sorted(
            (r for r in self._requests.values() if r.code is not None),
            key=lambda r: r.created_at,
        )

    def approve(self, request_id: str, approver_id: str) -> PairingRequest:
        request = self._revealed(request_id)
        request.approved_by = approver_id
        return request

    def reject(self, request_id: str) -> None:
        self._revealed(request_id)
        del self._requests[request_id]

    def find_by_code(self, code: str) -> PairingRequest:
        digits = "".join(ch for ch in code if ch.isdigit())
        matches = [r for r in self.pending() if r.code == digits]
        if not matches:
            raise PairingNotFound("No waiting request shows this code")
        if len(matches) > 1:
            raise PairingCodeAmbiguous("Several requests show this code; use the request ID")
        return matches[0]

    def seconds_left(self, request: PairingRequest) -> int:
        return max(0, int(request.expires_at - self._clock()))

    # ── internals ───────────────────────────────────────────────────

    def get(self, request_id: str) -> PairingRequest:
        self._sweep()
        request = self._requests.get(request_id)
        if request is None:
            raise PairingNotFound("Pairing request not found or expired")
        return request

    def _revealed(self, request_id: str) -> PairingRequest:
        request = self.get(request_id)
        if request.code is None:
            raise PairingStateError("The machine has not finished the handshake")
        return request

    def _sweep(self) -> None:
        now = self._clock()
        for request_id in [k for k, r in self._requests.items() if r.expires_at <= now]:
            del self._requests[request_id]
