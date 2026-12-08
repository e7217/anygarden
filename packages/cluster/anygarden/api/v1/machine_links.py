"""Admin API: this node also serves other servers as one of their machines (#848).

Only an integrated node (``anygarden start``) has machine links. The code
carries a machine token, so it is parsed by hand and never echoed back.
"""

from __future__ import annotations

import json
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request

from anygarden.auth.dependencies import Identity
from anygarden.dependencies import get_admin_identity

router = APIRouter(prefix="/api/v1/machine-links", tags=["machine-links"])

_MAX_BODY = 8192


def _fail(code: str, message: str, status: int) -> HTTPException:
    return HTTPException(status, detail={"code": code, "message": message})


def _manager(request: Request):
    manager = getattr(request.app.state, "machine_links", None)
    if manager is None:
        raise _fail(
            "MACHINE_LINKS_UNAVAILABLE",
            "Only a node started with `anygarden start` can serve other servers.",
            404,
        )
    return manager


async def _code(request: Request) -> str:
    raw = await request.body()
    if len(raw) > _MAX_BODY:
        raise _fail("MACHINE_LINK_CODE_INVALID", "The code is too long.", 422)
    try:
        body = json.loads(raw)
        code = body["code"]
        if not isinstance(code, str):
            raise TypeError
        return code
    except (ValueError, TypeError, KeyError):
        raise _fail(
            "MACHINE_LINK_CODE_INVALID", "Send the connection code as {\"code\": ...}.", 422
        ) from None


def _error(exc):
    return _fail(exc.code, str(exc), exc.status)


@router.get("")
async def list_machine_links(
    request: Request, _: Annotated[Identity, Depends(get_admin_identity)]
) -> list[dict]:
    return _manager(request).list()


@router.post("", status_code=201)
async def add_machine_link(
    request: Request, _: Annotated[Identity, Depends(get_admin_identity)]
) -> dict:
    from anygarden.node.machine_links import MachineLinkError

    manager = _manager(request)
    code = await _code(request)
    try:
        return await manager.add(code)
    except MachineLinkError as exc:
        raise _error(exc) from None


@router.delete("/{machine_id}", status_code=204)
async def remove_machine_link(
    machine_id: str,
    request: Request,
    _: Annotated[Identity, Depends(get_admin_identity)],
) -> None:
    from anygarden.node.machine_links import MachineLinkError

    try:
        await _manager(request).remove(machine_id)
    except MachineLinkError as exc:
        raise _error(exc) from None


# ── #1083 — join a server found on this network ──────────────────────


def _jobs(request: Request):
    from anygarden.node.join import JoinJobs

    manager = _manager(request)
    jobs = getattr(request.app.state, "node_join_jobs", None)
    if jobs is None:
        jobs = request.app.state.node_join_jobs = JoinJobs(manager)
    return jobs


@router.get("/nearby")
async def nearby_servers(
    request: Request, _: Annotated[Identity, Depends(get_admin_identity)]
) -> list[dict]:
    """Servers advertising on this network, other than this node."""
    from anygarden.machine.discovery import discover
    from anygarden.machine_pairing.advertiser import get_advertiser, instance_id

    _manager(request)
    own = get_advertiser(request.app)
    own_id = instance_id(own.name, own.port)
    found = await discover()
    return [
        {"name": s.name, "address": s.address, "port": s.port, "base_url": s.base_url}
        for s in found
        if s.instance_id != own_id
    ]


@router.post("/join", status_code=202)
async def join_server(
    request: Request, _: Annotated[Identity, Depends(get_admin_identity)]
) -> dict:
    from anygarden.machine.link_code import InvalidMachineConnection, machine_ws_url

    jobs = _jobs(request)
    try:
        body = json.loads(await request.body() or b"{}")
        base_url = body["base_url"]
        if not isinstance(base_url, str):
            raise TypeError
        machine_ws_url(base_url, "probe")
    except (ValueError, TypeError, KeyError, InvalidMachineConnection):
        raise _fail(
            "MACHINE_LINK_JOIN_INVALID",
            "Send the server address as {\"base_url\": \"http://host:port\"}.",
            422,
        ) from None
    try:
        return jobs.start(base_url).describe()
    except RuntimeError as exc:
        raise _fail("MACHINE_LINK_JOIN_BUSY", str(exc), 409) from None


@router.get("/join/{job_id}")
async def join_status(
    job_id: str, request: Request, _: Annotated[Identity, Depends(get_admin_identity)]
) -> dict:
    job = _jobs(request).get(job_id)
    if job is None:
        raise _fail("MACHINE_LINK_JOIN_NOT_FOUND", "No such join request.", 404)
    return job.describe()


@router.delete("/join/{job_id}", status_code=204)
async def cancel_join(
    job_id: str, request: Request, _: Annotated[Identity, Depends(get_admin_identity)]
) -> None:
    await _jobs(request).cancel(job_id)
