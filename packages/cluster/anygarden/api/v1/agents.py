"""REST endpoints for Agent lifecycle — ``/api/v1/agents``."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Annotated, Any, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import AfterValidator, BaseModel, Field, model_validator
from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.agent_availability import (
    MACHINE_REMOVED,
    SPAWN_FAILED,
    render_unavailable_message,
)
from anygarden.agent_files import AgentFilePathError, validate_agent_file_path
from anygarden.auth.dependencies import Identity
from anygarden.db.models import (
    ActivityLog,
    Agent,
    AgentFile,
    AgentToken,
    AgentTurn,
    Machine,
    MachineEngine,
    Participant,
    Room,
    Task,
)
from anygarden.dependencies import get_admin_identity, get_db
from anygarden.engines import get_engine_entry
from anygarden.engines.endpoints import EndpointConfiguration
from anygarden.engines.validation import (
    PROVIDER_PATTERN,
    pi_provider_error,
    removed_engine_error,
)
from anygarden.messages.mentions import render_titles
from anygarden.rooms.authorization import (
    Capability,
    accessible_room_ids,
    require_capability,
)
from anygarden.rooms.dms import create_dm_room
from anygarden.rooms.membership import ensure_agent_in_room
from anygarden.rooms.roster import (
    broadcast_roster,
    broadcast_roster_for_agent,
    roster_room_ids_for_agent,
)
from anygarden.task_service import release_participant_tasks, source_thread_root_id
from anygarden.workspaces import moves
from anygarden.workspaces.managed_router import router as managed_workspace_router

if TYPE_CHECKING:
    from anygarden.scheduler.machine_bus import MachineBus

router = APIRouter(prefix="/api/v1/agents", tags=["agents"])
router.include_router(managed_workspace_router)
logger = logging.getLogger(__name__)


# ── Request / Response schemas ───────────────────────────────────────


# Issue #493 — per-agent turn timeout bounds (seconds). #892 — the value is
# an idle limit: the agent stops a turn that shows no activity for this long,
# while a turn that keeps working runs on. Nothing caps a turn's total length
# any more (the supervisor cap is gone and the orphan sweep skips turns whose
# agent is still typing), so the bound no longer derives from the orphan
# threshold. The lower bound keeps a turn meaningful; the upper bound (24h)
# only rejects nonsense. ``None`` means "use the global env / hardcoded
# default".
_TURN_TIMEOUT_MIN_SEC = 30
_TURN_TIMEOUT_MAX_SEC = 86400


def _validate_turn_timeout(value: Optional[int]) -> Optional[int]:
    if value is None:
        return None
    if value < _TURN_TIMEOUT_MIN_SEC or value > _TURN_TIMEOUT_MAX_SEC:
        raise ValueError(
            f"turn_timeout_sec must be between {_TURN_TIMEOUT_MIN_SEC} and "
            f"{_TURN_TIMEOUT_MAX_SEC} seconds (got {value})"
        )
    return value


# Reusable validated type so AgentCreate / AgentUpdate share one range check.
TurnTimeoutSec = Annotated[Optional[int], AfterValidator(_validate_turn_timeout)]


# #739 — ``@everyone`` calls every agent in a room, so no agent may be
# named ``everyone`` (the mention would be ambiguous).
_RESERVED_AGENT_NAMES = frozenset({"everyone"})


def _validate_agent_name(value: str | None) -> str | None:
    if value is not None and value.strip().casefold() in _RESERVED_AGENT_NAMES:
        raise ValueError(f"'{value.strip()}' is a reserved name; choose another")
    return value


AgentName = Annotated[str, AfterValidator(_validate_agent_name)]
OptionalAgentName = Annotated[str | None, AfterValidator(_validate_agent_name)]


ProviderName = Annotated[
    str, Field(min_length=1, max_length=64, pattern=PROVIDER_PATTERN)
]


class AgentCreate(BaseModel):
    engine: str
    name: AgentName
    # Optional initial placement. Omitted keeps automatic scheduling; normal
    # restart/failover policy still applies after this initial placement.
    machine_id: str | None = None
    request_id: UUID | None = None
    rooms: list[str] = []
    profile_yaml: Optional[str] = None
    # Phase 0 file-manifest fields. Both optional — a caller that
    # only wants "simple" agents can still pass just name + engine.
    # When provided here, they are written to the DB during create;
    # the materializer picks them up on the next spawn frame so the
    # engine's native file discovery finds AGENTS.md + skills/ on
    # disk exactly as shipped from the server.
    agents_md: Optional[str] = None
    files: Optional[dict[str, str]] = None
    reasoning_effort: Optional[str] = None
    model: Optional[str] = None
    provider: Optional[ProviderName] = None
    # Issue #493 — per-agent turn timeout (seconds). None = global default.
    turn_timeout_sec: TurnTimeoutSec = None
    # #907 — moving machines is an explicit admin action, so
    # ``restart_anywhere`` is no longer accepted.
    restart_policy: Literal["stop", "restart_on_same_machine"] = "restart_on_same_machine"
    # Issue #271 — short public-facing introduction visible to other
    # participants (LLM roster + mention popover + participant list).
    # Capped at 200 chars to keep the per-turn token cost predictable
    # when the agent runtime appends it inline to every system prompt.
    description: Optional[str] = Field(default=None, max_length=200)
    # Set permissions before the first spawn, using the same tier contract
    # as the update endpoint. Agent creation is already admin-only.
    permission_level: str | None = Field(
        default=None, pattern="^(restricted|standard|trusted)$"
    )
    # #685 — optional direct endpoint persisted with the agent in one
    # transaction: ``{"base_url": ..., "api_protocol": ...}``. Provider and
    # model come from the fields above. Kept loosely typed and validated in
    # the handler so a malformed (possibly credential-bearing) URL is never
    # reflected in a field-level 422. Secrets never travel here — API keys
    # use the write-only ``/agents/{id}/endpoint/credentials`` endpoint.
    endpoint: Optional[dict[str, Any]] = None

    @model_validator(mode="after")
    def require_pi_provider(self) -> AgentCreate:
        error = removed_engine_error(self.engine)
        if error:
            raise ValueError(error)
        if self.engine == "pi-cli" and self.provider is None:
            raise ValueError(
                "pi-cli requires an explicit provider; configure a provider before starting"
            )
        return self


class AgentUpdate(BaseModel):
    """Fields that can be updated on an existing agent.

    All fields optional — ``PUT`` here means "update whichever
    fields the caller sent". ``agents_md`` can be set to ``None``
    explicitly to clear the role/rules body; to avoid confusing
    "null means no change" vs "null means clear", we use a separate
    flag on the model: ``agents_md_set`` must be ``True`` for
    ``agents_md`` to be applied, even if its value is ``None``.

    Keeping the update surface narrow intentionally — engine change
    and restart_policy change are not supported here because both
    affect a running agent's process model and deserve explicit
    lifecycle events rather than a silent PUT. Engine changes go
    through ``PUT /agents/{id}/engine`` (#769).
    """

    name: OptionalAgentName = None
    agents_md: Optional[str] = None
    agents_md_set: bool = False
    reasoning_effort: Optional[str] = None
    reasoning_effort_set: bool = False
    model: Optional[str] = None
    provider: Optional[ProviderName] = None
    model_set: bool = False
    provider_set: bool = False
    # Issue #493 — per-agent turn timeout (seconds). ``_set`` flag follows
    # the established pattern so a rename PATCH can't silently clear it.
    # Range-validated by ``TurnTimeoutSec``; ``None`` clears it back to the
    # global default.
    turn_timeout_sec: TurnTimeoutSec = None
    turn_timeout_sec_set: bool = False
    # Issue #309 — semantic permission tier. Validated against the
    # tier set; ``_set`` flag follows the established pattern so a
    # rename PATCH can't silently flip the level. Admin-only is
    # enforced in the PATCH handler via the ``Identity.is_admin``
    # check, not the schema.
    permission_level: Optional[str] = Field(
        default=None, pattern="^(restricted|standard|trusted)$"
    )
    permission_level_set: bool = False
    # Issue #101 — avatar kind/value. Pure UI metadata; the PATCH
    # handler skips ``bump_generation`` when these are the only
    # fields that changed, so an admin reshuffling avatars never
    # triggers spurious agent restarts. ``avatar_kind`` is
    # ``'emoji'``, ``'lucide'``, or ``None`` (reset to initials).
    avatar_kind: Optional[str] = None
    avatar_kind_set: bool = False
    avatar_value: Optional[str] = None
    avatar_value_set: bool = False
    # Issue #148 Part 2 — agent-side opt-out from ambient context
    # window. ``_set`` flag mirrors the established pattern so a
    # rename PATCH can't silently reset the flag back to False.
    context_window_opt_out: Optional[bool] = None
    context_window_opt_out_set: bool = False
    # #938 — workspace tools and the right to propose hires (admin-only,
    # like every field here).
    workspace_tools: Optional[bool] = None
    workspace_tools_set: bool = False
    can_create_agents: Optional[bool] = None
    can_create_agents_set: bool = False
    # Issue #237 — admin editable memory_md. Same ``_set`` flag pattern
    # as ``agents_md``: explicit opt-in lets an admin clear the field
    # (send ``memory_md=None, memory_md_set=True``) while omitting the
    # field leaves the stored legacy archive untouched. Runtime memory uses
    # the explicit room-scoped endpoints; daemon writes never target this field.
    memory_md: Optional[str] = None
    memory_md_set: bool = False
    # Issue #271 — public-facing introduction. ``_set`` flag follows
    # the established pattern so an admin can explicitly clear the
    # field (send ``description=None, description_set=True``) while
    # leaving an unrelated PATCH from touching it. 200-char cap mirrors
    # ``AgentCreate``.
    description: Optional[str] = Field(default=None, max_length=200)
    description_set: bool = False



class AgentEngineChange(BaseModel):
    """#769 — body for ``PUT /agents/{id}/engine``.

    Kept apart from :class:`AgentUpdate` so an engine switch is an explicit
    lifecycle event: provider/model are re-chosen for the new engine and the
    old engine's reasoning and direct-endpoint settings are reset.
    """

    engine: str
    provider: Optional[ProviderName] = None
    model: Optional[str] = Field(default=None, min_length=1, max_length=256)


class AgentMachineChange(BaseModel):
    """#907 — body for ``PUT /agents/{id}/machine``."""

    machine_id: str = Field(min_length=1, max_length=64)
    # #915 — copy the work files to the new machine. The old machine must be
    # online; a failed copy cancels the move and leaves the agent in place.
    move_files: bool = False


class MovePreviewOut(BaseModel):
    """#915 — whether work files can follow the agent to a machine."""

    can_move: bool
    reason: Optional[str] = None
    files: int = 0
    bytes: int = 0
    limit_bytes: int = 0


class UnavailableReasonOut(BaseModel):
    """#516 — why an agent can't respond, for the admin UI.

    ``message`` is rendered with the ``admin`` audience so it may include
    stderr / exit code. The end-user-facing (coarse) label is derived
    separately on the WS presence path, never here.
    """

    code: str
    message: str
    detail: Optional[dict] = None
    since: Optional[datetime] = None
    # #625 (D-2) — promised reset instant for the quota window; None means
    # blocked without a known bound. First-class for orchestrators.
    until: Optional[datetime] = None


class AgentPlacementOut(BaseModel):
    """#851 — where an agent runs, so the UI can mark remote agents."""

    machine_id: str
    machine_name: str
    machine_hostname: str
    # True for the integrated node's own machine (``app.state.local_machine_id``).
    # A server without one (server-only mode) reports every placement as remote.
    is_local: bool


class AgentOut(BaseModel):
    provider: Optional[str] = None
    id: str
    name: str
    engine: str
    desired_state: str
    actual_state: str
    placed_on_machine_id: Optional[str] = None
    machine_online: bool = False
    placement: AgentPlacementOut | None = None
    # #516 — structured "why can't this agent respond" for the not-running
    # family. None when the agent is fine. Rendered for the admin audience.
    unavailable_reason: Optional[UnavailableReasonOut] = None
    restart_policy: str
    agents_md: Optional[str] = None
    # #908 — where the instructions live: ``disk`` (the placed machine keeps
    # them and is online), ``disk_offline`` (read-only until it reconnects)
    # or ``server`` (the snapshot here is still the source).
    instructions_mode: str = "server"
    instructions_revision: Optional[int] = 0
    instructions_synced_at: Optional[datetime] = None
    # Last failure reason as recorded by the lifecycle — surfaced
    # to the admin UI so a ``pending`` or ``crashed`` agent shows
    # *why* on hover instead of being silently stuck. Populated
    # by ``AgentLifecycle`` on crash or refused dispatch (e.g.
    # ``spawn_refused_no_rooms``); None for agents that never
    # failed.
    reasoning_effort: Optional[str] = None
    model: Optional[str] = None
    # Issue #493 — per-agent turn timeout (seconds). NULL means the adapter
    # uses the global env / hardcoded default; the UI renders NULL as the
    # default placeholder.
    turn_timeout_sec: Optional[int] = None
    # Issue #309 — semantic permission tier. NULL means the adapter
    # falls back to the ``standard`` tier (= pre-#309 hardcoded
    # behaviour); the UI renders NULL as "Default".
    permission_level: Optional[str] = None
    last_crash_reason: Optional[str] = None
    # Issue #101 — admin-chosen avatar override. Both NULL means
    # the UI falls back to the seed-driven initial.
    avatar_kind: Optional[str] = None
    avatar_value: Optional[str] = None
    # Issue #148 Part 2 — mirrors the new DB flag so the admin UI
    # can render the opt-out toggle without a second query. Part 3
    # will wire this into the spawn path so agents actually honour
    # the flag at runtime.
    context_window_opt_out: bool = False
    # #938 — see ``Agent.workspace_tools`` / ``Agent.can_create_agents``.
    workspace_tools: bool = False
    can_create_agents: bool = False
    # Unattributed legacy archive remains readable/editable and requires an
    # explicit room import before it can become runtime context.
    memory_md: Optional[str] = None
    memory_scope: str = "legacy_archive"
    memory_runtime_active: bool = False
    # Issue #271 — public-facing self-introduction. None for agents
    # that have never set one; otherwise capped at 200 chars and
    # surfaced through the WS welcome frame to peers and the LLM roster.
    description: Optional[str] = None
    model_config = {"from_attributes": True, "protected_namespaces": ()}


def _agent_to_out(
    agent: Agent,
    machine_bus: MachineBus | None,
    *,
    machine: Machine | None = None,
    local_machine_id: str | None = None,
) -> AgentOut:
    out = AgentOut.model_validate(agent)
    out.machine_online = bool(
        agent.placed_on_machine_id
        and machine_bus
        and machine_bus.is_connected(agent.placed_on_machine_id)
    )
    from anygarden.instructions.service import instructions_mode

    out.instructions_mode = instructions_mode(agent, machine, machine_bus)
    out.instructions_revision = int(agent.instructions_revision or 0)
    if machine is not None and machine.id == agent.placed_on_machine_id:
        out.placement = AgentPlacementOut(
            machine_id=machine.id,
            machine_name=machine.name,
            machine_hostname=machine.hostname,
            is_local=machine.id == local_machine_id,
        )
    # #516 — derive the admin-facing unavailability reason from the stored
    # code/detail (the human message is never persisted).
    if agent.unavailable_code:
        detail = dict(agent.unavailable_detail or {})
        if agent.unavailable_until is not None:
            detail.setdefault("until", agent.unavailable_until.isoformat())
        out.unavailable_reason = UnavailableReasonOut(
            code=agent.unavailable_code,
            message=render_unavailable_message(
                agent.unavailable_code, detail, audience="admin"
            ),
            detail=agent.unavailable_detail,
            since=agent.unavailable_since,
            until=agent.unavailable_until,
        )
    return out


async def _agents_out(
    request: Request, db: AsyncSession, agents: list[Agent]
) -> list[AgentOut]:
    """Convert agents with their placement, loading the machines in one query."""
    machine_ids = {a.placed_on_machine_id for a in agents if a.placed_on_machine_id}
    machines: dict[str, Machine] = {}
    if machine_ids:
        rows = await db.execute(select(Machine).where(Machine.id.in_(machine_ids)))
        machines = {m.id: m for m in rows.scalars().all()}
    state = request.app.state
    machine_bus = getattr(state, "machine_bus", None)
    local_machine_id = getattr(state, "local_machine_id", None)
    return [
        _agent_to_out(
            agent,
            machine_bus,
            machine=machines.get(agent.placed_on_machine_id or ""),
            local_machine_id=local_machine_id,
        )
        for agent in agents
    ]


async def _agent_out(request: Request, db: AsyncSession, agent: Agent) -> AgentOut:
    return (await _agents_out(request, db, [agent]))[0]


class AgentCreatedOut(AgentOut):
    # The creator's 1:1 room with the new agent, so a client can open the
    # conversation without another lookup. None when they no longer have one
    # (a replayed request after the room was archived).
    dm_room_id: Optional[str] = None


async def _created_agent_out(
    request: Request, db: AsyncSession, agent: Agent, creator_id: str
) -> AgentCreatedOut:
    out = await _agent_out(request, db, agent)
    dm_room_id = await db.scalar(
        select(Room.id)
        .join(Participant, Participant.room_id == Room.id)
        .where(
            Room.is_dm.is_(True),
            Room.archived_at.is_(None),
            Room.representative_agent_id == agent.id,
            Participant.user_id == creator_id,
        )
        .order_by(Room.created_at, Room.id)
        .limit(1)
    )
    return AgentCreatedOut(**out.model_dump(), dm_room_id=dm_room_id)


class AgentFileOut(BaseModel):
    """Row from ``agent_files`` visible over the REST API."""

    path: str
    content: str
    updated_at: datetime
    model_config = {"from_attributes": True}


class AgentFileUpsert(BaseModel):
    """Body for ``PUT /agents/{id}/files`` — create-or-update."""

    path: str
    content: str


class AgentFileDelete(BaseModel):
    """Body for ``DELETE /agents/{id}/files`` — single-file delete.

    Using a request body (rather than a query string) because the
    path whitelist allows slashes (``skills/greeting/SKILL.md``) and
    percent-encoding those in every client is ergonomically painful.
    """

    path: str


# ── Endpoints ────────────────────────────────────────────────────────


async def _validated_create_endpoint(
    body: AgentCreate, db: AsyncSession, request: Request
) -> Optional[EndpointConfiguration]:
    """#685 — validate a create-time direct endpoint before any row exists."""
    if body.endpoint is None:
        return None
    try:
        if set(body.endpoint) - {"base_url", "api_protocol"}:
            raise ValueError
        config = EndpointConfiguration(
            provider=body.provider or "",
            model=body.model or "",
            base_url=body.endpoint.get("base_url"),
            api_protocol=body.endpoint.get("api_protocol"),
        )
        config.validate_engine(body.engine)
    except ValueError:
        # pydantic.ValidationError is a ValueError; never echo the input.
        raise HTTPException(
            status_code=422,
            detail=(
                "Invalid direct endpoint: a provider, model, HTTP(S) base URL "
                "(no credentials, query or fragment) and supported API protocol "
                "are required. Codex requires Responses."
            ),
        ) from None
    from anygarden.scheduler.placement import (
        NoSuitableMachineError,
        select_machine_for,
    )

    try:
        await select_machine_for(
            body.engine,
            db,
            request.app.state.machine_bus,
            required_control_capabilities={"direct_endpoint_v1"},
            machine_id=body.machine_id,
        )
    except NoSuitableMachineError:
        raise HTTPException(
            status_code=409,
            detail="No available machine supports direct endpoints; update or connect a machine with direct_endpoint_v1 capability",
        ) from None
    return config


async def _validated_create_machine(
    body: AgentCreate, db: AsyncSession, request: Request
) -> str | None:
    """Validate a selected machine before creating any agent or room rows."""
    if body.machine_id is None:
        return None
    from anygarden.db.models import Machine
    from anygarden.engines.pi_auth import CAPABILITY as PI_AUTH_CAPABILITY
    from anygarden.scheduler.placement import (
        NoSuitableMachineError,
        reserve_machine_for,
    )

    machine = await db.get(Machine, body.machine_id)
    if machine is None:
        raise HTTPException(404, "Selected machine not found")
    bus = request.app.state.machine_bus
    if machine.status != "online" or not bus.is_connected(machine.id):
        raise HTTPException(409, "Selected machine must be online and connected")
    capabilities = (
        {"direct_endpoint_v1"} if body.endpoint is not None
        else {PI_AUTH_CAPABILITY} if body.engine == "pi-cli"
        else set()
    )
    await _require_machine_supports(db, machine, body.engine, capabilities)
    try:
        await reserve_machine_for(
            body.engine, db, bus,
            required_control_capabilities=capabilities,
            machine_id=machine.id,
        )
    except NoSuitableMachineError:
        raise HTTPException(409, "Selected machine has no capacity for another agent") from None
    return machine.id


async def _require_machine_supports(
    db: AsyncSession, machine, engine: str, capabilities: set[str]
) -> None:
    """409 unless *machine* runs *engine* and has the control *capabilities*."""
    from anygarden.db.models import MachineEngine

    supports_engine = await db.scalar(
        select(MachineEngine.id).where(
            MachineEngine.machine_id == machine.id,
            MachineEngine.engine == engine,
        )
    )
    if supports_engine is None:
        raise HTTPException(409, "Selected machine does not support this engine")
    if not capabilities.issubset(set(machine.control_capabilities or [])):
        raise HTTPException(409, "Selected machine needs an update for this model connection")


def _validate_reasoning(engine: str, model: str | None, effort: str | None) -> None:
    """Validate advertised constraints without rejecting custom model IDs."""
    entry = get_engine_entry(engine)
    if not entry or not effort:
        return
    effective_model = model or entry.default_model
    selected = next((item for item in entry.models if item.id == effective_model), None)
    levels = selected.reasoning_levels if selected and selected.reasoning_levels else entry.reasoning_levels
    if levels and effort not in levels:
        raise HTTPException(422, "Reasoning effort is not supported by the selected model")


async def _existing_creation(db: AsyncSession, key: str | None, fingerprint: str | None) -> Agent | None:
    if key is None:
        return None
    existing = await db.scalar(select(Agent).where(Agent.creation_request_key == key))
    if existing and existing.creation_request_fingerprint != fingerprint:
        raise HTTPException(409, "This creation request was already used with different settings")
    return existing


@router.post("", status_code=status.HTTP_201_CREATED, response_model=AgentCreatedOut)
async def create_agent(
    body: AgentCreate,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Declarative agent creation — schedules start on a suitable machine.

    Optional ``agents_md`` + ``files`` are stored alongside the agent
    row and shipped with every subsequent ``spawn_agent`` frame so
    the machine-side materializer lays them on disk. Validate every
    file path BEFORE writing anything so a single bad path fails
    the whole request cleanly (no half-materialized rows).
    """
    creation_key = (
        hashlib.sha256(f"{identity.id}:{body.request_id}".encode()).hexdigest()
        if body.request_id else None
    )
    fingerprint = (
        hashlib.sha256(json.dumps(body.model_dump(mode="json", exclude={"request_id"}), sort_keys=True).encode()).hexdigest()
        if creation_key else None
    )
    existing = await _existing_creation(db, creation_key, fingerprint)
    if existing is not None:
        return await _created_agent_out(request, db, existing, identity.id)
    _validate_reasoning(body.engine, body.model, body.reasoning_effort)
    # Reject invalid file paths up-front. Defense-in-depth: the
    # machine materializer also validates, but catching here lets
    # us return 400 with a clear reason instead of crashing the
    # spawn request later.
    if body.files:
        for path in body.files:
            try:
                validate_agent_file_path(path)
            except AgentFilePathError as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"invalid file path {path!r}: {exc}",
                )

    # Validate every requested room before writing the Agent, DM, or
    # Participant rows. This keeps an archived/missing room from producing a
    # partially-created agent and guarantees the lifecycle is never nudged.
    for room_id in body.rooms:
        await require_capability(
            db,
            room_id=room_id,
            identity=identity,
            capability=Capability.MEMBER_MANAGE,
        )

    try:
        machine_id = await _validated_create_machine(body, db, request)
        endpoint = await _validated_create_endpoint(body, db, request)
    except HTTPException:
        # A matching concurrent request may have committed while this request
        # waited for its machine lock (and used the last available slot).
        existing = await _existing_creation(db, creation_key, fingerprint)
        if existing is not None:
            return await _created_agent_out(request, db, existing, identity.id)
        raise

    agent = Agent(
        name=body.name,
        engine=body.engine,
        creation_request_key=creation_key,
        creation_request_fingerprint=fingerprint,
        placed_on_machine_id=machine_id,
        # A selected first placement is not a retry of an earlier delivery.
        # Mark it released so lifecycle claims a fresh generation and token.
        lifecycle_delivery_state="released" if machine_id else None,
        desired_state="running",
        actual_state="pending",
        profile_yaml=body.profile_yaml,
        agents_md=body.agents_md,
        reasoning_effort=body.reasoning_effort,
        model=body.model,
        provider=body.provider,
        turn_timeout_sec=body.turn_timeout_sec,
        restart_policy=body.restart_policy,
        description=body.description,
        permission_level=body.permission_level,
        base_url=endpoint.base_url if endpoint else None,
        api_protocol=endpoint.api_protocol if endpoint else None,
    )
    db.add(agent)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        existing = await _existing_creation(db, creation_key, fingerprint)
        if existing is not None:
            return await _created_agent_out(request, db, existing, identity.id)
        raise

    # Seed AgentFile rows from the request manifest.
    if body.files:
        for path, content in body.files.items():
            db.add(AgentFile(agent_id=agent.id, path=path, content=content))

    # Add agent as participant to requested rooms
    for room_id in body.rooms:
        db.add(Participant(room_id=room_id, agent_id=agent.id, role="member"))

    # Auto-create a DM room so the agent always has at least one
    # room and can be started immediately. #179 — DMs live outside
    # any project (``project_id=NULL``) so a project deletion can
    # never cascade-kill an agent's DM. Project membership was
    # always arbitrary for DMs (the old "first_project" heuristic
    # had no domain meaning), and decoupling removes the data-loss
    # foot-gun for admins.
    # #237 — stamp ``representative_agent_id`` so the per-agent DM
    # list endpoint (``GET /api/v1/rooms?is_dm=true&representative_agent_id=<id>``)
    # can fan out to every DM an agent owns, not just the auto-created
    # first one.
    dm_room = Room(
        project_id=None,
        name=f"DM: {agent.name}",
        is_dm=True,
        representative_agent_id=agent.id,
    )
    db.add(dm_room)
    await db.flush()
    db.add(Participant(room_id=dm_room.id, user_id=identity.id, role="owner"))
    db.add(Participant(room_id=dm_room.id, agent_id=agent.id, role="member"))

    await db.commit()
    await db.refresh(agent)
    created_out = await _created_agent_out(request, db, agent, identity.id)

    # #732 — the rows above bypass ``ensure_agent_in_room`` to keep the
    # creation atomic, so push the refreshed roster to the agents
    # already seated in each requested room here. Best-effort: the
    # agent is durable by now and a failed push must not fail the create.
    manager = getattr(request.app.state, "connection_manager", None)
    for room_id in body.rooms:
        try:
            await broadcast_roster(manager, db, room_id=room_id)
        except Exception:
            logger.exception("Roster broadcast after agent create failed", extra={"room_id": room_id})

    # Agent always has at least the DM room → start immediately.
    lifecycle = request.app.state.agent_lifecycle
    try:
        await lifecycle.request_start(agent.id)
        await db.refresh(agent)
        return await _created_agent_out(request, db, agent, identity.id)
    except Exception:
        # Creation is durable; dispatch failure is a pending lifecycle state,
        # never a failed create that invites a second Agent/DM. Do not clear
        # placement or delivery leases: a lost acknowledgement can mean the
        # machine already received the frame.
        logger.exception("Agent created but initial dispatch needs reconciliation", extra={"agent_id": created_out.id})
        try:
            await db.rollback()
            agent = await db.get(Agent, created_out.id)
            if agent and agent.actual_state not in {"running", "starting"}:
                agent.unavailable_code = SPAWN_FAILED
                agent.unavailable_since = datetime.now(UTC)
                agent.last_crash_reason = "Initial dispatch needs reconciliation; the agent was created"
                db.add(ActivityLog(agent_id=agent.id, event_type="initial_dispatch_deferred"))
                await db.commit()
            if agent:
                return await _created_agent_out(request, db, agent, identity.id)
        except Exception:
            logger.exception("Could not record deferred initial dispatch", extra={"agent_id": created_out.id})
        return created_out


@router.put("/{agent_id}", response_model=AgentOut)
async def update_agent(
    agent_id: str,
    body: AgentUpdate,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Update mutable scalar fields on an agent.

    Currently supported: ``name``, ``agents_md``, ``reasoning_effort``,
    ``model``. When config fields change the agent's generation is
    bumped so the machine knows to restart with the new config.
    """
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    if body.model_set or body.reasoning_effort_set:
        _validate_reasoning(
            agent.engine,
            body.model if body.model_set else agent.model,
            body.reasoning_effort if body.reasoning_effort_set else agent.reasoning_effort,
        )

    # Separate change flags let peer metadata and archive edits skip the
    # ``bump_generation`` call: avatars and descriptions are read by
    # *other* clients/agents (UI rendering, peer LLM rosters), never
    # by this agent's own subprocess, so restarting it for a metadata
    # swap would be surprising. Any field the subprocess actually
    # consumes flips ``runtime_changed`` and keeps the existing
    # "mutate → generation bump → respawn" semantics.
    if body.provider_set and agent.engine == "pi-cli" and body.provider is None:
        raise HTTPException(
            status_code=422, detail="pi-cli requires an explicit provider"
        )

    if agent.base_url and (body.provider_set or body.model_set):
        raise HTTPException(
            409,
            "Use direct model connection settings to change this agent provider or model",
        )

    runtime_changed = False
    peer_metadata_changed = False
    archive_changed = False
    # #644 — set by edits to a field the participant roster *renders*
    # (``name`` → ``display_name``, ``description``). Those lines live
    # in every peer's cached roster across every shared room, so they
    # need an explicit push; avatar edits don't qualify because
    # ``ParticipantBrief`` doesn't carry them.
    roster_changed = False
    # #951 — workspace-tool switches must be saved; they need no respawn or roster push.
    settings_changed = False
    if body.name is not None:
        agent.name = body.name
        runtime_changed = True
        roster_changed = True
    if body.agents_md_set:
        # Explicit opt-in flag is needed to distinguish "omit the
        # field" (no change) from "set the field to null" (clear
        # the role/rules body).
        # #908 — written to the agent's machine when it keeps instructions
        # on disk; records a revision either way.
        from anygarden.instructions.service import write_instructions

        await write_instructions(
            db,
            request.app.state.machine_bus,
            agent,
            operation="write_agents_md",
            text=body.agents_md or "",
            by_user_id=identity.id if identity.kind == "user" else None,
        )
        runtime_changed = True
    if body.reasoning_effort_set:
        agent.reasoning_effort = body.reasoning_effort
        runtime_changed = True
    if body.model_set:
        agent.model = body.model
        runtime_changed = True
    if body.provider_set and agent.provider != body.provider:
        agent.provider = body.provider
        runtime_changed = True
    if body.turn_timeout_sec_set:
        # Issue #493 — the agent subprocess reads the timeout from its spawn
        # env, so a change needs a respawn (bump_generation below).
        agent.turn_timeout_sec = body.turn_timeout_sec
        runtime_changed = True
    if body.permission_level_set:
        # #309 — admin-only permission tier. The pattern matches
        # ``reasoning_effort`` / ``model``: capture the previous
        # value, swap, write an ``ActivityLog`` row tagged
        # ``agent_permission_changed`` so security-relevant
        # transitions are auditable. Validation (one of
        # restricted/standard/trusted, or null) is enforced by the
        # Pydantic field pattern; here we only record the change.
        previous_permission = agent.permission_level
        agent.permission_level = body.permission_level
        if previous_permission != body.permission_level:
            db.add(
                ActivityLog(
                    agent_id=agent.id,
                    event_type="agent_permission_changed",
                    details={
                        "from": previous_permission,
                        "to": body.permission_level,
                        "by_user_id": identity.id if identity.kind == "user" else None,
                    },
                )
            )
        runtime_changed = True
    if body.avatar_kind_set:
        agent.avatar_kind = body.avatar_kind
        peer_metadata_changed = True
    if body.avatar_value_set:
        agent.avatar_value = body.avatar_value
        peer_metadata_changed = True
    for field in ("workspace_tools", "can_create_agents"):
        # #938 — security-relevant like the permission tier: audit the change.
        if getattr(body, f"{field}_set"):
            previous, value = getattr(agent, field), bool(getattr(body, field))
            setattr(agent, field, value)
            settings_changed = True
            if previous != value:
                db.add(ActivityLog(
                    agent_id=agent.id,
                    event_type=f"agent_{field}_changed",
                    details={"from": previous, "to": value,
                             "by_user_id": identity.id if identity.kind == "user" else None},
                ))
            # tools/list is read per call, so the change needs no respawn.
    if body.context_window_opt_out_set:
        # #148 Part 2 — pure server-side policy flag. The agent
        # subprocess reads its setting at spawn time (Part 3), so a
        # post-spawn toggle takes effect on the next bump_generation
        # restart.
        agent.context_window_opt_out = bool(body.context_window_opt_out)
        runtime_changed = True
    if body.memory_md_set:
        # Preserve archive editing without restarting or injecting it. Runtime
        # use requires an explicit import to a selected room's scoped memory.
        agent.memory_md = body.memory_md
        archive_changed = True
    if body.description_set:
        # #271 — public-facing introduction. The agent itself never
        # consumes this field at runtime; only *peers* see it via
        # ``ParticipantBrief.description``. Restarting this agent's
        # subprocess would do nothing for that propagation, so it's
        # treated as peer metadata.
        #
        # #644 — peers used to pick this up only on their next welcome,
        # which meant an edited introduction was ignored for as long as
        # they stayed connected. Since the introduction is the LLM's
        # only basis for deciding whom to ask, a stale one misroutes
        # work; ``roster_changed`` now pushes it immediately.
        agent.description = body.description
        peer_metadata_changed = True
        roster_changed = True

    if runtime_changed or peer_metadata_changed or archive_changed or settings_changed:
        await db.commit()
        await db.refresh(agent)

    # Bump generation and push sync to machine only when a field the
    # subprocess actually reads has changed. Peer-metadata-only edits
    # reach the UI via the REST response alone.
    if runtime_changed:
        lifecycle = request.app.state.agent_lifecycle
        await lifecycle.bump_generation(agent_id)

    # #644 — push the refreshed roster to every room this agent shares
    # with peers. Done after the commit so the snapshot reads the new
    # values, and after ``bump_generation`` so a restart-triggering
    # edit doesn't race its own broadcast.
    if roster_changed:
        manager = getattr(request.app.state, "connection_manager", None)
        await broadcast_roster_for_agent(
            manager, db, agent_id=agent_id, include_link_sources=True,
        )

    return await _agent_out(request, db, agent)


@router.put("/{agent_id}/engine", response_model=AgentOut)
async def change_agent_engine(
    agent_id: str,
    body: AgentEngineChange,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """#769 — switch the agent's engine in place, then restart it.

    Identity, rooms, history, instructions and memory stay attached. The
    settings that only make sense for the old engine (reasoning effort,
    direct endpoint) are cleared; the admin re-applies them afterwards in
    the model-connection settings.
    """
    agent = await db.get(Agent, agent_id)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")
    if body.engine == agent.engine:
        raise HTTPException(422, "The agent already uses this engine")
    if removed_engine_error(body.engine) or get_engine_entry(body.engine) is None:
        raise HTTPException(422, "Unsupported engine")
    error = pi_provider_error(body.engine, body.provider)
    if error:
        raise HTTPException(422, error)
    if body.engine != "pi-cli" and body.provider is not None:
        raise HTTPException(422, "Only Pi agents take a provider")

    from anygarden.engines.pi_auth import CAPABILITY as PI_AUTH_CAPABILITY
    from anygarden.scheduler.placement import (
        NoSuitableMachineError,
        select_machine_for,
    )

    capabilities = {PI_AUTH_CAPABILITY} if body.engine == "pi-cli" else set()
    if agent.placed_on_machine_id:
        machine = await db.get(Machine, agent.placed_on_machine_id)
        if machine is None:
            raise HTTPException(409, "The agent's machine is no longer registered")
        await _require_machine_supports(db, machine, body.engine, capabilities)
    else:
        try:
            await select_machine_for(
                body.engine,
                db,
                request.app.state.machine_bus,
                required_control_capabilities=capabilities,
                exclude_agent_id=agent.id,
            )
        except NoSuitableMachineError:
            raise HTTPException(409, "No available machine supports this engine") from None

    previous = agent.engine
    agent.engine = body.engine
    agent.provider = body.provider
    agent.model = body.model
    agent.reasoning_effort = None
    agent.base_url = agent.api_protocol = agent.credential_ref = None
    db.add(
        ActivityLog(
            agent_id=agent.id,
            event_type="agent_engine_changed",
            details={
                "from": previous,
                "to": body.engine,
                "by_user_id": identity.id if identity.kind == "user" else None,
            },
        )
    )
    await db.commit()
    await db.refresh(agent)
    await request.app.state.agent_lifecycle.bump_generation(agent_id)
    return await _agent_out(request, db, agent)


@router.put("/{agent_id}/machine", response_model=AgentOut)
async def change_agent_machine(
    agent_id: str,
    body: AgentMachineChange,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """#907 — move the agent to another machine.

    The server never moves a placed agent on its own; this is the only way
    its machine changes. A running agent is stopped on the old machine and
    started on the new one. Workspace files and memory stay on the old
    machine's disk.
    """
    from anygarden.engines.pi_auth import CAPABILITY as PI_AUTH_CAPABILITY
    from anygarden.scheduler.placement import (
        NoSuitableMachineError,
        reserve_machine_for,
    )

    agent = await db.get(Agent, agent_id)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")
    if body.machine_id == agent.placed_on_machine_id:
        raise HTTPException(422, "The agent already runs on this machine")
    machine = await db.get(Machine, body.machine_id)
    if machine is None:
        raise HTTPException(404, "Selected machine not found")
    bus = request.app.state.machine_bus
    if machine.status != "online" or not bus.is_connected(machine.id):
        raise HTTPException(409, "Selected machine must be online and connected")
    capabilities = (
        {"direct_endpoint_v1"} if agent.base_url
        else {PI_AUTH_CAPABILITY} if agent.engine == "pi-cli"
        else set()
    )
    await _require_machine_supports(db, machine, agent.engine, capabilities)
    move_files = False
    if body.move_files:
        # Ask the old machine before taking the capacity lock below.
        plan = await moves.preview(request, db, agent, machine)
        if not plan.can_move and plan.reason != "nothing":
            raise HTTPException(409, f"Work files cannot be moved ({plan.reason})")
        move_files = plan.can_move
    try:
        await reserve_machine_for(
            agent.engine, db, bus,
            required_control_capabilities=capabilities,
            machine_id=machine.id,
            exclude_agent_id=agent.id,
        )
    except NoSuitableMachineError:
        raise HTTPException(409, "Selected machine has no capacity for another agent") from None
    target_id = machine.id
    previous = agent.placed_on_machine_id
    was_running = agent.desired_state == "running"
    needs_stop = previous is not None and agent.actual_state in (
        "pending", "starting", "running", "stopping"
    )
    # Release the capacity lock before the stop below opens its own session.
    await db.rollback()

    lifecycle = request.app.state.agent_lifecycle
    if needs_stop:
        await lifecycle.request_stop(agent_id)

    moved: moves.MoveResult | None = None
    if move_files:
        # Pack the files only once the agent has stopped writing them.
        if needs_stop and not await _wait_until_stopped(request, agent_id):
            if was_running:
                await lifecycle.request_start(agent_id)
            raise HTTPException(409, "The agent did not stop in time; it stays on its machine")
        await db.refresh(agent)
        try:
            moved = await moves.move_work_files(request, db, agent, previous, target_id)
        except moves.MoveFailed as exc:
            await moves.discard_import(request, agent, target_id)
            if was_running:
                await lifecycle.request_start(agent_id)
            raise HTTPException(
                409, f"Work files could not be moved ({exc.reason}); the agent stays on its machine"
            ) from None

    await db.refresh(agent)
    agent.placed_on_machine_id = target_id
    agent.actual_state = "stopped"
    agent.pid = None
    agent.lifecycle_lease_token = None
    agent.lifecycle_lease_expires_at = None
    agent.lifecycle_delivery_state = "stopped"
    agent.unavailable_code = None
    agent.unavailable_detail = None
    agent.unavailable_since = None
    db.add(
        ActivityLog(
            agent_id=agent.id,
            event_type="agent_machine_changed",
            details={
                "from": previous,
                "to": target_id,
                "by_user_id": identity.id if identity.kind == "user" else None,
                **(
                    {"moved_files": {"count": moved.files, "archive_bytes": moved.archive_bytes,
                                     "skipped": moved.skipped}}
                    if moved is not None else {}
                ),
            },
        )
    )
    await db.commit()

    if was_running:
        await lifecycle.request_start(agent_id)
    await db.refresh(agent)
    return await _agent_out(request, db, agent)


async def _wait_until_stopped(request: Request, agent_id: str, timeout: float = 30.0) -> bool:
    """#915 — wait for the old machine to report the agent stopped."""
    factory = request.app.state.session_factory
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        async with factory() as session:
            state = await session.scalar(select(Agent.actual_state).where(Agent.id == agent_id))
        if state in {"stopped", "crashed", "idle", None}:
            return True
        if asyncio.get_running_loop().time() >= deadline:
            return False
        await asyncio.sleep(0.25)


@router.get("/{agent_id}/machine/move-preview", response_model=MovePreviewOut)
async def preview_machine_move(
    agent_id: str,
    request: Request,
    machine_id: str = Query(min_length=1, max_length=64),
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """#915 — what moving the agent to ``machine_id`` would carry."""
    agent = await db.get(Agent, agent_id)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")
    machine = await db.get(Machine, machine_id)
    if machine is None:
        raise HTTPException(404, "Selected machine not found")
    plan = await moves.preview(request, db, agent, machine)
    return MovePreviewOut(**plan.__dict__)


# ── agent_files CRUD ────────────────────────────────────────────────
#
# These endpoints back the admin UI's per-agent file editor: list
# what's on disk, upsert individual files (skills, engine config),
# delete files. The materializer reconciles whatever we commit here
# on the next spawn — no separate "sync to disk" call needed.


@router.get("/{agent_id}/files", response_model=list[AgentFileOut])
async def list_agent_files(
    agent_id: str,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Return every ``AgentFile`` row for an agent, sorted by path.

    Empty list is a valid response for a freshly-created agent
    that has not yet had any files attached.
    """
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    rows = (
        (
            await db.execute(
                select(AgentFile)
                .where(AgentFile.agent_id == agent_id)
                .order_by(AgentFile.path)
            )
        )
        .scalars()
        .all()
    )
    return list(rows)


@router.put("/{agent_id}/files", response_model=AgentFileOut)
async def upsert_agent_file(
    agent_id: str,
    body: AgentFileUpsert,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Create or update a single file under an agent.

    ``PUT`` semantics: whatever content the caller sends replaces
    whatever was there before at the same path. The unique
    ``(agent_id, path)`` constraint guarantees upsert-by-path.
    """
    try:
        validate_agent_file_path(body.path)
    except AgentFilePathError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"invalid file path {body.path!r}: {exc}",
        )

    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    from anygarden.instructions.service import is_instruction_path, write_instructions

    if is_instruction_path(body.path):
        # #908 — skills are instructions: written to the agent's machine
        # when it keeps them on disk, with a revision either way.
        await write_instructions(
            db,
            request.app.state.machine_bus,
            agent,
            operation="write_skill",
            path=body.path,
            text=body.content,
            by_user_id=identity.id if identity.kind == "user" else None,
        )
        written = (
            await db.execute(
                select(AgentFile).where(
                    AgentFile.agent_id == agent_id, AgentFile.path == body.path
                )
            )
        ).scalar_one()
        await db.refresh(written)
        return written

    existing = (
        await db.execute(
            select(AgentFile).where(
                AgentFile.agent_id == agent_id,
                AgentFile.path == body.path,
            )
        )
    ).scalar_one_or_none()

    if existing is None:
        row = AgentFile(agent_id=agent_id, path=body.path, content=body.content)
        db.add(row)
    else:
        existing.content = body.content
        row = existing

    await db.commit()
    await db.refresh(row)
    return row


@router.delete("/{agent_id}/files", status_code=200)
async def delete_agent_file(
    agent_id: str,
    body: AgentFileDelete,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Delete a single ``AgentFile`` row by path.

    Returns 404 if the file does not exist; 400 if the path is
    invalid (which would have been impossible to store in the
    first place — the check is a safety net).
    """
    try:
        validate_agent_file_path(body.path)
    except AgentFilePathError as exc:
        raise HTTPException(
            status_code=400,
            detail=f"invalid file path {body.path!r}: {exc}",
        )

    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    existing = (
        await db.execute(
            select(AgentFile).where(
                AgentFile.agent_id == agent_id,
                AgentFile.path == body.path,
            )
        )
    ).scalar_one_or_none()
    if existing is None:
        raise HTTPException(status_code=404, detail="File not found")

    from anygarden.instructions.service import is_instruction_path, write_instructions

    if is_instruction_path(body.path):
        await write_instructions(
            db,
            request.app.state.machine_bus,
            agent,
            operation="delete_skill",
            path=body.path,
            by_user_id=identity.id if identity.kind == "user" else None,
        )
        return {"deleted": True, "path": body.path}

    await db.delete(existing)
    await db.commit()
    return {"deleted": True, "path": body.path}


@router.get("", response_model=list[AgentOut])
async def list_agents(
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """List all agents."""
    result = await db.execute(select(Agent).order_by(Agent.created_at))
    return await _agents_out(request, db, list(result.scalars().all()))


@router.get("/{agent_id}", response_model=AgentOut)
async def get_agent(
    agent_id: str,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Return a single agent by id.

    #237 surfaced the need for a single-agent read path so the admin UI
    can fetch ``memory_md`` in isolation. The same endpoint also keeps
    callers from having to scan ``list_agents`` for one row.
    """
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")
    return await _agent_out(request, db, agent)


class EngineInfo(BaseModel):
    engine: str
    machine_count: int
    deprecated: bool = False
    deprecation_note: Optional[str] = None


@router.get("/engines/available", response_model=list[EngineInfo])
async def list_available_engines(
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Return engines that have at least one online machine supporting them."""
    from sqlalchemy import func

    stmt = (
        select(
            MachineEngine.engine,
            func.count(Machine.id).label("machine_count"),
        )
        .join(Machine, Machine.id == MachineEngine.machine_id)
        .where(Machine.status == "online")
        .group_by(MachineEngine.engine)
        .order_by(MachineEngine.engine)
    )
    rows = (await db.execute(stmt)).all()
    infos: list[EngineInfo] = []
    for row in rows:
        if removed_engine_error(row.engine):
            continue
        entry = get_engine_entry(row.engine)
        infos.append(
            EngineInfo(
                engine=row.engine,
                machine_count=row.machine_count,
                deprecated=entry.deprecated if entry else False,
                deprecation_note=entry.deprecation_note if entry else None,
            )
        )
    return infos


class EngineModelOut(BaseModel):
    id: str
    label: str
    reasoning_levels: list[str]
    # Model catalog provenance retained for API compatibility.
    source: str = "builtin"


class EngineCatalogOut(BaseModel):
    engine: str
    default_model: str
    models: list[EngineModelOut]
    reasoning_levels: list[str]
    deprecated: bool = False
    deprecation_note: Optional[str] = None
    # #687 — exact CLI versions the adapter accepts (empty = no gate).
    supported_versions: list[str] = []


@router.get("/engines/{engine}/models", response_model=EngineCatalogOut)
async def get_engine_models(
    engine: str,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Return the model catalog for ``engine``.

    The ``reasoning_levels`` on each model narrow the engine-level
    levels. When a model's ``reasoning_levels`` is empty, the
    engine-level list applies. Clients should union them as needed.

    """
    entry = get_engine_entry(engine)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"Unknown engine: {engine}")

    models: list[EngineModelOut] = [
        EngineModelOut(
            id=m.id,
            label=m.label,
            reasoning_levels=list(m.reasoning_levels),
            source="builtin",
        )
        for m in entry.models
    ]

    return EngineCatalogOut(
        engine=entry.engine,
        default_model=entry.default_model,
        models=models,
        reasoning_levels=list(entry.reasoning_levels),
        deprecated=entry.deprecated,
        deprecation_note=entry.deprecation_note,
        supported_versions=list(entry.supported_versions),
    )


@router.post("/{agent_id}/stop", status_code=200)
async def stop_agent(
    agent_id: str,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Stop a running agent (keeps the agent record and room assignments)."""
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    if agent.actual_state not in ("running", "starting", "pending"):
        return {"id": agent.id, "actual_state": agent.actual_state}

    lifecycle = request.app.state.agent_lifecycle
    # request_stop commits desired_state/actual_state through its own
    # session; writing them again here only repeats that write (#772).
    await lifecycle.request_stop(agent.id)
    await db.refresh(agent)
    return {"id": agent.id, "actual_state": agent.actual_state}


@router.delete("/{agent_id}", status_code=200)
async def delete_agent(
    agent_id: str,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Stop and fully remove an agent from the database."""
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    from anygarden.db.native_invocation_models import NativeInvocationAccounting

    dm_ids = select(Room.id).join(Participant, Participant.room_id == Room.id).where(
        Participant.agent_id == agent_id, Room.is_dm.is_(True),
    )
    if await db.scalar(select(NativeInvocationAccounting.id).where(or_(
        NativeInvocationAccounting.agent_id == agent_id,
        NativeInvocationAccounting.room_id.in_(dm_ids),
    )).limit(1)):
        raise HTTPException(status_code=409, detail={
            "code": "NATIVE_INVOCATION_HISTORY_DELETE_FORBIDDEN",
            "detail": "Recorded invocation history must be retained; stop the agent instead of deleting it",
        })

    # Stop if running
    lifecycle = request.app.state.agent_lifecycle
    if agent.actual_state in ("running", "starting", "pending"):
        await lifecycle.request_stop(agent.id)
    # Issue #369 — evict the per-agent token cache even when the
    # agent wasn't running. ``request_stop`` only fires on the
    # active-state branch, so a delete on an already-stopped agent
    # would leave a stale cache entry behind otherwise.
    lifecycle.evict_token(agent.id)

    # Locate the agent's DM rooms BEFORE wiping its Participant rows —
    # once the agent/user Participant link is gone we can't tell which
    # DM belonged to this agent. A DM here is any ``is_dm=True`` room
    # the agent currently participates in; there is normally exactly
    # one (auto-created at agent create time). Cascading FKs on Room
    # handle Participants / Messages / Tasks, so ``db.delete(room)``
    # is enough.
    dm_rooms = (
        (
            await db.execute(
                select(Room)
                .join(Participant, Participant.room_id == Room.id)
                .where(Participant.agent_id == agent_id, Room.is_dm.is_(True))
            )
        )
        .scalars()
        .all()
    )

    # Capture callers before CASCADE removes the target's incoming links.
    affected_rooms = await roster_room_ids_for_agent(
        db, agent_id=agent_id, include_link_sources=True,
    )

    # Clean up related records and delete agent
    memberships = list(
        (await db.execute(select(Participant).where(Participant.agent_id == agent_id)))
        .scalars()
        .all()
    )
    for membership in memberships:
        await release_participant_tasks(
            db,
            room_id=membership.room_id,
            participant_id=membership.id,
        )
    await db.execute(delete(Participant).where(Participant.agent_id == agent_id))
    await db.execute(delete(AgentToken).where(AgentToken.agent_id == agent_id))
    for room in dm_rooms:
        await db.delete(room)
    await db.delete(agent)
    await db.commit()
    manager = getattr(request.app.state, "connection_manager", None)
    if manager is not None and affected_rooms:
        remaining = (await db.scalars(select(Room.id).where(Room.id.in_(affected_rooms)))).all()
        for room_id in remaining:
            await broadcast_roster(manager, db, room_id=room_id)
    return {"deleted": True}


# ── #908 instruction revisions ─────────────────────────────────────


class InstructionRevisionOut(BaseModel):
    revision: int
    source: str
    by_user_id: Optional[str] = None
    restored_from: Optional[int] = None
    context: Optional[dict] = None
    """Why the revision was made, e.g. a campaign retrospective's
    ``{campaign_id, attempt_id, rationale}`` (#930)."""
    agents_md: str
    skills: dict[str, str]
    created_at: datetime
    model_config = {"from_attributes": True}


@router.get(
    "/{agent_id}/instructions/revisions",
    response_model=list[InstructionRevisionOut],
)
async def list_instruction_revisions(
    agent_id: str,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """#908 — accepted versions of the agent's instructions, newest first."""
    from anygarden.instructions.service import list_revisions

    if await db.get(Agent, agent_id) is None:
        raise HTTPException(status_code=404, detail="Agent not found")
    return await list_revisions(db, agent_id)


@router.post(
    "/{agent_id}/instructions/revisions/{revision}/restore",
    response_model=AgentOut,
)
async def restore_instruction_revision(
    agent_id: str,
    revision: int,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """#908 — make an earlier version the current instructions again.

    Recorded as a new revision. The agent restarts so the restored
    instructions apply.
    """
    from anygarden.db.models import AgentInstructionRevision
    from anygarden.instructions.service import Snapshot, write_instructions

    agent = await db.get(Agent, agent_id)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")
    stored = (
        await db.execute(
            select(AgentInstructionRevision).where(
                AgentInstructionRevision.agent_id == agent_id,
                AgentInstructionRevision.revision == revision,
            )
        )
    ).scalar_one_or_none()
    if stored is None:
        raise HTTPException(status_code=404, detail="Revision not found")
    await write_instructions(
        db,
        request.app.state.machine_bus,
        agent,
        operation="replace",
        replacement=Snapshot(stored.agents_md, dict(stored.skills or {})),
        restored_from=revision,
        by_user_id=identity.id if identity.kind == "user" else None,
    )
    await request.app.state.agent_lifecycle.bump_generation(agent_id)
    await db.refresh(agent)
    return await _agent_out(request, db, agent)


# ── Agent start/restart ─────────────────────────────────────────────


@router.post("/{agent_id}/start", status_code=200)
async def start_agent(
    agent_id: str,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Start or restart an agent."""
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    error = (
        removed_engine_error(agent.engine)
        or pi_provider_error(agent.engine, agent.provider)
    )
    if error:
        raise HTTPException(status_code=422, detail=error)
    if agent.placed_on_machine_id is None and agent.unavailable_code == MACHINE_REMOVED:
        raise HTTPException(
            status_code=409,
            detail="The agent's machine was deleted; choose a machine before starting it",
        )

    if agent.engine == "pi-cli" and not agent.base_url:
        from anygarden.engines.pi_auth import CAPABILITY, build_pi_native_engine_secrets
        from anygarden.scheduler.placement import (
            NoSuitableMachineError,
            select_machine_for,
        )

        try:
            service = getattr(request.app.state, "mcp_template_service", None)
            await build_pi_native_engine_secrets(db, agent, getattr(service, "_secrets", None))
            await select_machine_for(
                agent.engine, db, request.app.state.machine_bus,
                required_control_capabilities={CAPABILITY},
                exclude_agent_id=agent.id,
                machine_id=agent.placed_on_machine_id,
            )
        except (ValueError, NoSuitableMachineError):
            raise HTTPException(422, "Pi provider credential or compatible machine unavailable; add an API key in agent settings") from None

    if agent.base_url or agent.api_protocol or agent.credential_ref:
        from anygarden.engines.endpoints import build_direct_engine_secrets
        from anygarden.scheduler.placement import (
            NoSuitableMachineError,
            select_machine_for,
        )

        try:
            service = getattr(request.app.state, "mcp_template_service", None)
            await build_direct_engine_secrets(
                db, agent, getattr(service, "_secrets", None)
            )
            await select_machine_for(
                agent.engine,
                db,
                request.app.state.machine_bus,
                required_control_capabilities={"direct_endpoint_v1"},
                exclude_agent_id=agent.id,
                machine_id=agent.placed_on_machine_id,
            )
        except (ValueError, NoSuitableMachineError):
            raise HTTPException(
                422,
                "Direct endpoint configuration, credential or compatible machine unavailable",
            ) from None

    # Check agent has rooms assigned
    room_result = await db.execute(
        select(Participant).where(Participant.agent_id == agent_id)
    )
    if not room_result.scalars().first():
        raise HTTPException(status_code=400, detail="Agent has no rooms assigned")

    lifecycle = request.app.state.agent_lifecycle

    # If running/starting/stopping, stop first
    if agent.actual_state in ("running", "starting", "stopping"):
        await lifecycle.request_stop(agent.id)

    # Reset to pending. The placement is kept (#907): a restart runs on the
    # same machine, and only an explicit move changes it.
    agent.actual_state = "pending"
    agent.desired_state = "running"
    agent.pid = None
    agent.lifecycle_lease_token = None
    agent.lifecycle_lease_expires_at = None
    agent.lifecycle_delivery_state = "released"
    await db.commit()

    await lifecycle.request_start(agent.id)

    await db.refresh(agent)
    return await _agent_out(request, db, agent)


# ── Agent room management ───────────────────────────────────────────


class AgentRoomAdd(BaseModel):
    room_id: str


class AgentRoomOut(BaseModel):
    room_id: str
    room_name: str = ""
    role: str
    # Surfaced so the admin UI can hide DM rooms from the "Manage
    # rooms" dialog — the DM is a fixed 1:1 channel and showing it
    # alongside regular rooms invites admins to accidentally detach
    # it. Keeping it in the payload (rather than filtering
    # server-side) lets other callers keep seeing DM rooms if they
    # need to.
    is_dm: bool = False


@router.get("/{agent_id}/rooms", response_model=list[AgentRoomOut])
async def list_agent_rooms(
    agent_id: str,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """List rooms an agent is a participant of, with room names."""
    from anygarden.db.models import Room

    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    result = await db.execute(
        select(Participant, Room.name, Room.is_dm)
        .join(Room, Room.id == Participant.room_id)
        .where(Participant.agent_id == agent_id, Room.archived_at.is_(None))
    )
    return [
        AgentRoomOut(
            room_id=p.room_id,
            room_name=name or "",
            role=p.role,
            is_dm=is_dm,
        )
        for p, name, is_dm in result.all()
    ]


@router.post("/{agent_id}/rooms", status_code=201, response_model=AgentRoomOut)
async def add_agent_room(
    agent_id: str,
    body: AgentRoomAdd,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Add an agent to a room. Triggers start if agent is idle."""
    await require_capability(
        db,
        room_id=body.room_id,
        identity=identity,
        capability=Capability.MEMBER_MANAGE,
    )

    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    # Explicit duplicate check stays *before* ``ensure_agent_in_room``.
    # The helper is idempotent (returns the existing row when called
    # twice) which is the right semantics for ``POST /participants``
    # but the admin API contract here is "409 on repeat add" — the
    # frontend's confirmation UX depends on that distinct error code.
    existing = await db.execute(
        select(Participant).where(
            Participant.agent_id == agent_id,
            Participant.room_id == body.room_id,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=409, detail="Agent already in room")

    # #227 — route through ``ensure_agent_in_room`` so this endpoint
    # shares the JoinRoomOut fan-out and drop-observability with
    # ``POST /rooms/{id}/participants``. Before #227 the two paths
    # diverged: the agents-API route inserted the row directly and
    # skipped the WS notification entirely, meaning the agent's
    # SDK *never* heard about the new room until process restart
    # even for dormant agents that got redispatched via request_start
    # immediately after.
    manager = getattr(request.app.state, "connection_manager", None)
    await ensure_agent_in_room(
        db,
        manager,
        room_id=body.room_id,
        agent_id=agent_id,
        role="member",
    )

    # #227 — single dispatch policy shared with ``rooms/router.py``:
    # ``on_room_added`` decides between ``request_start`` (dormant
    # agents, including the 2026-04-12 "서브에이전트1/2" pending case)
    # and ``bump_generation`` (running/starting agents — the bug this
    # issue fixes: the machine re-spawns with refreshed ``--room``
    # args instead of relying on the silently-droppable WS push).
    lifecycle = getattr(request.app.state, "agent_lifecycle", None)
    if lifecycle is not None:
        if agent.actual_state in ("idle", "stopped", "crashed", "pending"):
            # Preserve the pre-#227 eager state flip so the admin UI
            # reflects the new desired/pending pair before the
            # machine's first heartbeat. ``request_start`` would do
            # this itself but only after the placement query — the
            # flip here keeps the UX snappy.
            agent.actual_state = "pending"
            agent.desired_state = "running"
            await db.commit()
        await lifecycle.on_room_added(agent.id)
        await db.refresh(agent)

    room = (
        await db.execute(select(Room).where(Room.id == body.room_id))
    ).scalar_one_or_none()
    return AgentRoomOut(
        room_id=body.room_id, room_name=room.name if room else "", role="member"
    )


@router.delete("/{agent_id}/rooms/{room_id}", status_code=200)
async def remove_agent_room(
    agent_id: str,
    room_id: str,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Remove an agent from a room. Stops the agent if no rooms left."""
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.MEMBER_MANAGE,
    )

    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    # Find and delete the participation
    result = await db.execute(
        select(Participant).where(
            Participant.agent_id == agent_id,
            Participant.room_id == room_id,
        )
    )
    participant = result.scalar_one_or_none()
    if participant is None:
        raise HTTPException(status_code=404, detail="Agent not in room")

    await release_participant_tasks(
        db,
        room_id=room_id,
        participant_id=participant.id,
    )
    await db.delete(participant)
    await db.commit()

    # #732 — the peers left in the room still list this agent.
    manager = getattr(request.app.state, "connection_manager", None)
    await broadcast_roster(manager, db, room_id=room_id)

    # Check if agent has any remaining rooms
    remaining = await db.execute(
        select(Participant).where(Participant.agent_id == agent_id)
    )
    if not remaining.scalars().first():
        # No rooms left — stop the agent
        if agent.actual_state in ("running", "starting", "pending"):
            lifecycle = request.app.state.agent_lifecycle
            await lifecycle.request_stop(agent.id)

    return {"removed": True}


# ── Per-agent DMs (#237) ────────────────────────────────────────────
#
# The admin UI's sidebar renders a tree ``Agent → DM[]`` so users can
# split a long-running conversation into multiple rooms (cold-start
# SDK sessions per room). Each DM is a normal ``Room`` with
# ``is_dm=True`` and ``representative_agent_id`` pointing at the
# agent, plus two Participant rows (caller + agent). Creation is
# triggered by the sidebar's "+ 새 대화" button in the AgentNode.


class AgentDMCreate(BaseModel):
    """Body for ``POST /agents/{id}/dms``.

    ``name`` is optional — if the caller omits it the server mints
    ``"DM: <agent.name> #<N>"`` where N is the count of the caller's
    existing DMs with this agent + 1. Always returning a unique name
    keeps the sidebar reading cleanly when it renders the tree.
    """

    name: Optional[str] = None


@router.post("/{agent_id}/dms", status_code=status.HTTP_201_CREATED)
async def create_agent_dm(
    agent_id: str,
    body: AgentDMCreate,
    request: Request,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Create a new DM room bound to ``agent_id``.

    Mirrors the auto-DM path in ``create_agent`` but never consults /
    reuses an existing DM: each call yields a fresh room with a fresh
    SDK session. The caller is added as ``owner`` so they can later
    toggle ephemeral / rename / delete without needing the global
    admin claim.

    Returns the room payload in the same shape the sidebar expects
    (matches ``RoomOut`` shape). ``representative_agent_id`` is always
    populated so the list filter at
    ``GET /api/v1/rooms?is_dm=true&representative_agent_id=<id>`` picks
    it up immediately.
    """
    result = await db.execute(select(Agent).where(Agent.id == agent_id))
    agent = result.scalar_one_or_none()
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found")

    # Auto-name from existing DM count when caller omits ``name``.
    if body.name:
        dm_name = body.name
    else:
        existing = (
            (
                await db.execute(
                    select(Room)
                    .where(Room.is_dm.is_(True))
                    .where(Room.representative_agent_id == agent_id)
                    .join(Participant, Participant.room_id == Room.id)
                    .where(Participant.user_id == identity.id)
                )
            )
            .scalars()
            .all()
        )
        dm_name = f"DM: {agent.name} #{len(existing) + 1}"

    # #1073 — shared with the master chat, which makes the same DM for
    # users who cannot call this admin-only route.
    room = await create_dm_room(
        db, request, user_id=identity.id, agent_id=agent_id, name=dm_name
    )

    await db.commit()
    await db.refresh(room)
    return {
        "id": room.id,
        "project_id": room.project_id,
        "name": room.name,
        "description": room.description,
        "parent_room_id": room.parent_room_id,
        "is_dm": room.is_dm,
        "representative_agent_id": room.representative_agent_id,
        "context_window_enabled": room.context_window_enabled,
        "ephemeral": room.ephemeral,
    }


# ── Activity log ───────────────────────────────────────────────────


class ActivityLogOut(BaseModel):
    id: str
    agent_id: str
    event_type: str
    timestamp: str
    # #222 — exposed so the client can group rows by turn without
    # parsing the ``details`` JSON. Null for system events
    # (start_requested / stop_requested / state_changed / ...) that
    # don't belong to any particular request lifecycle.
    request_id: str | None = None
    # #447 — turn outcome (ok/failed/timeout/cancelled/rejected) and the
    # engine that ran it, promoted to first-class columns so clients can
    # filter without parsing ``details``. Null for system events and
    # pre-#447 rows.
    outcome: str | None = None
    engine: str | None = None
    details: dict | None = None


# ── Per-agent task aggregation (#266) ─────────────────────────────


class AgentTaskOut(BaseModel):
    """Task row enriched with its originating room — backs the 2차 뷰
    in the agent profile (plan §3.1, Step 9). Mirrors ``TaskOut`` fields
    plus ``room_name`` so the frontend can render room-name chips
    without a second round-trip."""

    id: str
    room_id: str
    room_name: str
    title: str
    status: str
    assignee_participant_id: Optional[str] = None
    created_by: Optional[str] = None
    created_at: str
    source_message_id: Optional[str] = None
    source_thread_root_id: Optional[str] = None


@router.get("/{agent_id}/tasks", response_model=list[AgentTaskOut])
async def list_agent_tasks(
    agent_id: str,
    status: Optional[str] = None,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Return every task assigned to *agent_id* across all rooms.

    Joins ``tasks`` to ``participants`` on ``assignee_participant_id``
    and filters by ``participants.agent_id``. Unassigned tasks (the
    NULL assignee path) are excluded by construction — the join key
    is the assignee. Phase 1 권한: admin-only (plan §3.2 결정 3).
    """
    stmt = (
        select(Task, Room.name)
        .join(Participant, Task.assignee_participant_id == Participant.id)
        .join(Room, Task.room_id == Room.id)
        .where(Participant.agent_id == agent_id)
        .order_by(Task.created_at)
    )
    if status:
        stmt = stmt.where(Task.status == status)
    rows = (await db.execute(stmt)).all()
    titles = await render_titles(
        db, [task.title for task, _ in rows],
        visible_room_ids=await accessible_room_ids(db, identity=identity, scope="agents.tasks"),
    )
    results: list[AgentTaskOut] = []
    for (task, room_name), title in zip(rows, titles, strict=True):
        results.append(
            AgentTaskOut(
                id=task.id,
                room_id=task.room_id,
                room_name=room_name,
                title=title,
                status=task.status,
                assignee_participant_id=task.assignee_participant_id,
                created_by=task.created_by,
                created_at=task.created_at.isoformat(),
                source_message_id=task.source_message_id,
                source_thread_root_id=await source_thread_root_id(db, task),
            )
        )
    return results


# Terminal statuses are the only ones an admin can sweep for an agent.
# Active states (todo/in_progress/blocked) are owned by the agent runtime
# and clearing them out from under the loop is a recipe for stuck work.
# (#320 plan §3.1)
_TERMINAL_TASK_STATUSES = frozenset({"done", "failed"})


@router.delete("/{agent_id}/tasks")
async def bulk_delete_agent_tasks(
    agent_id: str,
    status: str,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Delete every terminal-state task assigned to *agent_id*.

    Powers the "Clear all" button on the agent settings Tasks panel
    (#320). Same join contract as ``list_agent_tasks`` — scoped by
    ``assignee_participant_id`` → ``Participant.agent_id`` — so the
    sweep never touches another agent's rows in the same room. Only
    terminal statuses (``done``, ``failed``) are accepted; active states
    are rejected at the boundary with 400.
    """
    if status not in _TERMINAL_TASK_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=(
                "status must be one of: " + ", ".join(sorted(_TERMINAL_TASK_STATUSES))
            ),
        )

    # Two-step delete keeps us inside SQLAlchemy's "no synchronize-able
    # delete with a join" guarantee on SQLite — resolve the IDs first,
    # then delete by primary key.
    id_stmt = (
        select(Task.id)
        .join(Participant, Task.assignee_participant_id == Participant.id)
        .where(Participant.agent_id == agent_id)
        .where(Task.status == status)
        .where(Task.source_message_id.is_(None))
        .where(Task.is_silent.is_(False))
    )
    target_ids = list((await db.execute(id_stmt)).scalars().all())
    if target_ids:
        # Scheduled run keys must survive housekeeping so replaying a
        # consumed slot cannot recreate work or lose verification history.
        await db.execute(update(Task).where(
            Task.id.in_(target_ids), Task.goal_id.isnot(None),
        ).values(is_silent=True))
        await db.execute(delete(Task).where(
            Task.id.in_(target_ids), Task.goal_id.is_(None),
        ))
        await db.commit()
    return {"deleted_count": len(target_ids)}


@router.get("/{agent_id}/activity", response_model=list[ActivityLogOut])
async def get_agent_activity(
    agent_id: str,
    identity: Annotated[Identity, Depends(get_admin_identity)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    outcome: str | None = None,
    engine: str | None = None,
    request_id: str | None = None,
    before_timestamp: datetime | None = None,
    before_id: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
    after_timestamp: datetime | None = None,
    after_id: Annotated[str | None, Query(max_length=36)] = None,
):
    """Return activity as a backwards-compatible list, with keyset pagination.

    Default and ``before_timestamp`` + ``before_id`` use descending time/ID;
    ``after_timestamp`` + ``after_id`` use ascending time/ID for lossless
    incremental catch-up. Boundaries are exclusive and must be supplied as
    pairs; before and after cannot be combined. An empty after_id replays the
    boundary timestamp, allowing clients to deduplicate same-time arrivals.
    See docs/activity-history.md for the complete cursor contract.
    """
    before = before_timestamp is not None or before_id is not None
    after = after_timestamp is not None or after_id is not None
    if (
        (before_timestamp is None) != (before_id is None)
        or (after_timestamp is None) != (after_id is None)
        or (before and after)
    ):
        raise HTTPException(status_code=422, detail="Supply one complete activity cursor pair")
    timestamp = before_timestamp if before else after_timestamp
    if timestamp is not None:
        if timestamp.tzinfo is None:
            raise HTTPException(
                status_code=422, detail="Activity cursor timestamp must include a timezone"
            )
        timestamp = timestamp.astimezone(UTC)
    stmt = (
        select(ActivityLog)
        .where(ActivityLog.agent_id == agent_id)
        .order_by(
            ActivityLog.timestamp.asc() if after else ActivityLog.timestamp.desc(),
            ActivityLog.id.asc() if after else ActivityLog.id.desc(),
        )
        .limit(limit)
    )
    if request_id is not None:
        turn = await db.get(AgentTurn, request_id)
        if turn is None or turn.agent_id != agent_id or turn.room_id not in await accessible_room_ids(
            db, identity=identity, scope="turns.activity"
        ):
            raise HTTPException(404, "Turn not available")
        stmt = stmt.where(
            ActivityLog.request_id == request_id,
            or_(ActivityLog.room_id == turn.room_id, ActivityLog.room_id.is_(None)),
        )
    if before:
        stmt = stmt.where(
            or_(
                ActivityLog.timestamp < timestamp,
                and_(ActivityLog.timestamp == timestamp, ActivityLog.id < before_id),
            )
        )
    elif after:
        stmt = stmt.where(
            or_(
                ActivityLog.timestamp > timestamp,
                and_(ActivityLog.timestamp == timestamp, ActivityLog.id > after_id),
            )
        )
    if outcome is not None:
        stmt = stmt.where(ActivityLog.outcome == outcome)
    if engine is not None:
        stmt = stmt.where(ActivityLog.engine == engine)
    rows = (await db.execute(stmt)).scalars().all()
    return [
        ActivityLogOut(
            id=r.id,
            agent_id=r.agent_id,
            event_type=r.event_type,
            timestamp=r.timestamp.replace(tzinfo=r.timestamp.tzinfo or UTC)
            .astimezone(UTC)
            .isoformat(timespec="microseconds"),
            request_id=r.request_id,
            outcome=r.outcome,
            engine=r.engine,
            details=r.details,
        )
        for r in rows
    ]
