"""REST endpoints for Machine management — ``/api/v1/machines``."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.agent_availability import MACHINE_REMOVED
from anygarden.api.v1.errors import make_api_error
from anygarden.auth.dependencies import Identity
from anygarden.auth.machine_token import generate_machine_token, hash_machine_token
from anygarden.db.models import (
    Agent,
    Machine,
    MachineActivityLog,
    MachineEngine,
    MachineEngineStatus,
    MachineToken,
)
from anygarden.dependencies import forbid_guest, get_db

router = APIRouter(prefix="/api/v1/machines", tags=["machines"])


# ── Request / Response schemas ───────────────────────────────────────


class MachineCreate(BaseModel):
    name: str
    # ``hostname`` is now daemon-detected on register (issue #523), no longer a
    # user input. ``description`` is the user-facing free-form label / note.
    description: Optional[str] = None
    labels: Optional[dict] = None


class MachineOut(BaseModel):
    id: str
    name: str
    hostname: str
    description: Optional[str] = None
    owner_user_id: str
    status: str
    daemon_version: Optional[str] = None
    labels: Optional[dict] = None
    # Static system info reported by the daemon on register (issue #523).
    lan_ip: Optional[str] = None
    os_platform: Optional[str] = None
    cpu_cores: int = 0
    memory_gb: float = 0.0
    # Server-driven self-update state (#550).
    update_status: Optional[str] = None
    update_error: Optional[str] = None
    update_started_at: Optional[datetime] = None
    # Phase 5 — redacted daemon control inventory. Workspace catalog rows
    # contain opaque IDs, labels and hashes only; canonical paths stay local.
    control_capabilities: Optional[list[str]] = None
    workspace_catalog: Optional[list[dict[str, str]]] = None
    model_config = {"from_attributes": True}


class MachineUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    labels: Optional[dict] = None


class MachineUpdateTrigger(BaseModel):
    """Body for POST /{id}/update — optional pinned version (#550)."""

    target_version: Optional[str] = None


class MachineCreateOut(MachineOut):
    """Returned on creation — includes the plaintext token (shown once)."""

    machine_token: str


# ── Helpers ──────────────────────────────────────────────────────────


async def create_machine_with_token(
    db: AsyncSession,
    *,
    owner_user_id: str,
    name: str,
    description: Optional[str] = None,
    labels: Optional[dict] = None,
) -> tuple[Machine, str]:
    """Create a machine and its token; return the plaintext token once.

    Shared by the web registration and LAN pairing approval (#1081).
    """
    machine = Machine(
        name=name,
        # hostname is daemon-detected on register; start empty (issue #523).
        hostname="",
        description=description,
        owner_user_id=owner_user_id,
        labels=labels,
    )
    db.add(machine)
    await db.flush()

    plaintext = generate_machine_token()
    hashed, hint = hash_machine_token(plaintext)
    db.add(MachineToken(machine_id=machine.id, token_hash=hashed, lookup_hint=hint))
    await db.commit()
    await db.refresh(machine)
    return machine, plaintext


# ── Endpoints ────────────────────────────────────────────────────────


@router.post("", status_code=status.HTTP_201_CREATED, response_model=MachineCreateOut)
async def register_machine(
    body: MachineCreate,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Register a new machine and return a one-time machine token."""
    if identity.kind != "user":
        raise make_api_error(
            status_code=403,
            code="MACHINE_REGISTRATION_FORBIDDEN",
            message="Only users can register machines",
        )

    machine, plaintext = await create_machine_with_token(
        db,
        owner_user_id=identity.id,
        name=body.name,
        description=body.description,
        labels=body.labels,
    )

    # Build from the ORM row (from_attributes) so new MachineOut fields are
    # picked up automatically instead of being enumerated here (issue #523).
    return MachineCreateOut(
        **MachineOut.model_validate(machine).model_dump(),
        machine_token=plaintext,
    )


@router.get("", response_model=list[MachineOut])
async def list_machines(
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """List machines owned by the current user (admin sees all)."""
    stmt = select(Machine).order_by(Machine.created_at)
    if identity.claims and not identity.claims.is_admin:
        stmt = stmt.where(Machine.owner_user_id == identity.id)
    elif identity.kind != "user":
        raise make_api_error(
            status_code=403,
            code="MACHINE_LIST_FORBIDDEN",
            message="Forbidden",
        )

    result = await db.execute(stmt)
    return list(result.scalars().all())


@router.get("/{machine_id}", response_model=MachineOut)
async def get_machine(
    machine_id: str,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Get a single machine's details."""
    machine = await _get_owned_machine(db, machine_id, identity)
    return machine


@router.patch("/{machine_id}", response_model=MachineOut)
async def update_machine(
    machine_id: str,
    body: MachineUpdate,
    request: Request,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Update machine settings (name, hostname, labels)."""
    machine = await _get_owned_machine(db, machine_id, identity)
    changes = body.model_dump(exclude_unset=True)
    if (
        machine_id == getattr(request.app.state, "local_machine_id", None)
        and "labels" in changes
    ):
        labels = dict(changes["labels"] or {})
        node_id = request.app.state.node_owner.identity["node_id"]
        if labels.get("anygarden.local_node_id", node_id) != node_id:
            raise HTTPException(status_code=409, detail="Local node identity cannot be changed")
        labels["anygarden.local_node_id"] = node_id
        changes["labels"] = labels
    for field, value in changes.items():
        setattr(machine, field, value)
    await db.commit()
    await db.refresh(machine)
    return machine


@router.delete("/{machine_id}", status_code=200)
async def delete_machine(
    machine_id: str,
    request: Request,
    force: bool = False,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Delete a machine, stopping running agents and disconnecting the daemon.

    By default, refuses to delete if any agents are still placed on this
    machine in a non-terminal state. Pass ``?force=true`` to forcibly stop
    all agents (sends ``kill_agent`` to the daemon) before deletion.
    """
    machine = await _get_owned_machine(db, machine_id, identity)
    if machine_id == getattr(request.app.state, "local_machine_id", None):
        raise HTTPException(
            status_code=409, detail="Local machine is managed by anygarden start/stop"
        )
    machine_bus = request.app.state.machine_bus
    lifecycle = request.app.state.agent_lifecycle

    # Find any agents still placed on this machine
    result = await db.execute(
        select(Agent).where(
            Agent.placed_on_machine_id == machine_id,
            Agent.actual_state.in_(("pending", "starting", "running", "stopping")),
        )
    )
    active_agents = list(result.scalars().all())

    if active_agents and not force:
        raise make_api_error(
            status_code=409,
            code="MACHINE_HAS_ACTIVE_AGENTS",
            message=(
                f"{len(active_agents)} agent(s) are still placed on this machine. "
                "Stop or reassign them, or pass ?force=true to forcibly stop them."
            ),
            legacy_error="machine_has_active_agents",
            agent_count=len(active_agents),
        )

    # Force stop: tell lifecycle to send kill_agent to the daemon (best-effort)
    for agent in active_agents:
        try:
            await lifecycle.request_stop(agent.id)
        except Exception:
            pass  # daemon may already be unreachable; we still proceed

    # Disconnect the daemon WS so it can no longer act on this machine
    await machine_bus.disconnect(machine_id)

    # Detach remaining agents (placed_on_machine_id has ondelete=SET NULL,
    # but doing it explicitly keeps the operation deterministic).
    for agent in active_agents:
        agent.placed_on_machine_id = None
        agent.actual_state = "stopped"
        agent.desired_state = "stopped"
        agent.lifecycle_lease_token = None
        agent.lifecycle_lease_expires_at = None
        agent.lifecycle_delivery_state = "released"
    # #907 — every agent that lived here (active or not) must wait for an
    # explicit machine choice instead of being adopted by any machine.
    placed = await db.execute(select(Agent).where(Agent.placed_on_machine_id == machine_id))
    for agent in {*active_agents, *placed.scalars().all()}:
        agent.placed_on_machine_id = None
        agent.unavailable_code = MACHINE_REMOVED
        agent.unavailable_detail = {"machine_name": machine.name}
        agent.unavailable_since = datetime.now(timezone.utc)

    # Delete tokens, then the machine
    result = await db.execute(
        select(MachineToken).where(MachineToken.machine_id == machine_id)
    )
    for tok in result.scalars().all():
        await db.delete(tok)
    await db.delete(machine)
    await db.commit()
    return {
        "deleted": machine_id,
        "stopped_agents": [a.id for a in active_agents],
    }


@router.post("/{machine_id}/tokens/regenerate", status_code=200)
async def regenerate_machine_token(
    machine_id: str,
    request: Request,
    revoke_only: bool = False,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Revoke existing tokens, issue a new one, and update the daemon.

    Two modes:

    - **default (push mode)**: Push the new token to the connected daemon
      via a ``rotate_token`` frame so it can persist the token, then
      disconnect. The daemon's reconnect loop will pick up the new token
      automatically and come back online without manual intervention.
    - **``?revoke_only=true`` (incident mode)**: Do NOT push the new token.
      Just revoke the old one and disconnect. Use this when the daemon may
      be compromised — the operator must distribute the new token out-of-band
      and restart the daemon manually.
    """
    await _get_owned_machine(db, machine_id, identity)
    if machine_id == getattr(request.app.state, "local_machine_id", None):
        raise HTTPException(
            status_code=409, detail="Local machine is managed by anygarden start/stop"
        )
    machine_bus = request.app.state.machine_bus

    # Revoke existing tokens
    now = datetime.now(timezone.utc)
    result = await db.execute(
        select(MachineToken).where(
            MachineToken.machine_id == machine_id,
            MachineToken.revoked_at.is_(None),
        )
    )
    for tok in result.scalars().all():
        tok.revoked_at = now

    # Issue new token
    plaintext = generate_machine_token()
    hashed, hint = hash_machine_token(plaintext)
    db.add(MachineToken(machine_id=machine_id, token_hash=hashed, lookup_hint=hint))
    await db.commit()

    pushed = False
    if not revoke_only:
        # Try to push the new token to the connected daemon BEFORE disconnecting,
        # so it can persist the token and reconnect automatically.
        pushed = await machine_bus.send(
            machine_id,
            {
                "type": "rotate_token",
                "new_token": plaintext,
            },
        )

    # Disconnect the daemon. If push succeeded the daemon now has the new
    # token and will reconnect with it; if push failed (or revoke_only),
    # the operator must update the token file manually.
    disconnected = await machine_bus.disconnect(machine_id)

    return {
        "machine_token": plaintext,
        "pushed_to_daemon": pushed,
        "daemon_disconnected": disconnected,
        "mode": "revoke_only" if revoke_only else "rotate_and_push",
    }


@router.post("/{machine_id}/drain", status_code=200)
async def drain_machine(
    machine_id: str,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Set machine status to ``draining`` (no new agents will be placed)."""
    machine = await _get_owned_machine(db, machine_id, identity)
    machine.status = "draining"
    db.add(MachineActivityLog(machine_id=machine_id, event_type="drain"))
    await db.commit()
    return {"id": machine.id, "status": "draining"}


@router.post("/{machine_id}/update", response_model=MachineOut)
async def update_machine_daemon(
    machine_id: str,
    request: Request,
    payload: Optional[MachineUpdateTrigger] = None,
    # Owner (or admin) only — machines are a registered-user concern, and
    # updating your own machine is not a privilege escalation (the owner
    # already controls it). The daemon only ever reinstalls the fixed
    # anygarden distribution from PyPI (#550).
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Trigger a server-driven self-update on the machine's daemon (#550).

    Sends a ``self_update`` frame over the machine's WebSocket. The daemon
    reinstalls into its owned venv and restarts; the new ``daemon_version``
    on re-register confirms success. Returns 409 if the machine is offline.
    """
    machine = await _get_owned_machine(db, machine_id, identity)
    if machine_id == getattr(request.app.state, "local_machine_id", None):
        raise HTTPException(
            status_code=409, detail="Local machine is managed by anygarden start/stop"
        )

    target_version = payload.target_version if payload else None
    if target_version is not None:
        # Fail fast on a malformed version rather than shipping garbage to
        # the daemon (which would also reject it as non-PEP 440).
        from packaging.version import InvalidVersion, Version

        try:
            Version(target_version)
        except InvalidVersion:
            raise HTTPException(
                status_code=400, detail=f"Invalid target version: {target_version!r}"
            )

    machine_bus = request.app.state.machine_bus
    sent = await machine_bus.send(
        machine_id, {"type": "self_update", "target_version": target_version}
    )
    if not sent:
        raise make_api_error(
            status_code=409,
            code="MACHINE_OFFLINE",
            message="Machine is not connected",
        )

    machine.update_status = "updating"
    machine.update_error = None
    machine.update_started_at = datetime.now(timezone.utc)
    db.add(MachineActivityLog(machine_id=machine_id, event_type="self_update"))
    await db.commit()
    await db.refresh(machine)
    return machine


@router.post("/{machine_id}/tokens/revoke", status_code=200)
async def revoke_machine_token(
    machine_id: str,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Revoke all active tokens for a machine."""
    await _get_owned_machine(db, machine_id, identity)
    result = await db.execute(
        select(MachineToken).where(
            MachineToken.machine_id == machine_id,
            MachineToken.revoked_at.is_(None),
        )
    )
    tokens = result.scalars().all()
    now = datetime.now(timezone.utc)
    for tok in tokens:
        tok.revoked_at = now
    await db.commit()
    return {"revoked": len(tokens)}


# ── Private helpers ──────────────────────────────────────────────────


async def _get_owned_machine(
    db: AsyncSession, machine_id: str, identity: Identity
) -> Machine:
    result = await db.execute(select(Machine).where(Machine.id == machine_id))
    machine = result.scalar_one_or_none()
    if machine is None:
        raise make_api_error(
            status_code=404,
            code="MACHINE_NOT_FOUND",
            message="Machine not found",
        )
    if identity.kind == "user" and identity.claims and identity.claims.is_admin:
        return machine
    if machine.owner_user_id != identity.id:
        raise make_api_error(
            status_code=403,
            code="MACHINE_ACCESS_DENIED",
            message="Not the owner of this machine",
        )
    return machine


# ── Machine detail sub-resources ────────────────────────────────────


class MachineAgentOut(BaseModel):
    id: str
    name: str
    engine: str
    desired_state: str
    actual_state: str
    reasoning_effort: Optional[str] = None
    rooms: list[str] = []
    # Issue #101 — avatar override so the AdminMachines detail row
    # can render the admin's customized avatar without a second
    # lookup against the cluster-wide /agents list.
    avatar_kind: Optional[str] = None
    avatar_value: Optional[str] = None
    # Issue #148 Part 2 — same reason as the avatar: the detail row's
    # AgentSettingsMenu surfaces the toggle state, and fetching a
    # separate /agents/{id} for every row would double the request
    # count just to draw a check mark.
    context_window_opt_out: bool = False
    model_config = {"from_attributes": True}


class MachineEngineOut(BaseModel):
    engine: str
    version: Optional[str] = None
    # #553 — engine lifecycle, merged from machine_engine_status (all None /
    # False when the engine has never been checked).
    latest_version: Optional[str] = None
    update_available: bool = False
    update_status: Optional[str] = None
    latest_checked_at: Optional[datetime] = None
    # #715 — codex-cli login status reported by the daemon.
    auth_status: Optional[str] = None
    auth_checked_at: Optional[datetime] = None


@router.get("/{machine_id}/agents", response_model=list[MachineAgentOut])
async def list_machine_agents(
    machine_id: str,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """List agents placed on a specific machine."""
    from anygarden.db.models import Participant, Room

    machine = (
        await db.execute(select(Machine).where(Machine.id == machine_id))
    ).scalar_one_or_none()
    if machine is None:
        raise make_api_error(
            status_code=404,
            code="MACHINE_NOT_FOUND",
            message="Machine not found",
        )

    agents = (
        (
            await db.execute(
                select(Agent).where(Agent.placed_on_machine_id == machine_id)
            )
        )
        .scalars()
        .all()
    )

    results = []
    for agent in agents:
        # Get room names for this agent
        room_rows = (
            (
                await db.execute(
                    select(Room.name)
                    .join(Participant, Participant.room_id == Room.id)
                    .where(Participant.agent_id == agent.id)
                )
            )
            .scalars()
            .all()
        )

        results.append(
            MachineAgentOut(
                id=agent.id,
                name=agent.name,
                engine=agent.engine,
                desired_state=agent.desired_state,
                actual_state=agent.actual_state,
                reasoning_effort=agent.reasoning_effort,
                rooms=list(room_rows),
                avatar_kind=agent.avatar_kind,
                avatar_value=agent.avatar_value,
                context_window_opt_out=agent.context_window_opt_out,
            )
        )
    return results


@router.get("/{machine_id}/engines", response_model=list[MachineEngineOut])
async def list_machine_engines(
    machine_id: str,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """List engines available on a specific machine."""
    machine = (
        await db.execute(select(Machine).where(Machine.id == machine_id))
    ).scalar_one_or_none()
    if machine is None:
        raise make_api_error(
            status_code=404,
            code="MACHINE_NOT_FOUND",
            message="Machine not found",
        )

    rows = (
        (
            await db.execute(
                select(MachineEngine).where(MachineEngine.machine_id == machine_id)
            )
        )
        .scalars()
        .all()
    )

    status_rows = (
        (
            await db.execute(
                select(MachineEngineStatus).where(
                    MachineEngineStatus.machine_id == machine_id
                )
            )
        )
        .scalars()
        .all()
    )
    status_by_engine = {s.engine: s for s in status_rows}

    result = []
    for r in rows:
        st = status_by_engine.get(r.engine)
        result.append(
            MachineEngineOut(
                engine=r.engine,
                version=r.version,
                latest_version=st.latest_version if st else None,
                update_available=st.update_available if st else False,
                update_status=st.update_status if st else None,
                latest_checked_at=st.latest_checked_at if st else None,
                auth_status=st.auth_status if st else None,
                auth_checked_at=st.auth_checked_at if st else None,
            )
        )
    return result


async def _get_or_create_engine_status(
    db: AsyncSession, machine_id: str, engine: str
) -> MachineEngineStatus:
    """Fetch the (machine_id, engine) status row, creating it if absent."""
    row = (
        await db.execute(
            select(MachineEngineStatus).where(
                MachineEngineStatus.machine_id == machine_id,
                MachineEngineStatus.engine == engine,
            )
        )
    ).scalar_one_or_none()
    if row is None:
        row = MachineEngineStatus(machine_id=machine_id, engine=engine)
        db.add(row)
    return row


@router.post("/{machine_id}/engines/{engine}/check", status_code=202)
async def check_machine_engine(
    machine_id: str,
    engine: str,
    request: Request,
    # Owner (or admin) only — same policy as the daemon self-update trigger.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Ask the machine to report an engine's current vs latest version (#553).

    Sends an ``engine_check`` frame; the daemon replies asynchronously with an
    ``engine_check_result`` that the WS handler records. Returns 409 offline.
    """
    await _get_owned_machine(db, machine_id, identity)
    machine_bus = request.app.state.machine_bus
    sent = await machine_bus.send(
        machine_id, {"type": "engine_check", "engine": engine}
    )
    if not sent:
        raise make_api_error(
            status_code=409,
            code="MACHINE_OFFLINE",
            message="Machine is not connected",
        )
    return {"status": "checking", "engine": engine}


@router.post("/{machine_id}/engines/rescan", status_code=202)
async def rescan_machine_engines(
    machine_id: str,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Ask the machine to detect its engines again (#902).

    An engine installed after the daemon started shows up without a restart.
    The daemon replies with ``engines_report``, which replaces the stored
    engine list. Returns 409 when the machine is offline.
    """
    await _get_owned_machine(db, machine_id, identity)
    sent = await request.app.state.machine_bus.send(
        machine_id, {"type": "engine_rescan"}
    )
    if not sent:
        raise make_api_error(
            status_code=409,
            code="MACHINE_OFFLINE",
            message="Machine is not connected",
        )
    return {"status": "rescanning"}


@router.post("/{machine_id}/engines/{engine}/update", status_code=202)
async def update_machine_engine(
    machine_id: str,
    engine: str,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Trigger a server-driven update of an engine CLI on the machine (#553).

    Sends an ``engine_update`` frame carrying only the engine key; the daemon
    resolves it to a package via its own allowlist and runs the channel's
    install. Records ``update_status="updating"``. Returns 409 offline.
    """
    await _get_owned_machine(db, machine_id, identity)
    machine_bus = request.app.state.machine_bus
    sent = await machine_bus.send(
        machine_id, {"type": "engine_update", "engine": engine}
    )
    if not sent:
        raise make_api_error(
            status_code=409,
            code="MACHINE_OFFLINE",
            message="Machine is not connected",
        )

    status = await _get_or_create_engine_status(db, machine_id, engine)
    status.update_status = "updating"
    status.update_error = None
    status.update_started_at = datetime.now(timezone.utc)
    db.add(
        MachineActivityLog(
            machine_id=machine_id,
            event_type="engine_update",
            details={"engine": engine},
        )
    )
    await db.commit()
    return {"status": "updating", "engine": engine}


class MachineActivityOut(BaseModel):
    id: str
    machine_id: str
    event_type: str
    timestamp: str
    details: dict | None = None


@router.get("/{machine_id}/activity", response_model=list[MachineActivityOut])
async def get_machine_activity(
    machine_id: str,
    limit: int = 50,
    # Guests are not account holders; machines are a registered-user
    # concern only.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Return recent activity events for a machine."""
    machine = (
        await db.execute(select(Machine).where(Machine.id == machine_id))
    ).scalar_one_or_none()
    if machine is None:
        raise make_api_error(
            status_code=404,
            code="MACHINE_NOT_FOUND",
            message="Machine not found",
        )

    stmt = (
        select(MachineActivityLog)
        .where(MachineActivityLog.machine_id == machine_id)
        .order_by(MachineActivityLog.timestamp.desc())
        .limit(limit)
    )
    rows = (await db.execute(stmt)).scalars().all()
    return [
        MachineActivityOut(
            id=r.id,
            machine_id=r.machine_id,
            event_type=r.event_type,
            timestamp=r.timestamp.isoformat(),
            details=r.details,
        )
        for r in rows
    ]
