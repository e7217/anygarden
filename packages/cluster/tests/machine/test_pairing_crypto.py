"""LAN pairing key agreement, commitment and short code (#1081)."""

from __future__ import annotations

import pytest

from anygarden.machine import pairing_crypto as pc


def _handshake():
    m_priv, m_pub = pc.new_keypair()
    s_priv, s_pub = pc.new_keypair()
    m_nonce, s_nonce = pc.new_nonce(), pc.new_nonce()
    return m_priv, m_pub, s_priv, s_pub, m_nonce, s_nonce


@pytest.mark.req("NODE-20")
def test_both_sides_compute_the_same_code_and_key():
    m_priv, m_pub, s_priv, s_pub, m_nonce, s_nonce = _handshake()
    code_m = pc.short_code(m_pub, s_pub, m_nonce, s_nonce)
    code_s = pc.short_code(m_pub, s_pub, m_nonce, s_nonce)
    assert code_m == code_s
    assert len(code_m) == 6 and code_m.isdigit()
    k_m = pc.session_key(m_priv, s_pub, "req1", m_pub, s_pub)
    k_s = pc.session_key(s_priv, m_pub, "req1", m_pub, s_pub)
    assert k_m == k_s and len(k_m) == 32


@pytest.mark.req("NODE-20")
def test_swapping_a_key_or_nonce_changes_the_code():
    _, m_pub, _, s_pub, m_nonce, s_nonce = _handshake()
    _, other_pub = pc.new_keypair()
    base = pc.short_code(m_pub, s_pub, m_nonce, s_nonce)
    assert pc.short_code(m_pub, other_pub, m_nonce, s_nonce) != base
    assert pc.short_code(other_pub, s_pub, m_nonce, s_nonce) != base
    assert pc.short_code(m_pub, s_pub, pc.new_nonce(), s_nonce) != base
    assert pc.short_code(m_pub, s_pub, m_nonce, pc.new_nonce()) != base


@pytest.mark.req("NODE-20")
def test_commitment_binds_key_and_nonce():
    _, m_pub, _, _, m_nonce, _ = _handshake()
    commit = pc.commitment(m_pub, m_nonce)
    assert pc.verify_commitment(commit, m_pub, m_nonce)
    assert not pc.verify_commitment(commit, m_pub, pc.new_nonce())
    _, other_pub = pc.new_keypair()
    assert not pc.verify_commitment(commit, other_pub, m_nonce)


def test_sealed_token_opens_only_with_the_same_key_and_request():
    m_priv, m_pub, s_priv, s_pub, _, _ = _handshake()
    key = pc.session_key(s_priv, m_pub, "req1", m_pub, s_pub)
    sealed = pc.seal(key, "mch_secret_token", aad="req1")
    assert "mch_secret_token" not in sealed
    assert pc.open_sealed(key, sealed, aad="req1") == "mch_secret_token"
    with pytest.raises(pc.PairingCryptoError):
        pc.open_sealed(key, sealed, aad="req2")
    _, attacker_pub = pc.new_keypair()
    wrong = pc.session_key(m_priv, attacker_pub, "req1", m_pub, s_pub)
    with pytest.raises(pc.PairingCryptoError):
        pc.open_sealed(wrong, sealed, aad="req1")


def test_wire_encoding_round_trips_and_rejects_bad_input():
    _, pub = pc.new_keypair()
    assert pc.decode(pc.encode(pub), 32) == pub
    with pytest.raises(pc.PairingCryptoError):
        pc.decode("not base64!!", 32)
    with pytest.raises(pc.PairingCryptoError):
        pc.decode(pc.encode(b"short"), 32)


def test_format_code_groups_digits():
    assert pc.format_code("482913") == "482 913"
