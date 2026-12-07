"""Key agreement, commitment and short confirmation code for LAN pairing (#1081).

Shared by the server and a machine. The order is Bluetooth numeric
comparison's: the machine commits to its nonce before it sees the server's,
and reveals it only after. A man in the middle therefore cannot choose keys
that make both screens show the same six digits, except by a one in a
million guess per attempt. Both people compare the code; the machine token
then travels sealed with the agreed key.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey,
    X25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

PROTOCOL_VERSION = 1
KEY_BYTES = 32
NONCE_BYTES = 32
CODE_DIGITS = 6

_COMMIT_LABEL = b"anygarden-pair-commit-v1\x00"
_CODE_LABEL = b"anygarden-pair-code-v1\x00"
_KEY_LABEL = b"anygarden-pair-key-v1\x00"


class PairingCryptoError(ValueError):
    """A malformed value, failed commitment or a sealed value that will not open."""


def new_keypair() -> tuple[X25519PrivateKey, bytes]:
    private = X25519PrivateKey.generate()
    public = private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    return private, public


def new_nonce() -> bytes:
    return os.urandom(NONCE_BYTES)


def commitment(public: bytes, nonce: bytes) -> bytes:
    return hashlib.sha256(_COMMIT_LABEL + public + nonce).digest()


def verify_commitment(commit: bytes, public: bytes, nonce: bytes) -> bool:
    return hmac.compare_digest(commit, commitment(public, nonce))


def short_code(
    machine_public: bytes, server_public: bytes, machine_nonce: bytes, server_nonce: bytes
) -> str:
    digest = hashlib.sha256(
        _CODE_LABEL + machine_public + server_public + machine_nonce + server_nonce
    ).digest()
    return f"{int.from_bytes(digest[:4], 'big') % 10**CODE_DIGITS:0{CODE_DIGITS}d}"


def format_code(code: str) -> str:
    """``482913`` -> ``482 913`` for display."""
    return f"{code[:3]} {code[3:]}"


def session_key(
    private: X25519PrivateKey,
    peer_public: bytes,
    request_id: str,
    machine_public: bytes,
    server_public: bytes,
) -> bytes:
    try:
        shared = private.exchange(X25519PublicKey.from_public_bytes(peer_public))
    except ValueError as exc:
        raise PairingCryptoError("Invalid public key") from exc
    return HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=None,
        info=_KEY_LABEL + request_id.encode() + machine_public + server_public,
    ).derive(shared)


def seal(key: bytes, plaintext: str, aad: str) -> str:
    nonce = os.urandom(12)
    return encode(nonce + AESGCM(key).encrypt(nonce, plaintext.encode(), aad.encode()))


def open_sealed(key: bytes, sealed: str, aad: str) -> str:
    raw = decode(sealed)
    if len(raw) < 12 + 16:
        raise PairingCryptoError("Sealed value is too short")
    try:
        return AESGCM(key).decrypt(raw[:12], raw[12:], aad.encode()).decode()
    except (InvalidTag, UnicodeDecodeError) as exc:
        raise PairingCryptoError("Sealed value does not open with this key") from exc


def encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode(text: str, length: int | None = None) -> bytes:
    if not isinstance(text, str) or len(text) > 4096:
        raise PairingCryptoError("Invalid encoded value")
    try:
        raw = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (binascii.Error, ValueError) as exc:
        raise PairingCryptoError("Invalid encoded value") from exc
    if length is not None and len(raw) != length:
        raise PairingCryptoError("Encoded value has the wrong length")
    return raw
