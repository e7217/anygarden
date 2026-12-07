"""In-memory pairing request lifecycle (#1081)."""

from __future__ import annotations

import pytest

from anygarden.machine import pairing_crypto as pc
from anygarden.machine_pairing import service as svc


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def _create(service, ip="10.0.0.5", name="gpu-box"):
    _, pub = pc.new_keypair()
    nonce = pc.new_nonce()
    request = service.create(
        name=name,
        hostname="gpu-box.local",
        client_ip=ip,
        machine_public=pub,
        machine_commitment=pc.commitment(pub, nonce),
    )
    return request, nonce


def _revealed(service, **kwargs):
    request, nonce = _create(service, **kwargs)
    service.reveal(request.id, nonce)
    return request


def test_reveal_produces_the_code_the_machine_computes():
    service = svc.PairingService()
    request, nonce = _create(service)
    service.reveal(request.id, nonce)
    assert request.code == pc.short_code(
        request.machine_public, request.server_public, nonce, request.server_nonce
    )


@pytest.mark.req("NODE-20")
def test_a_reveal_that_breaks_the_commitment_drops_the_request():
    service = svc.PairingService()
    request, _ = _create(service)
    with pytest.raises(svc.PairingStateError):
        service.reveal(request.id, pc.new_nonce())
    with pytest.raises(svc.PairingNotFound):
        service.get(request.id)


def test_unrevealed_requests_are_hidden_and_cannot_be_approved():
    service = svc.PairingService()
    request, _ = _create(service)
    assert service.pending() == []
    with pytest.raises(svc.PairingStateError):
        service.approve(request.id, "admin")


@pytest.mark.req("NODE-23")
@pytest.mark.parametrize("order", ["approve_first", "confirm_first"])
def test_only_both_sides_together_release_the_request(order):
    service = svc.PairingService()
    request = _revealed(service)
    first, second = (
        (lambda: service.approve(request.id, "admin"), lambda: service.confirm(request.id))
        if order == "approve_first"
        else (lambda: service.confirm(request.id), lambda: service.approve(request.id, "admin"))
    )
    first()
    assert service.take_approved(request.id) is None
    second()
    taken = service.take_approved(request.id)
    assert taken is request and taken.approved_by == "admin"
    with pytest.raises(svc.PairingNotFound):
        service.take_approved(request.id)


@pytest.mark.req("NODE-23")
def test_machine_cancel_after_approval_leaves_nothing():
    service = svc.PairingService()
    request = _revealed(service)
    service.approve(request.id, "admin")
    service.cancel(request.id)
    assert service.pending() == []
    with pytest.raises(svc.PairingNotFound):
        service.take_approved(request.id)


def test_requests_expire():
    clock = Clock()
    service = svc.PairingService(clock=clock)
    request = _revealed(service)
    assert service.seconds_left(request) == svc.REQUEST_TTL_SECONDS
    clock.now += svc.REQUEST_TTL_SECONDS
    assert service.pending() == []
    with pytest.raises(svc.PairingNotFound):
        service.confirm(request.id)


def test_limits_per_address_and_rate():
    clock = Clock()
    service = svc.PairingService(clock=clock)
    for _ in range(svc.MAX_PENDING_PER_IP):
        _create(service)
    with pytest.raises(svc.PairingLimitExceeded):
        _create(service)
    _create(service, ip="10.0.0.6")  # another address is unaffected

    rate = svc.PairingService(clock=clock)
    for _ in range(svc.MAX_CREATES_PER_IP_PER_MINUTE):
        request, _ = _create(rate, ip="10.0.0.9")
        rate.cancel(request.id)
    with pytest.raises(svc.PairingLimitExceeded):
        _create(rate, ip="10.0.0.9")
    clock.now += 61
    _create(rate, ip="10.0.0.9")


def test_total_cap():
    service = svc.PairingService()
    for i in range(svc.MAX_PENDING_TOTAL):
        _create(service, ip=f"10.0.1.{i}")
    with pytest.raises(svc.PairingLimitExceeded):
        _create(service, ip="10.0.2.1")


@pytest.mark.req("NODE-24")
def test_find_by_code_accepts_spaces_and_rejects_unknown():
    service = svc.PairingService()
    request = _revealed(service)
    assert service.find_by_code(pc.format_code(request.code)) is request
    with pytest.raises(svc.PairingNotFound):
        service.find_by_code("000000" if request.code != "000000" else "111111")


def test_find_by_code_reports_ambiguity():
    service = svc.PairingService()
    a = _revealed(service, ip="10.0.0.1")
    b = _revealed(service, ip="10.0.0.2")
    b.code = a.code
    with pytest.raises(svc.PairingCodeAmbiguous):
        service.find_by_code(a.code)


def test_long_names_are_trimmed_and_empty_falls_back_to_hostname():
    service = svc.PairingService()
    request, _ = _create(service, name="x" * 500)
    assert len(request.name) == svc.MAX_NAME_CHARS
    blank, _ = _create(service, ip="10.0.0.7", name="  ")
    assert blank.name == "gpu-box.local"
