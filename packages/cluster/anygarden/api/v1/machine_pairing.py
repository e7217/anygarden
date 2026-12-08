"""LAN machine pairing — ``/api/v1/machine-pairing`` (#1081).

Two audiences share the prefix:

* ``/requests…`` — called by a machine that has no credentials yet, so no
  authentication. Answers 404 unless an admin turned pairing on, and every
  call is bounded by the service's per-address limits.
* everything else — admins (browser session or an ``admin``-scope API key)
  list, approve and reject requests and turn pairing on or off.

The machine row and its token are created only when the machine collects an
approved request, and the token leaves the server sealed with the key both
sides agreed on.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.api.v1.errors import make_api_error
from anygarden.api.v1.machines import create_machine_with_token
from anygarden.auth.dependencies import Identity
from anygarden.dependencies import get_db, get_infra_admin_identity
from anygarden.machine import pairing_crypto as pc
from anygarden.machine_pairing.advertiser import get_advertiser, sync_advertising
from anygarden.machine_pairing.service import (
    PairingCodeAmbiguous,
    PairingError,
    PairingLimitExceeded,
    PairingNotFound,
    PairingRequest,
    PairingService,
)
from anygarden.machine_pairing.settings import (
    default_enabled,
    pairing_enabled,
    set_pairing_enabled,
)

router = APIRouter(prefix="/api/v1/machine-pairing", tags=["machine-pairing"])


def get_pairing_service(request: Request) -> PairingService:
    service = getattr(request.app.state, "machine_pairing", None)
    if service is None:
        service = request.app.state.machine_pairing = PairingService()
    return service


def _error(exc: PairingError):
    message = str(exc)
    if isinstance(exc, PairingNotFound):
        return make_api_error(code="PAIRING_REQUEST_NOT_FOUND", message=message, status_code=404)
    if isinstance(exc, PairingLimitExceeded):
        return make_api_error(code="PAIRING_LIMIT_EXCEEDED", message=message, status_code=429)
    if isinstance(exc, PairingCodeAmbiguous):
        return make_api_error(code="PAIRING_CODE_AMBIGUOUS", message=message, status_code=409)
    return make_api_error(code="PAIRING_INVALID_STATE", message=message, status_code=409)


def _bad_value(exc: pc.PairingCryptoError):
    return make_api_error(code="PAIRING_INVALID_VALUE", message=str(exc), status_code=422)


def _default(request: Request) -> bool:
    return default_enabled(request.app.state.config)


async def require_pairing_enabled(request: Request, db: AsyncSession = Depends(get_db)) -> None:
    if not await pairing_enabled(db, _default(request)):
        raise make_api_error(
            code="PAIRING_DISABLED",
            message="This server does not accept pairing requests",
            status_code=404,
        )


# ── machine side (no credentials yet) ────────────────────────────────


class PairingCreate(BaseModel):
    protocol: int = pc.PROTOCOL_VERSION
    name: str = Field("", max_length=200)
    hostname: str = Field("", max_length=200)
    machine_public: str = Field(max_length=100)
    commitment: str = Field(max_length=100)


class PairingCreated(BaseModel):
    request_id: str
    server_public: str
    server_nonce: str
    server_name: str
    expires_in: int


class PairingReveal(BaseModel):
    machine_nonce: str = Field(max_length=100)


class PairingState(BaseModel):
    status: str
    machine_id: str | None = None
    sealed_token: str | None = None
    expires_in: int = 0


@router.post(
    "/requests",
    status_code=status.HTTP_201_CREATED,
    response_model=PairingCreated,
    dependencies=[Depends(require_pairing_enabled)],
)
async def create_request(
    body: PairingCreate,
    request: Request,
    service: PairingService = Depends(get_pairing_service),
):
    if body.protocol != pc.PROTOCOL_VERSION:
        raise make_api_error(
            code="PAIRING_PROTOCOL_UNSUPPORTED",
            message=f"Unsupported pairing protocol {body.protocol}",
            status_code=400,
        )
    try:
        machine_public = pc.decode(body.machine_public, pc.KEY_BYTES)
        commitment = pc.decode(body.commitment, 32)
    except pc.PairingCryptoError as exc:
        raise _bad_value(exc) from exc
    try:
        created = service.create(
            name=body.name,
            hostname=body.hostname,
            client_ip=request.client.host if request.client else "unknown",
            machine_public=machine_public,
            machine_commitment=commitment,
        )
    except PairingError as exc:
        raise _error(exc) from exc
    return PairingCreated(
        request_id=created.id,
        server_public=pc.encode(created.server_public),
        server_nonce=pc.encode(created.server_nonce),
        server_name=get_advertiser(request.app).name,
        expires_in=service.seconds_left(created),
    )


@router.post(
    "/requests/{request_id}/reveal",
    response_model=PairingState,
    dependencies=[Depends(require_pairing_enabled)],
)
async def reveal_request(
    request_id: str,
    body: PairingReveal,
    service: PairingService = Depends(get_pairing_service),
):
    try:
        nonce = pc.decode(body.machine_nonce, pc.NONCE_BYTES)
    except pc.PairingCryptoError as exc:
        raise _bad_value(exc) from exc
    try:
        revealed = service.reveal(request_id, nonce)
    except PairingError as exc:
        raise _error(exc) from exc
    return PairingState(status=revealed.status, expires_in=service.seconds_left(revealed))


@router.post(
    "/requests/{request_id}/confirm",
    response_model=PairingState,
    dependencies=[Depends(require_pairing_enabled)],
)
async def confirm_request(
    request_id: str, service: PairingService = Depends(get_pairing_service)
):
    try:
        confirmed = service.confirm(request_id)
    except PairingError as exc:
        raise _error(exc) from exc
    return PairingState(status=confirmed.status, expires_in=service.seconds_left(confirmed))


@router.get(
    "/requests/{request_id}",
    response_model=PairingState,
    dependencies=[Depends(require_pairing_enabled)],
)
async def poll_request(
    request_id: str,
    service: PairingService = Depends(get_pairing_service),
    db: AsyncSession = Depends(get_db),
):
    try:
        taken = service.take_approved(request_id)
        if taken is None:
            waiting = service.get(request_id)
            return PairingState(status=waiting.status, expires_in=service.seconds_left(waiting))
    except PairingError as exc:
        raise _error(exc) from exc
    machine, token = await create_machine_with_token(
        db, owner_user_id=taken.approved_by or "", name=taken.name
    )
    return PairingState(
        status="approved",
        machine_id=machine.id,
        sealed_token=pc.seal(taken.session_key(), token, aad=taken.id),
    )


@router.delete(
    "/requests/{request_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_pairing_enabled)],
)
async def cancel_request(
    request_id: str, service: PairingService = Depends(get_pairing_service)
):
    service.cancel(request_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ── admin side ───────────────────────────────────────────────────────


class PendingRequestOut(BaseModel):
    id: str
    name: str
    hostname: str
    client_ip: str
    code: str
    machine_confirmed: bool
    approved: bool
    expires_in: int


class ApproveByCode(BaseModel):
    code: str = Field(max_length=20)


class PairingSettingsIn(BaseModel):
    enabled: bool


class PairingSettingsOut(BaseModel):
    enabled: bool
    advertising: bool
    addresses: list[str]
    port: int
    server_name: str


def _pending_out(service: PairingService, r: PairingRequest) -> PendingRequestOut:
    return PendingRequestOut(
        id=r.id,
        name=r.name,
        hostname=r.hostname,
        client_ip=r.client_ip,
        code=r.code or "",
        machine_confirmed=r.machine_confirmed,
        approved=r.approved_by is not None,
        expires_in=service.seconds_left(r),
    )


@router.get("/pending", response_model=list[PendingRequestOut])
async def list_pending(
    _: Identity = Depends(get_infra_admin_identity),
    service: PairingService = Depends(get_pairing_service),
):
    return [_pending_out(service, r) for r in service.pending()]


@router.post("/pending/{request_id}/approve", response_model=PendingRequestOut)
async def approve_request(
    request_id: str,
    identity: Identity = Depends(get_infra_admin_identity),
    service: PairingService = Depends(get_pairing_service),
):
    try:
        approved = service.approve(request_id, identity.id)
    except PairingError as exc:
        raise _error(exc) from exc
    return _pending_out(service, approved)


@router.post("/approve-by-code", response_model=PendingRequestOut)
async def approve_by_code(
    body: ApproveByCode,
    identity: Identity = Depends(get_infra_admin_identity),
    service: PairingService = Depends(get_pairing_service),
):
    try:
        approved = service.approve(service.find_by_code(body.code).id, identity.id)
    except PairingError as exc:
        raise _error(exc) from exc
    return _pending_out(service, approved)


@router.post("/pending/{request_id}/reject", status_code=status.HTTP_204_NO_CONTENT)
async def reject_request(
    request_id: str,
    _: Identity = Depends(get_infra_admin_identity),
    service: PairingService = Depends(get_pairing_service),
):
    try:
        service.reject(request_id)
    except PairingError as exc:
        raise _error(exc) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _settings_out(request: Request, enabled: bool) -> PairingSettingsOut:
    advertiser = get_advertiser(request.app)
    return PairingSettingsOut(
        enabled=enabled,
        advertising=advertiser.active,
        addresses=advertiser.addresses(),
        port=advertiser.port,
        server_name=advertiser.name,
    )


@router.get("/settings", response_model=PairingSettingsOut)
async def read_settings(
    request: Request,
    _: Identity = Depends(get_infra_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    return await _settings_out(request, await pairing_enabled(db, _default(request)))


@router.put("/settings", response_model=PairingSettingsOut)
async def write_settings(
    body: PairingSettingsIn,
    request: Request,
    _: Identity = Depends(get_infra_admin_identity),
    db: AsyncSession = Depends(get_db),
    service: PairingService = Depends(get_pairing_service),
):
    await set_pairing_enabled(db, body.enabled)
    await db.commit()
    if not body.enabled:
        for pending in service.pending():
            service.cancel(pending.id)
    await sync_advertising(request.app, body.enabled)
    return await _settings_out(request, body.enabled)
