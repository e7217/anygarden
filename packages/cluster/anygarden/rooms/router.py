"""REST endpoints for Room CRUD — ``/api/v1/rooms``."""

from __future__ import annotations

import asyncio
import mimetypes
from datetime import UTC, datetime
from typing import Optional
from urllib.parse import quote

import structlog
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Request,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, field_validator
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from anygarden.auth.dependencies import Identity, GuestClaims
from anygarden.api.v1.agents import ActivityLogOut
from anygarden.db.models import (
    ActivityLog,
    Agent,
    Participant,
    Project,
    Room,
    RoomArtifact,
    RoomSharedFile,
    User,
    WorkspaceAttachment,
)
from anygarden.dependencies import (
    forbid_guest,
    get_admin_identity,
    get_current_identity,
    get_db,
)
from anygarden.rooms import (
    artifacts as artifacts_service,
    shared_files as shared_files_service,
)
from anygarden.rooms import artifact_storage
from anygarden.rooms.authorization import (
    Capability,
    accessible_room_ids,
    require_capability,
    validate_room_role,
)
from anygarden.rooms.file_storage import FileTooLargeError
from anygarden.rooms.membership import add_user_to_room, ensure_agent_in_room
from anygarden.rooms.roster import broadcast_roster
from anygarden.rooms.service import (
    create_sub_room,
    reorder_pinned_rooms,
    set_room_pinned,
)
from anygarden.rooms.shared_files import (
    InvalidFilenameError,
    UnsupportedMimeError,
)
from anygarden.rooms.unread import compute_has_updates_map, mark_room_read

logger = structlog.get_logger(__name__)

router = APIRouter(prefix="/api/v1/rooms", tags=["rooms"])


# -- Request / Response schemas -----------------------------------------------


class RoomCreate(BaseModel):
    project_id: str
    name: str
    description: Optional[str] = None
    parent_room_id: Optional[str] = None
    is_dm: bool = False


class ParticipantAdd(BaseModel):
    user_id: Optional[str] = None
    agent_id: Optional[str] = None
    role: str = "member"

    _check_role = field_validator("role")(validate_room_role)


class SubRoomCreate(BaseModel):
    name: str
    description: Optional[str] = None
    participants: list[str] = []
    is_dm: bool = False
    creator_participant_id: str


class WorkspaceAttachmentSummary(BaseModel):
    id: str
    workspace_id: str
    label: str
    agent_id: str
    mode: str
    epoch: int
    expires_at: datetime


class SharedChannelBinding(BaseModel):
    authority_node_id: str
    channel_id: str


class RoomOut(BaseModel):
    shared_channel: SharedChannelBinding | None = None
    id: str
    # #179 — DM rooms live outside any project (``project_id=NULL``) so
    # they cannot be cascade-deleted alongside an arbitrary project.
    # Regular rooms always carry a project id; this is only None for DMs.
    project_id: Optional[str] = None
    name: str
    description: Optional[str] = None
    parent_room_id: Optional[str] = None
    is_dm: bool
    representative_agent_id: Optional[str] = None
    # Caller-specific sidebar pin state (#47). Populated by
    # ``list_rooms`` for registered users; guests and agent callers
    # always see ``pinned=False`` / ``sort_order=None`` because the
    # sidebar doesn't apply to them.
    pinned: bool = False
    sort_order: Optional[int] = None
    # Caller-specific unread-update bit (#385). This is intentionally
    # a boolean, not a count: the sidebar only needs to show whether
    # the room has activity since the user's last read cursor.
    has_updates: bool = False
    # #148 — when True the server stamps ``metadata.ingest_only=True``
    # on ambient (un-addressed) broadcasts so peer agents pick up the
    # text as background context. Part 1 only surfaces storage; Part 3
    # wires the broadcast-side logic. #225 flipped the default to True
    # (migration 028); the PATCH field is admin-only.
    context_window_enabled: bool = True
    # #237 — when True the WS welcome frame carries ``ephemeral=True``
    # so the agent's system_prompt gets a "do not write to memory/notes.md"
    # directive. Trust-model signal, not a hard FS guard (see plan §3.2).
    # Default False keeps legacy rooms behaving as before.
    ephemeral: bool = False
    # #266 — opt-in toggle for surfacing human participants in the
    # task assignee dropdown. Default False (agent-only assignment is
    # the primary mode). Surfaced here so the frontend can hide the
    # human group without a second round-trip.
    allow_human_assignment: bool = False
    visibility: str = "private"
    archived_at: Optional[datetime] = None
    archived_by: Optional[str] = None
    # Phase 5 — visible safety banner data. This deliberately exposes only
    # opaque IDs and a redacted machine-local label, never a host path.
    workspace_attachments: list[WorkspaceAttachmentSummary] = []
    model_config = {"from_attributes": True}


class ParticipantOut(BaseModel):
    id: str
    room_id: str
    user_id: Optional[str] = None
    agent_id: Optional[str] = None
    role: str
    display_name: str = ""
    kind: str = "user"
    description: str | None = None
    # True when the underlying User row is an anonymous guest. Lets
    # the client render a distinct "Guest" badge without having to
    # keep a separate kind value (the server would otherwise risk
    # breaking callers that assume kind ∈ {"user", "agent"}).
    is_anonymous: bool = False
    # Presence fields (#54). ``online`` tracks whether the participant
    # currently has an open WS subscription; ``last_seen_at`` exposes
    # the most recent liveness signal (WS disconnect or agent
    # heartbeat) so the UI can render "last seen N min ago" tooltips.
    # Defaulted so legacy clients that build ParticipantOut without
    # presence info keep working.
    online: bool = False
    last_seen_at: Optional[datetime] = None
    # Agent engine identifier (#102) — 'claude-code', 'codex',
    # 'gemini-cli', 'openhands', 'deep-agents', etc. Populated when
    # ``kind == 'agent'`` from the backing ``Agent.engine`` row; None
    # for user/guest rows. Drives the engine-mark badge on
    # ``EntityAvatar`` so non-admin viewers see it too — the
    # admin-gated ``useAgents()`` hook is not available to guests
    # or regular users.
    engine: Optional[str] = None
    # Issue #101 — agent avatar override (null/null for user rows).
    # Lets MessageBubble / ParticipantListPopover render the admin's
    # chosen emoji / lucide icon without a second lookup against
    # ``/api/v1/agents``.
    avatar_kind: Optional[str] = None
    avatar_value: Optional[str] = None
    # #1006 — "link": seated only to answer a linked question in a thread;
    # clients keep it for names but leave it out of member lists.
    joined_via: Optional[str] = None
    model_config = {"from_attributes": True}


class RoomDetailOut(RoomOut):
    participants: list[ParticipantOut] = []


class PinRoomBody(BaseModel):
    pinned: bool


class PinOrderBody(BaseModel):
    # Snapshot of the caller's pinned sidebar section in its new
    # order. Idempotent: resending the same list is a no-op. Only
    # room_ids that are currently pinned for the caller are renumbered.
    room_ids: list[str]


class PinOrderOut(BaseModel):
    pinned_room_ids: list[str]


class MarkReadOut(BaseModel):
    room_id: str
    last_read_message_seq: Optional[int] = None


# -- Endpoints ----------------------------------------------------------------


@router.post("", status_code=status.HTTP_201_CREATED, response_model=RoomOut)
async def create_room(
    body: RoomCreate,
    # Guests can't create rooms — see §11.5 permission matrix.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Create a new room in a project."""
    # Pre-check the project exists so a present-but-nonexistent
    # ``project_id`` surfaces as a clean 404 instead of leaking the
    # FK ``IntegrityError`` as a 500 (#472). The None guard keeps the
    # DM-room path (``project_id=NULL``) compatible.
    if body.project_id is not None:
        project = await db.get(Project, body.project_id)
        if project is None:
            raise HTTPException(status_code=404, detail="Project not found")

    room = Room(
        project_id=body.project_id,
        name=body.name,
        description=body.description,
        parent_room_id=body.parent_room_id,
        is_dm=body.is_dm,
    )
    db.add(room)
    await db.flush()

    if identity.kind == "user":
        db.add(Participant(room_id=room.id, user_id=identity.id, role="owner"))
    elif identity.kind == "agent":
        # Agents are always ordinary members even when they create the room;
        # they never gain membership, invite, visibility, or lifecycle admin.
        db.add(Participant(room_id=room.id, agent_id=identity.id, role="member"))

    await db.commit()
    await db.refresh(room)
    return room


@router.get("", response_model=list[RoomOut])
async def list_rooms(
    request: Request,
    project_id: Optional[str] = None,
    is_dm: Optional[bool] = None,
    representative_agent_id: Optional[str] = None,
    participant_agent_id: str | None = None,
    identity: Identity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    """List rooms, optionally filtered by project and/or DM status.

    For guests this returns at most the single room their JWT is
    bound to (§11.5 "다른 룸 조회 ❌"). Registered users still see
    the full tree the endpoint used to return — project-/dm-level
    filtering is unchanged.

    #237 — ``representative_agent_id`` filters to rooms that belong
    to a specific agent. Combined with ``is_dm=true`` this returns the
    caller's full DM list for that agent (sidebar multi-DM view).

    ``participant_agent_id`` narrows the caller's visible project rooms
    to rooms the agent participates in, regardless of its representative.
    """
    allowed_room_ids = await accessible_room_ids(
        db,
        identity=identity,
        scope="rooms.collection",
        channel_service=getattr(request.app.state, "channel_service", None),
        include_shared=True,
    )
    if not allowed_room_ids:
        return []
    # Archived rooms (including rooms the user deleted, #911) stay out of
    # listings; they remain readable by id.
    query = select(Room).where(
        Room.id.in_(allowed_room_ids), Room.archived_at.is_(None)
    )
    if identity.kind == "guest" and isinstance(identity.claims, GuestClaims):
        # Explicit room-id pin — even a spoofed ``project_id`` query
        # parameter cannot widen the result set beyond the JWT's
        # single-room binding.
        query = query.where(Room.id == identity.claims.room_id)
    if project_id is not None:
        query = query.where(Room.project_id == project_id)
    if is_dm is not None:
        query = query.where(Room.is_dm == is_dm)
    if representative_agent_id is not None:
        query = query.where(Room.representative_agent_id == representative_agent_id)
    if participant_agent_id is not None:
        # Keep the caller's read scope above. Agent membership only narrows
        # the set, and personal conversations use the separate DM filter.
        query = query.where(
            Room.is_dm.is_(False),
            Room.id.in_(
                select(Participant.room_id).where(
                    Participant.agent_id == participant_agent_id,
                )
            ),
        )
    query = query.distinct().order_by(Room.created_at)
    result = await db.execute(query)
    rooms = list(result.scalars().all())

    # Enrich with caller-specific pin state so the sidebar doesn't
    # need a second round-trip on every load. Only meaningful for
    # registered users — the other identity kinds keep the default
    # ``pinned=False``.
    pin_state: dict[str, tuple[bool, Optional[int]]] = {}
    has_updates: dict[str, bool] = {}
    if identity.kind == "user" and rooms:
        room_ids = [r.id for r in rooms]
        pin_result = await db.execute(
            select(
                Participant.room_id,
                Participant.pinned,
                Participant.sort_order,
            ).where(
                Participant.user_id == identity.id,
                Participant.room_id.in_(room_ids),
            )
        )
        for row in pin_result.all():
            pin_state[row[0]] = (bool(row[1]), row[2])
        has_updates = await compute_has_updates_map(
            db, user_id=identity.id, room_ids=room_ids
        )

    attachments: dict[str, list[WorkspaceAttachment]] = {}
    if rooms:
        for row in (
            await db.scalars(
                select(WorkspaceAttachment).where(
                    WorkspaceAttachment.room_id.in_([room.id for room in rooms]),
                    WorkspaceAttachment.state == "active",
                )
            )
        ).all():
            attachments.setdefault(row.room_id, []).append(row)

    from anygarden.shared_channels.models import ChannelStream

    shared_bindings = {
        row.local_room_id: SharedChannelBinding(
            authority_node_id=row.authority_node_id, channel_id=row.channel_id
        )
        for row in (await db.scalars(select(ChannelStream).where(
            ChannelStream.local_room_id.in_([room.id for room in rooms])
        ))).all()
    } if rooms else {}

    out: list[RoomOut] = []
    for r in rooms:
        pinned, sort_order = pin_state.get(r.id, (False, None))
        out.append(
            RoomOut(
                id=r.id,
                shared_channel=shared_bindings.get(r.id),
                project_id=r.project_id,
                name=r.name,
                description=r.description,
                parent_room_id=r.parent_room_id,
                is_dm=r.is_dm,
                representative_agent_id=r.representative_agent_id,
                pinned=pinned,
                sort_order=sort_order,
                has_updates=has_updates.get(r.id, False),
                context_window_enabled=r.context_window_enabled,
                ephemeral=r.ephemeral,
                visibility=r.visibility,
                archived_at=r.archived_at,
                archived_by=r.archived_by,
                workspace_attachments=[
                    WorkspaceAttachmentSummary(
                        id=attachment.id,
                        workspace_id=attachment.workspace_id,
                        label=attachment.workspace_label,
                        agent_id=attachment.agent_id,
                        mode=attachment.mode,
                        epoch=attachment.epoch,
                        expires_at=attachment.expires_at,
                    )
                    for attachment in attachments.get(r.id, [])
                ],
            )
        )
    return out


@router.post("/{room_id}/read", response_model=MarkReadOut)
async def mark_room_read_endpoint(
    room_id: str,
    request: Request,
    identity: Identity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
) -> MarkReadOut:
    """Mark the caller's room messages as read up to the latest seq."""
    if identity.kind != "user":
        raise HTTPException(status_code=403, detail="Only users can mark rooms read")

    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.SELF_STATE_WRITE,
        allow_shared=await _shared_self_state_access(db, request, identity, room_id),
    )

    seq = await mark_room_read(db, user_id=identity.id, room_id=room_id)
    if seq is None:
        participant = (
            await db.execute(
                select(Participant.id).where(
                    Participant.room_id == room_id,
                    Participant.user_id == identity.id,
                )
            )
        ).scalar_one_or_none()
        if participant is None:
            raise HTTPException(status_code=403, detail="Not a member of this room")

    await db.commit()
    return MarkReadOut(room_id=room_id, last_read_message_seq=seq)


@router.get("/{room_id}", response_model=RoomDetailOut)
async def get_room(
    room_id: str,
    request: Request,
    identity: Identity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    """Get room details including participants with display names.

    Guests may only read the room their JWT is bound to. We check
    the claim BEFORE the DB lookup so a guest can't learn whether
    an unrelated room id exists by comparing 403 vs 404.

    #593 — shared-channel-bound rooms open for **metadata-only** reads
    (this Room object) when the shared visibility predicate passes. Every
    sub-resource route (messages, threads, participants, settings, …) keeps
    the default 409 SHARED_CHANNEL_API_REQUIRED, so no new content path is
    created; message/thread content stays on the shared-channel snapshot
    API. Archived shared rooms reuse the ordinary archived handling.
    """
    channel_service = getattr(request.app.state, "channel_service", None)
    from anygarden.shared_channels.models import ChannelStream
    from anygarden.shared_channels.visibility import visible_shared_room_ids

    stream = (
        await db.scalars(
            select(ChannelStream).where(ChannelStream.local_room_id == room_id)
        )
    ).first()
    if stream is not None:
        visible = await visible_shared_room_ids(
            db,
            identity=identity,
            room_ids=frozenset({room_id}),
            channel_service=channel_service,
        )
        if room_id not in visible:
            # Fail closed like any other non-visible room; do not leak
            # the existence of a shared room to non-participants.
            raise HTTPException(status_code=404, detail="Room not found")
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_READ,
        allow_shared=stream is not None,
    )

    result = await db.execute(
        select(Room).where(Room.id == room_id).options(selectinload(Room.participants))
    )
    room = result.scalar_one_or_none()
    if room is None:
        raise HTTPException(status_code=404, detail="Room not found")

    workspace_attachments = list(
        (
            await db.scalars(
                select(WorkspaceAttachment).where(
                    WorkspaceAttachment.room_id == room_id,
                    WorkspaceAttachment.state == "active",
                )
            )
        ).all()
    )

    # Presence snapshot (#54) — batch resolve online/last_seen_at for
    # every participant in a single call so we don't round-trip per
    # row. Falls back silently if the presence service isn't wired
    # (e.g. tests that construct ``create_app`` without running the
    # lifespan): participants still serialize with default offline.
    presence_by_pid: dict[str, tuple[bool, Optional[datetime]]] = {}
    presence = getattr(request.app.state, "presence_service", None)
    if presence is not None:
        snapshot = await presence.room_snapshot(room_id, db=db)
        presence_by_pid = {
            s.participant_id: (s.online, s.last_seen_at) for s in snapshot
        }

    participant_outs: list[ParticipantOut] = []
    for p in room.participants:
        # Shadow rows (task #51) represent remote shared-channel principals:
        # both ids NULL means no local identity, and they must never surface
        # in any rooms-API output (architect condition 4).
        if p.user_id is None and p.agent_id is None:
            continue
        display_name = ""
        kind = "user"
        description = None
        is_anonymous = False
        engine: Optional[str] = None
        avatar_kind: Optional[str] = None
        avatar_value: Optional[str] = None
        if p.user_id:
            user_result = await db.execute(select(User).where(User.id == p.user_id))
            user = user_result.scalar_one_or_none()
            if user:
                # Guests have no email; prefer their supplied display_name.
                # Registered users fall back to the local-part of their email
                # to preserve the current behaviour.
                if user.display_name:
                    display_name = user.display_name
                elif user.email:
                    display_name = user.email.split("@")[0]
                else:
                    display_name = "Guest"
                is_anonymous = bool(user.is_anonymous)
            kind = "user"
        elif p.agent_id:
            agent_result = await db.execute(select(Agent).where(Agent.id == p.agent_id))
            agent = agent_result.scalar_one_or_none()
            if agent:
                display_name = agent.name
                description = agent.description
                engine = agent.engine
                # Issue #101 — carry the admin's avatar choice so the
                # room renders the same glyph everywhere the agent
                # appears, without a second /agents round-trip.
                avatar_kind = agent.avatar_kind
                avatar_value = agent.avatar_value
            kind = "agent"
        online, last_seen_at = presence_by_pid.get(p.id, (False, None))
        participant_outs.append(
            ParticipantOut(
                id=p.id,
                room_id=p.room_id,
                user_id=p.user_id,
                agent_id=p.agent_id,
                role=p.role,
                display_name=display_name,
                kind=kind,
                description=description,
                is_anonymous=is_anonymous,
                online=online,
                last_seen_at=last_seen_at,
                engine=engine,
                avatar_kind=avatar_kind,
                avatar_value=avatar_value,
                joined_via=p.joined_via,
            )
        )

    return RoomDetailOut(
        shared_channel=SharedChannelBinding(authority_node_id=stream.authority_node_id, channel_id=stream.channel_id) if stream else None,
        id=room.id,
        project_id=room.project_id,
        name=room.name,
        parent_room_id=room.parent_room_id,
        is_dm=room.is_dm,
        representative_agent_id=room.representative_agent_id,
        context_window_enabled=room.context_window_enabled,
        ephemeral=room.ephemeral,
        visibility=room.visibility,
        archived_at=room.archived_at,
        archived_by=room.archived_by,
        workspace_attachments=[
            WorkspaceAttachmentSummary(
                id=attachment.id,
                workspace_id=attachment.workspace_id,
                label=attachment.workspace_label,
                agent_id=attachment.agent_id,
                mode=attachment.mode,
                epoch=attachment.epoch,
                expires_at=attachment.expires_at,
            )
            for attachment in workspace_attachments
        ],
        participants=participant_outs,
    )


@router.post("/{room_id}/participants", status_code=201, response_model=ParticipantOut)
async def add_participant(
    room_id: str,
    body: ParticipantAdd,
    request: Request,
    background: BackgroundTasks,
    # Mutating room membership is closed to guests. The guest flow
    # adds them via ``POST /auth/guest`` instead.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Add a participant (user or agent) to a room."""
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.MEMBER_MANAGE,
    )
    if body.role in {"admin", "owner"}:
        await require_capability(
            db,
            room_id=room_id,
            identity=identity,
            capability=Capability.ROOM_ROLE_MANAGE,
        )
    # Verify room exists
    result = await db.execute(select(Room).where(Room.id == room_id))
    if result.scalar_one_or_none() is None:
        raise HTTPException(status_code=404, detail="Room not found")

    if not body.user_id and not body.agent_id:
        raise HTTPException(status_code=400, detail="Must provide user_id or agent_id")

    # Both branches funnel through ``anygarden.rooms.membership`` so the
    # Participant-insert and its matching WS notification (JoinRoomOut
    # for agents, RoomMembershipChangedOut for users) stay in lockstep
    # — see issue #50 for the history of this invariant drifting.
    manager = getattr(request.app.state, "connection_manager", None)
    if body.agent_id:
        participant, created = await ensure_agent_in_room(
            db,
            manager,
            room_id=room_id,
            agent_id=body.agent_id,
            role=body.role,
        )
        # #246 — a freshly-joined agent needs the room's existing
        # shared files materialised on its machine. Skip when the
        # participant already existed so replays / duplicate joins
        # don't re-emit the whole fan-out.
        if created:
            _schedule_shared_files_backfill(
                request, background, room_id=room_id, agent_id=body.agent_id
            )
        # #227 — ``ensure_agent_in_room`` delivers a JoinRoomOut best-
        # effort. When the agent's WS is not subscribed to the pid we
        # target the frame drops silently and the agent stays offline
        # in this new room forever. Hand off to the lifecycle so the
        # machine receives an authoritative ``sync_desired_state`` with
        # the refreshed rooms list (``bump_generation`` for running
        # agents, ``request_start`` for dormant ones). Missing
        # ``agent_lifecycle`` on app.state falls back to the pre-#227
        # best-effort-only behaviour for tests that don't wire the
        # scheduler.
        lifecycle = getattr(request.app.state, "agent_lifecycle", None)
        if lifecycle is not None:
            await lifecycle.on_room_added(body.agent_id)
    else:
        assert body.user_id is not None
        # ``add_user_to_room`` is deliberately non-idempotent, so guard the
        # repeat-add here: a user already in the room must yield 409, not a
        # duplicate Participant row. Before migration 052 the duplicate
        # slipped in silently and later 500'd/4003'd the whole room via
        # ``require_room_member`` (#519); now the partial UNIQUE index would
        # raise IntegrityError, so this explicit check keeps the documented
        # 409 contract the frontend depends on.
        already = await db.execute(
            select(Participant).where(
                Participant.room_id == room_id,
                Participant.user_id == body.user_id,
            )
        )
        if already.scalars().first() is not None:
            raise HTTPException(status_code=409, detail="User is already a participant")
        participant = await add_user_to_room(
            db,
            manager,
            room_id=room_id,
            user_id=body.user_id,
            role=body.role,
        )

    # #644 / #732 — both helpers also push the refreshed roster to the
    # agents already seated in the room, so no broadcast is needed here.
    return participant


@router.delete(
    "/{room_id}/participants/{participant_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_participant(
    room_id: str,
    participant_id: str,
    request: Request,
    background: BackgroundTasks,
    # Guests cannot manage membership (§11.5). ``forbid_guest`` yields
    # a user or agent identity; ``_require_room_admin_or_owner`` below
    # further restricts to global admins or room admin/owner roles.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Remove a participant (user or agent) from a room.

    Authorisation is 403-before-404: non-admin non-members get 403
    regardless of whether the participant or room exists, mirroring
    the invites endpoint policy (see api/v1/invites.py).

    Guard rails:
    - Caller cannot remove themselves — they should leave via a
      dedicated flow. Returns 400 with ``"Use leave-room instead"``.
    - Removing the last admin/owner in a room is refused with 409 to
      avoid orphaning the room.
    - If the removed participant is the room's representative agent,
      ``Room.representative_agent_id`` is cleared atomically in the
      same transaction to avoid dangling references.

    Invite revocation for removed guests is intentionally NOT
    performed here: ``require_room_member`` on the WS side will reject
    any further action from a user with no Participant row, so the
    guest session is effectively neutralised by the DELETE alone.

    ``Message.participant_id`` is ``ON DELETE SET NULL`` (migration
    004) so chat history is preserved when a participant is removed.
    """
    # 1. Authz FIRST — do not leak room/participant existence to
    #    callers who would 403 regardless. Matches invites.py ordering.
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.MEMBER_MANAGE,
    )

    # 2. Load the target participant row.
    target_stmt = select(Participant).where(
        Participant.id == participant_id,
        Participant.room_id == room_id,
    )
    target = (await db.execute(target_stmt)).scalar_one_or_none()
    if target is None:
        raise HTTPException(status_code=404, detail="Participant not found")

    if target.role in {"admin", "owner"}:
        await require_capability(
            db,
            room_id=room_id,
            identity=identity,
            capability=Capability.ROOM_ROLE_MANAGE,
        )

    # 3. Self-removal guard — direct this to the leave flow (ROOM-05).
    if (
        identity.kind == "user"
        and target.user_id is not None
        and target.user_id == identity.id
    ) or (
        identity.kind == "agent"
        and target.agent_id is not None
        and target.agent_id == identity.id
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "Use leave-room instead: "
                f"POST /api/v1/rooms/{room_id}/leave"
            ),
        )

    # 4. Last-admin guard. Prevent orphaning a room by checking
    #    whether removing this row would leave zero admin/owner
    #    participants. We count admin/owner rows in the room and
    #    compute the post-delete count inline rather than running a
    #    second query — SQLite/PG both promise snapshot consistency
    #    within this session.
    if target.role in ("admin", "owner"):
        admin_count_stmt = select(Participant).where(
            Participant.room_id == room_id,
            Participant.role.in_(("admin", "owner")),
        )
        admins = (await db.execute(admin_count_stmt)).scalars().all()
        remaining = sum(1 for a in admins if a.id != target.id)
        if remaining == 0:
            raise HTTPException(
                status_code=409,
                detail="Cannot remove the last admin/owner of the room",
            )

    # 5. If the removed participant is the room's representative
    #    agent, hand the role to the next agent (#312). The helper
    #    fetches the room, picks the next agent by joined_at ASC,
    #    id ASC, and updates ``representative_agent_id`` (or sets it
    #    to NULL when no agent remains). We pass the target id so
    #    the candidate query can exclude the row that's about to be
    #    deleted — the actual delete happens at step 8 inside the
    #    same transaction so the helper's view stays consistent.
    if target.agent_id is not None:
        from anygarden.rooms.membership import _set_next_rep_after_removal

        await _set_next_rep_after_removal(
            db,
            room_id=room_id,
            removed_agent_id=target.agent_id,
            removed_participant_id=target.id,
        )

    # 6. Capture a snapshot for the broadcast BEFORE the delete — we
    #    still want ``user_id`` (or empty string for agent removals)
    #    in the outgoing frame, and we need the list of remaining
    #    subscribers who aren't the departed participant.
    removed_user_id = target.user_id or ""

    # 7. Find remaining subscribers (all OTHER participants in the
    #    room). We deliberately exclude ``target.id`` so we don't send
    #    to the socket that's about to be disconnected anyway — and
    #    so we match the "existing members" semantics used by the
    #    ``added`` broadcast in auth/routes.py and add_participant.
    other_pids = (
        (
            await db.execute(
                select(Participant.id).where(
                    Participant.room_id == room_id,
                    Participant.id != target.id,
                )
            )
        )
        .scalars()
        .all()
    )

    # Capture the removed agent's id before deletion so we can tell
    # its machine to drop the room's shared files from
    # ``memory/shared/`` (#246). The agent remains a participant in
    # *other* rooms, so we only want a targeted delete — not the
    # global ``fan_out_delete`` that blasts every participant.
    removed_agent_id = target.agent_id

    # 8. Release any open reservation/running work in the same transaction,
    # then delete the participant. Requeue is intentionally silent: removal
    # never manufactures an assignment wake.
    from anygarden.task_service import release_participant_tasks

    await release_participant_tasks(
        db,
        room_id=room_id,
        participant_id=target.id,
    )
    await db.execute(delete(Participant).where(Participant.id == target.id))
    await db.commit()

    workspace_lifecycle = getattr(request.app.state, "agent_lifecycle", None)
    machine_bus = getattr(request.app.state, "machine_bus", None)
    if workspace_lifecycle is not None and machine_bus is not None:
        from anygarden.workspaces.lifecycle import revoke_invalid_attachments

        await revoke_invalid_attachments(
            request.app.state.session_factory,
            machine_bus,
            workspace_lifecycle,
        )

    if removed_agent_id is not None:
        _schedule_shared_files_delete_for_agent(
            request,
            background,
            room_id=room_id,
            agent_id=removed_agent_id,
        )

    # 9. Broadcast ``RoomMembershipChangedOut`` to remaining subscribers.
    manager = getattr(request.app.state, "connection_manager", None)
    if manager is not None:
        from anygarden.ws.protocol import RoomMembershipChangedOut

        frame = RoomMembershipChangedOut(
            action="removed",
            room_id=room_id,
            user_id=removed_user_id,
        )
        for pid in other_pids:
            await manager.send_to(pid, frame)

    # 10. #644 — the frame above tells *users* their sidebar changed;
    #     it says nothing to the agents still in the room, whose LLM
    #     roster now lists someone who left. Push the refreshed
    #     snapshot so the next turn's prompt is accurate.
    await broadcast_roster(manager, db, room_id=room_id)

    return None


@router.post("/{room_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
async def leave_room(
    room_id: str,
    request: Request,
    identity: Identity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    """Remove the caller's own participant row from a room (ROOM-05).

    - Users and room-bound guests may leave. Agents may not: their seats
      are managed by room admins (``DELETE .../participants/{id}``) so an
      agent can't drop out of work it was assigned to.
    - DM rooms cannot be left (409). A DM is the user's 1:1 channel with
      one agent, created alongside the agent and deleted with it; leaving
      would leave an ownerless room nobody can see or administer.
    - The last admin/owner cannot leave (409) — the same invariant as
      ``remove_participant`` — so a room is never orphaned. Promote
      someone else first.
    - Per-user room state (read cursor, sidebar pin/order) lives on the
      participant row and goes with it. Open tasks are released like on
      removal, the caller's room sockets are closed, and the remaining
      members get the ``removed`` membership frame plus a roster refresh.
    """
    if identity.kind == "agent":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Agents cannot leave rooms; a room admin removes them",
        )

    from anygarden.rooms.authorization import resolve_access

    access = await resolve_access(db, room_id=room_id, identity=identity)
    if access.participant is None:
        # A global admin can resolve rooms they're not seated in.
        raise HTTPException(status_code=404, detail="Not a participant of this room")
    if access.room.is_dm:
        raise HTTPException(
            status_code=409,
            detail="DM rooms cannot be left; delete the DM instead",
        )

    own_rows = list(
        (
            await db.execute(
                select(Participant).where(
                    Participant.room_id == room_id,
                    Participant.user_id == identity.id,
                )
            )
        )
        .scalars()
        .all()
    )
    own_ids = {row.id for row in own_rows}
    if any(row.role in ("admin", "owner") for row in own_rows):
        admins = (
            (
                await db.execute(
                    select(Participant.id).where(
                        Participant.room_id == room_id,
                        Participant.role.in_(("admin", "owner")),
                    )
                )
            )
            .scalars()
            .all()
        )
        if not any(pid not in own_ids for pid in admins):
            raise HTTPException(
                status_code=409,
                detail="Cannot remove the last admin/owner of the room",
            )

    other_pids = (
        (
            await db.execute(
                select(Participant.id).where(
                    Participant.room_id == room_id,
                    Participant.id.not_in(own_ids),
                )
            )
        )
        .scalars()
        .all()
    )

    from anygarden.task_service import release_participant_tasks

    for pid in own_ids:
        await release_participant_tasks(db, room_id=room_id, participant_id=pid)
    await db.execute(delete(Participant).where(Participant.id.in_(own_ids)))
    await db.commit()

    # Same post-removal fence as ``remove_participant``: attachments that
    # depended on this membership stop being valid.
    workspace_lifecycle = getattr(request.app.state, "agent_lifecycle", None)
    machine_bus = getattr(request.app.state, "machine_bus", None)
    if workspace_lifecycle is not None and machine_bus is not None:
        from anygarden.workspaces.lifecycle import revoke_invalid_attachments

        await revoke_invalid_attachments(
            request.app.state.session_factory,
            machine_bus,
            workspace_lifecycle,
        )

    manager = getattr(request.app.state, "connection_manager", None)
    if manager is not None:
        from anygarden.ws.protocol import RoomMembershipChangedOut

        for pid in own_ids:
            await manager.revoke_participant(pid, reason="Left the room")
        frame = RoomMembershipChangedOut(
            action="removed",
            room_id=room_id,
            user_id=identity.id,
        )
        for pid in other_pids:
            await manager.send_to(pid, frame)

    await broadcast_roster(manager, db, room_id=room_id)
    return None


class RoomUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    # ``None`` means "don't touch" so a partial PATCH cannot accidentally
    # reset the ambient-sharing flag. Room settings require a room admin.
    context_window_enabled: bool | None = None
    # #237 — ephemeral toggle. ``None`` means "don't touch" following the
    # context_window pattern above.
    ephemeral: bool | None = None


async def _archive_descendants(
    db: AsyncSession,
    *,
    parent_room_id: str,
    archived_at: datetime,
    archived_by: str,
) -> list[str]:
    """Archive every descendant so a child cannot outlive parent policy."""

    archived_ids: list[str] = []
    frontier = [parent_room_id]
    visited = {parent_room_id}
    while frontier:
        parent_id = frontier.pop()
        children = list(
            (await db.execute(select(Room).where(Room.parent_room_id == parent_id)))
            .scalars()
            .all()
        )
        for child in children:
            if child.id in visited:
                continue
            visited.add(child.id)
            child.archived_at = archived_at
            child.archived_by = archived_by
            archived_ids.append(child.id)
            frontier.append(child.id)
    return archived_ids


@router.post("/{room_id}/archive", response_model=RoomOut)
async def archive_room(
    room_id: str,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Archive a room and descendants, preserving read-only history."""

    access = await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_ARCHIVE,
    )
    now = datetime.now(UTC)
    access.room.archived_at = now
    access.room.archived_by = identity.id
    descendant_ids = await _archive_descendants(
        db,
        parent_room_id=room_id,
        archived_at=now,
        archived_by=identity.id,
    )
    # #930 — archiving stops the rooms' campaigns in the same transaction
    # (CMP-12); a running cycle execution is cancelled through its stop
    # protocol.
    from anygarden.campaigns.lifecycle import stop_room_campaigns

    for archived_room_id in [room_id, *descendant_ids]:
        await stop_room_campaigns(db, archived_room_id, actor=f"user:{identity.id}")
    await db.commit()
    await db.refresh(access.room)

    workspace_lifecycle = getattr(request.app.state, "agent_lifecycle", None)
    machine_bus = getattr(request.app.state, "machine_bus", None)
    if workspace_lifecycle is not None and machine_bus is not None:
        from anygarden.workspaces.lifecycle import revoke_invalid_attachments

        await revoke_invalid_attachments(
            request.app.state.session_factory,
            machine_bus,
            workspace_lifecycle,
        )

    manager = getattr(request.app.state, "connection_manager", None)
    if manager is not None:
        for archived_room_id in [room_id, *descendant_ids]:
            await manager.revoke_room(archived_room_id, reason="Room was archived")
    return access.room


@router.post("/{room_id}/unarchive", response_model=RoomOut)
async def unarchive_room(
    room_id: str,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Unarchive a room; an archived parent must be restored first."""

    access = await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_UNARCHIVE,
    )
    room = access.room
    if room.parent_room_id is not None:
        parent = await db.get(Room, room.parent_room_id)
        if parent is not None and parent.archived_at is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot unarchive a child of an archived room",
            )
    room.archived_at = None
    room.archived_by = None
    await db.commit()
    await db.refresh(room)
    return room


@router.patch("/{room_id}", response_model=RoomOut)
async def update_room(
    room_id: str,
    body: RoomUpdate,
    request: Request,
    # Room metadata changes are closed to guests (§11.5).
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Update room metadata; requires room-admin settings capability."""
    access = await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_SETTINGS_MANAGE,
    )
    room = access.room

    if body.name is not None:
        room.name = body.name
    if body.description is not None:
        room.description = body.description
    if body.context_window_enabled is not None:
        room.context_window_enabled = body.context_window_enabled
    if body.ephemeral is not None:
        room.ephemeral = body.ephemeral
    await db.commit()
    await db.refresh(room)

    # Issue #221 — broadcast settings changes to subscribed clients so
    # connected agents refresh their cached settings without a
    # reconnect. ``None`` fields mean "not touched by this PATCH" so a
    # rename-only edit doesn't reset other caches on the receiving end.
    # Skipped entirely for rename-only PATCHes to keep the wire quiet
    # when no cached state depends on the change.
    settings_touched = (
        body.context_window_enabled is not None
        or body.ephemeral is not None
    )
    if settings_touched:
        manager = getattr(request.app.state, "connection_manager", None)
        if manager is not None:
            from anygarden.ws.protocol import RoomSettingsChangedOut

            frame = RoomSettingsChangedOut(
                room_id=room_id,
                context_window_enabled=body.context_window_enabled,
                ephemeral=body.ephemeral,
            )
            await manager.broadcast(room_id, frame)
    return room


class RepresentativeSet(BaseModel):
    agent_id: Optional[str] = None


@router.put("/{room_id}/representative")
async def set_representative(
    room_id: str,
    body: RepresentativeSet,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Set or clear the representative agent for a room. Room-admin only."""
    access = await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_SETTINGS_MANAGE,
    )
    room = access.room

    if body.agent_id is not None:
        # Verify agent is a participant of this room
        stmt = select(Participant).where(
            Participant.room_id == room_id,
            Participant.agent_id == body.agent_id,
        )
        part = (await db.execute(stmt)).scalar_one_or_none()
        if part is None:
            raise HTTPException(
                status_code=400,
                detail="Agent is not a participant of this room",
            )

    room.representative_agent_id = body.agent_id
    await db.commit()
    await db.refresh(room)
    return {"room_id": room.id, "representative_agent_id": room.representative_agent_id}


@router.delete("/{room_id}", status_code=204)
async def delete_room(
    room_id: str,
    request: Request,
    # ``forbid_guest`` is the dep gate; the per-room owner
    # check happens below before any DB write so a non-member
    # outsider gets 403, not 404 (no room-existence oracle).
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Delete a room for the user while keeping its history (#911).

    Authorisation: global admin OR a room-level ``owner`` Participant.
    Anyone else (room admin, member, outsider, agent, guest) is rejected
    with 403.

    The room is archived rather than removed: invocation accounting must
    keep referencing it, and the archive state already blocks new work.
    Listings hide archived rooms, so the room disappears for its members.
    Open turns and project executions in the room are cancelled in the
    same transaction; a run the caller may not cancel refuses the delete
    with 409 ``ROOM_HAS_ACTIVE_EXECUTION``. Child rooms move to the top
    level.

    On success we broadcast ``RoomDeletedOut`` so any user with a
    live WS in this room (or any of its participants reached via a
    sibling-room WS) can remove the room from their tree without
    waiting for a polled refetch.
    """
    from anygarden.rooms.retire import RoomRetireError, retire_room

    access = await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_DELETE,
    )
    try:
        retired = await retire_room(db, room=access.room, identity=identity)
    except RoomRetireError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=409, detail={"code": exc.code, "detail": exc.detail},
        ) from exc
    messages = list(db.info.pop("project_execution_messages", []))
    # Participants stay (history keeps its authors); they are the audience
    # for the deletion notice.
    parts = (
        (await db.execute(select(Participant).where(Participant.room_id == room_id)))
        .scalars()
        .all()
    )
    user_ids = {p.user_id for p in parts if p.user_id}
    await db.commit()

    manager = getattr(request.app.state, "connection_manager", None)
    if retired.cancelled_execution_ids:
        from anygarden.mcp.project_tools import broadcast_project_messages
        from anygarden.project_executions.serialization import fanout_execution_update
        from anygarden.project_executions.stop_service import deliver_pending_stops

        try:
            await broadcast_project_messages(db, request=request, messages=messages)
            if manager is not None:
                # Before the room sockets are revoked, so a connected agent
                # still hears the stop.
                await deliver_pending_stops(request.app.state.session_factory, manager)
            for execution_id in retired.cancelled_execution_ids:
                await fanout_execution_update(db, manager=manager, execution_id=execution_id)
        except Exception:  # durable cancel already committed
            logger.warning("room.delete.execution_fanout_deferred", room_id=room_id, exc_info=True)
    if retired.cancelled_turns:
        from anygarden.turns.cancel import notify_turn_cancelled

        for turn, stop_target in retired.cancelled_turns:
            await notify_turn_cancelled(manager, turn, stop_target)

    workspace_lifecycle = getattr(request.app.state, "agent_lifecycle", None)
    machine_bus = getattr(request.app.state, "machine_bus", None)
    if workspace_lifecycle is not None and machine_bus is not None:
        from anygarden.workspaces.lifecycle import revoke_invalid_attachments

        await revoke_invalid_attachments(
            request.app.state.session_factory,
            machine_bus,
            workspace_lifecycle,
        )

    if manager is not None:
        from anygarden.ws.protocol import RoomDeletedOut

        frame = RoomDeletedOut(room_id=room_id)
        # 1) Anyone subscribed to the deleted room's WS at this
        #    instant gets the news directly. ``broadcast`` is best
        #    effort and tolerant of already-closed sockets.
        await manager.broadcast(room_id, frame)
        await manager.revoke_room(room_id, reason="Room was deleted")

        # 2) Members who were NOT subscribed to the deleted room (e.g.
        #    they were viewing a sibling room) need a poke too so
        #    their sidebar refetches and the stale entry disappears.
        #    Look up each user's other active participant_ids and
        #    push the same frame.
        if user_ids:
            other_pids = (
                (
                    await db.execute(
                        select(Participant.id).where(
                            Participant.user_id.in_(user_ids),
                            Participant.room_id != room_id,
                        )
                    )
                )
                .scalars()
                .all()
            )
            for pid in other_pids:
                await manager.send_to(pid, frame)

    return None


@router.post("/{room_id}/stop-agents")
async def stop_all_agents_in_room(
    room_id: str,
    request: Request,
    # Guests can't control agent lifecycle (§11.5).
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Stop all running agents in a room."""
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.AGENT_WAKE,
    )

    stmt = (
        select(Agent.id)
        .join(Participant, Participant.agent_id == Agent.id)
        .where(Participant.room_id == room_id)
        .where(Agent.actual_state.in_(("running", "starting", "pending")))
    )
    agent_ids = list((await db.execute(stmt)).scalars().unique())
    # #772 — end the request transaction before stopping. request_stop
    # writes the whole stop (desired_state included) through its own
    # session; any lock or pending write left on this session makes that
    # write wait on us and fail with "database is locked" on SQLite.
    await db.commit()

    lifecycle = request.app.state.agent_lifecycle
    stopped: list[str] = []
    failed: list[dict[str, str]] = []
    for aid in agent_ids:
        try:
            await lifecycle.request_stop(aid)
        except Exception as exc:
            logger.warning(
                "room.stop_agents.failed", room_id=room_id, agent_id=aid, exc_info=True
            )
            failed.append({"id": aid, "error": type(exc).__name__})
        else:
            stopped.append(aid)

    return {"stopped": stopped, "failed": failed, "count": len(stopped)}


@router.get("/{room_id}/sub-rooms", response_model=list[RoomOut])
async def list_sub_rooms(
    request: Request,
    room_id: str,
    name: str | None = None,
    # Sub-room listing is a tree-nav feature — guests live in a
    # single flat room (§11.5) and so cannot enumerate children.
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """List sub-rooms of a room, optionally filtered by name."""
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_READ,
    )
    allowed_room_ids = await accessible_room_ids(
        db,
        identity=identity,
        scope="rooms.subrooms",
        channel_service=getattr(request.app.state, "channel_service", None),
        include_shared=True,
    )
    query = select(Room).where(
        Room.parent_room_id == room_id,
        Room.id.in_(allowed_room_ids),
        Room.archived_at.is_(None),
    )
    if name:
        query = query.where(Room.name == name)
    query = query.order_by(Room.created_at)
    result = await db.execute(query)
    return list(result.scalars().all())


@router.post("/{room_id}/sub-rooms", status_code=201, response_model=RoomOut)
# NOTE (PR C): the guest branch is deliberately handled at the
# ``identity`` dependency below (``forbid_guest``). Sub-room
# creation is a membership-expanding operation and is therefore
# closed to guests regardless of their room scope.
async def create_sub_room_endpoint(
    room_id: str,
    body: SubRoomCreate,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Create a sub-room under an existing room with permission inheritance."""
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.SUBROOM_CREATE,
    )
    child, agent_ids = await create_sub_room(
        db,
        parent_room_id=room_id,
        name=body.name,
        description=body.description,
        participants=body.participants,
        is_dm=body.is_dm,
        creator_participant_id=body.creator_participant_id,
    )
    await db.commit()
    await db.refresh(child)

    # Push ``JoinRoomOut`` directly to each participating agent's
    # *other* WS sessions via ``ensure_agent_in_room``. The old
    # implementation broadcast over the parent room, which silently
    # dropped the frame for any agent that hadn't subscribed to the
    # parent — a surprisingly common case. Reusing the helper keeps
    # this path on the same membership invariant as ``#room``
    # auto-join and ``add_participant`` (issue #50).
    manager = getattr(request.app.state, "connection_manager", None)
    for agent_id in agent_ids:
        await ensure_agent_in_room(
            db,
            manager,
            room_id=child.id,
            agent_id=agent_id,
        )

    return child


async def _broadcast_pin_order_to_user(
    request: Request,
    *,
    user_id: str,
    pinned_room_ids: list[str],
    db: AsyncSession,
) -> None:
    """Fan out a pin-order change frame to every live WS session of ``user_id``.

    The ``ConnectionManager`` is keyed by ``participant_id`` rather
    than ``user_id``, so we resolve the user's participant rows here
    and call ``send_to`` per id. Silent when no manager is attached
    (e.g. unit tests without a running WS dispatcher).
    """
    manager = getattr(request.app.state, "connection_manager", None)
    if manager is None:
        return
    result = await db.execute(
        select(Participant.id).where(Participant.user_id == user_id)
    )
    participant_ids = [row[0] for row in result.all()]
    if not participant_ids:
        return
    from anygarden.ws.protocol import RoomPinOrderChangedOut

    frame = RoomPinOrderChangedOut(user_id=user_id, pinned_room_ids=pinned_room_ids)
    for pid in participant_ids:
        await manager.send_to(pid, frame)


# -- Sidebar pin / reorder ----------------------------------------------------
#
# Two endpoints cover the drag-and-drop reorder flow (#47):
#
# - ``PATCH /{room_id}/pin`` flips pin on/off for the caller. Pin on
#   places the room at the tail of the pinned section. Pin off clears
#   ``sort_order`` so the room rejoins the default alphabetical list.
# - ``PUT /pin-order`` overwrites the caller's pinned section order
#   in a single idempotent call. The frontend sends a full snapshot
#   after each drop so replays and late retries stay safe.
#
# Both are guest-forbidden: a guest session is bound to a single
# room, so sidebar pinning carries no meaning. Agent-only rooms are
# rejected by the service layer because pin state is stored on a
# ``Participant`` row keyed by ``user_id``.


async def _shared_self_state_access(db, request, identity, room_id):
    from anygarden.shared_channels.models import ChannelStream
    from anygarden.shared_channels.visibility import visible_shared_room_ids

    shared = await db.scalar(select(ChannelStream.channel_id).where(ChannelStream.local_room_id == room_id))
    if shared is None:
        return False
    visible = await visible_shared_room_ids(
        db, identity=identity, room_ids=frozenset({room_id}),
        channel_service=getattr(request.app.state, "channel_service", None),
    )
    if room_id not in visible:
        raise HTTPException(status_code=404, detail="Room not found")
    return True


@router.patch("/{room_id}/pin", response_model=PinOrderOut)
async def toggle_room_pin(
    room_id: str,
    body: PinRoomBody,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Toggle sidebar pin for the caller's participation in ``room_id``."""
    if identity.kind != "user":
        raise HTTPException(status_code=403, detail="Only users can pin rooms")
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.SELF_STATE_WRITE,
        allow_shared=await _shared_self_state_access(db, request, identity, room_id),
    )
    pinned_ids = await set_room_pinned(
        db, user_id=identity.id, room_id=room_id, pinned=body.pinned
    )
    await db.commit()
    # Broadcast to caller's other sessions so multi-tab stays in sync.
    await _broadcast_pin_order_to_user(
        request, user_id=identity.id, pinned_room_ids=pinned_ids, db=db
    )
    return PinOrderOut(pinned_room_ids=pinned_ids)


@router.put("/pin-order", response_model=PinOrderOut)
async def set_pin_order(
    body: PinOrderBody,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Rewrite the caller's pinned-section order from a full snapshot."""
    if identity.kind != "user":
        raise HTTPException(
            status_code=403, detail="Only users can reorder pinned rooms"
        )
    for room_id in body.room_ids:
        await require_capability(
            db,
            room_id=room_id,
            identity=identity,
            capability=Capability.SELF_STATE_WRITE,
            allow_shared=await _shared_self_state_access(db, request, identity, room_id),
        )
    pinned_ids = await reorder_pinned_rooms(
        db, user_id=identity.id, room_ids=body.room_ids
    )
    await db.commit()
    await _broadcast_pin_order_to_user(
        request, user_id=identity.id, pinned_room_ids=pinned_ids, db=db
    )
    return PinOrderOut(pinned_room_ids=pinned_ids)


# ---------------------------------------------------------------------------
# Token telemetry (#157 Phase C)
# ---------------------------------------------------------------------------


@router.get("/{room_id}/token-stats")
async def get_room_token_stats(
    room_id: str,
    # Admin-only — the endpoint leaks per-participant volumes that a
    # regular member shouldn't see.
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Return rolling-window token estimates for a room.

    Response shape (see ``anygarden.rooms.token_stats`` for details)::

        {
          "window_1h": {
            "tokens": int, "messages": int, "agents": int,
            "per_agent": [
              {"participant_id", "agent_name", "tokens", "messages",
               "last_active_at"},
              ...
            ],
          },
          "window_24h": { /* same */ },
        }

    Token counts are conservative estimates (``len(content) // 4``) —
    accurate per-engine tokenisers are future work. ``per_agent``
    lets #159 Phase D render the per-agent usage panel without
    repeating the aggregation client-side.
    """
    from anygarden.rooms.token_stats import (
        get_room_token_stats as _compute,
        serialise_window,
    )

    # Ensure the room exists (a 404 reads better than an empty stats
    # payload, and matches the rest of this router's conventions).
    room = await db.scalar(select(Room).where(Room.id == room_id))
    if room is None:
        raise HTTPException(status_code=404, detail="Room not found")

    stats = await _compute(db, room_id)
    return {label: serialise_window(window) for label, window in stats.items()}


# ---------------------------------------------------------------------------
# Room shared files (#246)
# ---------------------------------------------------------------------------


class RoomSharedFileOut(BaseModel):
    id: str
    room_id: str
    filename: str
    storage_name: str
    sha256: str
    size_bytes: int
    mime: str
    uploaded_by: Optional[str]
    created_at: datetime

    @classmethod
    def from_row(cls, row: RoomSharedFile) -> "RoomSharedFileOut":
        return cls(
            id=row.id,
            room_id=row.room_id,
            filename=row.filename,
            storage_name=row.storage_name,
            sha256=row.sha256,
            size_bytes=row.size_bytes,
            mime=row.mime,
            uploaded_by=row.uploaded_by,
            created_at=row.created_at,
        )


def _schedule_shared_files_backfill(
    request: Request,
    background: BackgroundTasks,
    *,
    room_id: str,
    agent_id: str,
) -> None:
    """Queue a ``backfill_agent`` fan-out on the BackgroundTasks stack.

    Uses a short-lived session spawned from the app's session factory
    so we don't hold the request's DB session open across the
    fan-out — the opposite would serialise subsequent requests on
    this transaction.
    """
    session_factory = getattr(request.app.state, "session_factory", None)
    machine_bus = getattr(request.app.state, "machine_bus", None)
    config = getattr(request.app.state, "config", None)
    if session_factory is None or machine_bus is None or config is None:
        return

    async def _run() -> None:
        async with session_factory() as bg_session:
            await shared_files_service.backfill_agent(
                bg_session,
                machine_bus=machine_bus,
                room_files_dir=config.room_files_dir,
                room_id=room_id,
                agent_id=agent_id,
            )

    background.add_task(_run)


def _schedule_shared_files_delete_for_agent(
    request: Request,
    background: BackgroundTasks,
    *,
    room_id: str,
    agent_id: str,
) -> None:
    """Queue delete frames for every shared file in the room, targeted
    at a single agent that's leaving the room.

    Uses a dedicated session and the ``fan_out_delete`` helper's
    machine-bus wrapper, but scoped to one agent_id so we don't nuke
    other participants' copies of the file. The service's generic
    ``fan_out_delete`` fans to every placed agent in the room, which
    is the right behaviour for file-wide deletes but wrong for
    "this one agent is leaving".
    """
    session_factory = getattr(request.app.state, "session_factory", None)
    machine_bus = getattr(request.app.state, "machine_bus", None)
    config = getattr(request.app.state, "config", None)
    if session_factory is None or machine_bus is None or config is None:
        return

    async def _run() -> None:
        async with session_factory() as bg_session:
            agent = await bg_session.get(Agent, agent_id)
            if agent is None or agent.placed_on_machine_id is None:
                return
            files = await shared_files_service.list_shared_files(
                bg_session, room_id=room_id
            )
            for file in files:
                await machine_bus.send(
                    agent.placed_on_machine_id,
                    {
                        "type": "agent_memory_shared_file_delete",
                        "agent_id": agent_id,
                        "room_id": room_id,
                        "storage_name": file.storage_name,
                    },
                )

    background.add_task(_run)


async def _require_room_participant(
    room_id: str,
    identity: Identity,
    db: AsyncSession,
    capability: Capability = Capability.ROOM_READ,
) -> None:
    """Compatibility wrapper around the shared capability service."""
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=capability,
    )


@router.post(
    "/{room_id}/files",
    status_code=status.HTTP_201_CREATED,
    response_model=RoomSharedFileOut,
)
async def upload_room_shared_file(
    room_id: str,
    request: Request,
    background: BackgroundTasks,
    upload: UploadFile = File(...),
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
) -> RoomSharedFileOut:
    """Attach a file to the room. The bytes land on the server's disk
    and are copy-distributed to every participating agent's
    ``memory/shared/`` directory via a background fan-out (#246).

    Same filename re-uploaded = upsert: the file's bytes are replaced
    atomically and a fresh write-frame goes to every agent.
    """
    await _require_room_participant(room_id, identity, db, Capability.FILE_MANAGE)

    room = await db.scalar(select(Room).where(Room.id == room_id))
    if room is None:
        raise HTTPException(status_code=404, detail="Room not found")

    uploader_user_id = identity.id if identity.kind == "user" else None

    config = request.app.state.config
    machine_bus = request.app.state.machine_bus

    try:
        row = await shared_files_service.upload_file(
            db,
            room_files_dir=config.room_files_dir,
            room_id=room_id,
            uploader_user_id=uploader_user_id,
            filename=upload.filename or "upload",
            mime=upload.content_type or "application/octet-stream",
            stream=upload.file,
        )
    except UnsupportedMimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail=str(exc)
        )
    except InvalidFilenameError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))
    except FileTooLargeError as exc:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=str(exc)
        )

    # Response snapshot before scheduling the fan-out so the caller's
    # payload is stable even if a later ORM refresh races with
    # background work on the same row.
    response = RoomSharedFileOut.from_row(row)

    file_id = row.id

    async def _fan_out() -> None:
        # Re-open the row in a short-lived session so we don't hold
        # the request's session open across the fan-out (which would
        # serialise every subsequent request on this transaction).
        session_factory = request.app.state.session_factory
        async with session_factory() as bg_session:
            fresh = await bg_session.get(RoomSharedFile, file_id)
            if fresh is None:
                return
            await shared_files_service.fan_out_write(
                bg_session,
                machine_bus=machine_bus,
                room_files_dir=config.room_files_dir,
                file=fresh,
            )

    background.add_task(_fan_out)
    return response


@router.get("/{room_id}/files", response_model=list[RoomSharedFileOut])
async def list_room_shared_files(
    room_id: str,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
) -> list[RoomSharedFileOut]:
    """List shared files attached to the room. Participants only."""
    await _require_room_participant(room_id, identity, db, Capability.FILE_READ)
    rows = await shared_files_service.list_shared_files(db, room_id=room_id)
    return [RoomSharedFileOut.from_row(r) for r in rows]


@router.delete(
    "/{room_id}/files/{file_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_room_shared_file(
    room_id: str,
    file_id: str,
    request: Request,
    background: BackgroundTasks,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove a shared file from the room. Participants only.

    The DB row and on-disk bytes are removed synchronously; a delete
    fan-out to participating agents is scheduled in the background so
    their ``memory/shared/<storage_name>`` copies are pruned too.
    """
    await _require_room_participant(room_id, identity, db, Capability.FILE_MANAGE)

    config = request.app.state.config
    machine_bus = request.app.state.machine_bus

    removed = await shared_files_service.delete_shared_file(
        db,
        room_files_dir=config.room_files_dir,
        room_id=room_id,
        file_id=file_id,
    )
    if removed is None:
        raise HTTPException(status_code=404, detail="File not found")

    storage_name = removed.storage_name

    async def _fan_out_delete() -> None:
        session_factory = request.app.state.session_factory
        async with session_factory() as bg_session:
            await shared_files_service.fan_out_delete(
                bg_session,
                machine_bus=machine_bus,
                room_id=room_id,
                storage_name=storage_name,
            )

    background.add_task(_fan_out_delete)


# ---------------------------------------------------------------------------
# Room artifacts (#290 Phase B) — agent-produced files, surfaced in the
# right-hand sidebar panel. Read/delete only here; ingestion happens
# over the WebSocket via ``room_artifact_produced`` frames.
# ---------------------------------------------------------------------------


class RoomArtifactOut(BaseModel):
    id: str
    room_id: str
    produced_by_agent_id: Optional[str]
    filename: str
    sha256: str
    size_bytes: int
    mime: str
    created_at: datetime
    # #1018 — set when the bytes expired with the archived room.
    purged_at: Optional[datetime] = None

    @classmethod
    def from_row(cls, row: RoomArtifact) -> "RoomArtifactOut":
        return cls(
            id=row.id,
            room_id=row.room_id,
            produced_by_agent_id=row.produced_by_agent_id,
            filename=row.filename,
            sha256=row.sha256,
            size_bytes=row.size_bytes,
            mime=row.mime,
            created_at=row.created_at,
            purged_at=row.purged_at,
        )


@router.get("/{room_id}/artifacts", response_model=list[RoomArtifactOut])
async def list_room_artifacts(
    room_id: str,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
) -> list[RoomArtifactOut]:
    """List artifacts produced into the room. Participants only."""
    await _require_room_participant(room_id, identity, db, Capability.ARTIFACT_READ)
    rows = await artifacts_service.list_artifacts(db, room_id=room_id)
    return [RoomArtifactOut.from_row(r) for r in rows]


@router.post(
    "/{room_id}/artifacts",
    status_code=status.HTTP_201_CREATED,
    response_model=RoomArtifactOut,
)
async def upload_room_artifact(
    room_id: str,
    request: Request,
    response: Response,
    upload: UploadFile = File(...),
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
) -> RoomArtifactOut:
    """Store a file attached to a message: an agent's reply (#854) or a
    person's own message, e.g. a pasted screenshot (#873).

    Participants who may send messages only — the returned id goes into
    the message's ``metadata.references``. Bytes already in the room
    return the existing row with ``200`` instead of ``201``.
    """
    await _require_room_participant(room_id, identity, db, Capability.MESSAGE_SEND)

    config = request.app.state.config
    cap = config.artifact_upload_max_bytes
    raw = await upload.read(cap + 1)
    if len(raw) > cap:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"artifact exceeds {cap} bytes",
        )
    filename = upload.filename or "upload"
    mime = artifacts_service.normalize_mime(upload.content_type)
    # Any type is accepted (#1017, #1021); only a missing type falls back
    # to the filename.
    if mime == artifacts_service.OCTET_STREAM:
        guessed, _ = mimetypes.guess_type(filename)
        mime = guessed or mime

    try:
        row, created = await artifacts_service.store_uploaded_artifact(
            db,
            room_id=room_id,
            agent_id=identity.id if identity.kind == "agent" else None,
            filename=filename,
            mime=mime,
            raw=raw,
            artifact_files_dir=config.artifact_files_dir,
            max_size_bytes=cap,
        )
    except artifacts_service.ArtifactRejectedError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    if created:
        await artifacts_service.broadcast_artifact_added(
            getattr(request.app.state, "connection_manager", None), row
        )
    else:
        response.status_code = status.HTTP_200_OK
    return RoomArtifactOut.from_row(row)


@router.get("/{room_id}/artifacts/{artifact_id}")
async def download_room_artifact(
    room_id: str,
    artifact_id: str,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Stream the artifact bytes back to the requester. Participants
    only. Previewable types open in place and the rest download (#1017);
    documents that can run script open only inside a CSP sandbox.
    """
    await _require_room_participant(room_id, identity, db, Capability.ARTIFACT_READ)
    row = await artifacts_service.get_artifact(
        db, room_id=room_id, artifact_id=artifact_id
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    if row.purged_at is not None:
        # #1018 — removed after the room stayed archived past retention.
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail={"code": "ARTIFACT_EXPIRED", "detail": "The file expired with its archived room"},
        )

    config = request.app.state.config
    try:
        body = await asyncio.to_thread(
            artifact_storage.read_bytes,
            config.artifact_files_dir,
            row.storage_path,
        )
    except FileNotFoundError:
        # DB row exists but the disk file is gone — surface as 404
        # so clients can refresh; log the integrity gap on the server.
        raise HTTPException(status_code=404, detail="Artifact bytes missing")

    headers = artifacts_service.download_headers(row.mime)
    headers["Content-Disposition"] += f"; filename*=UTF-8''{quote(row.filename, safe='')}"
    headers["Content-Length"] = str(row.size_bytes)
    return Response(
        content=body,
        media_type=artifacts_service.normalize_mime(row.mime),
        headers=headers,
    )


@router.delete(
    "/{room_id}/artifacts/{artifact_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_room_artifact(
    room_id: str,
    artifact_id: str,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove an artifact (row + disk blob). Participants only.

    Broadcasts ``room_artifact.removed`` so other subscribers refresh
    their panel without having to poll.
    """
    await _require_room_participant(room_id, identity, db, Capability.ARTIFACT_MANAGE)
    config = request.app.state.config
    ok = await artifacts_service.delete_artifact(
        db,
        artifact_files_dir=config.artifact_files_dir,
        room_id=room_id,
        artifact_id=artifact_id,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Artifact not found")

    connection_manager = getattr(request.app.state, "connection_manager", None)
    if connection_manager is not None:
        from anygarden.ws.protocol import RoomArtifactRemovedOut

        await connection_manager.broadcast(
            room_id,
            RoomArtifactRemovedOut(room_id=room_id, artifact_id=artifact_id),
        )


@router.get("/{room_id}/activity", response_model=list[ActivityLogOut])
async def get_room_activity(
    room_id: str,
    limit: int = 100,
    outcome: str | None = None,
    engine: str | None = None,
    identity: Identity = Depends(get_admin_identity),
    db: AsyncSession = Depends(get_db),
):
    """Recent activity for ALL agents in a room, newest first (#427).

    Reads the first-class ``room_id`` column (indexed), so a per-room
    timeline doesn't fan out across every agent's ``/agents/{id}/activity``
    or full-scan the JSON details. Admin-gated, matching the agent
    activity endpoint. The frontend groups rows by ``request_id`` into
    per-turn timelines (``splitLogs``); cross-agent causal linking lands
    in Phase 3.
    """
    await require_capability(
        db,
        room_id=room_id,
        identity=identity,
        capability=Capability.ROOM_READ,
    )
    stmt = (
        select(ActivityLog)
        .where(ActivityLog.room_id == room_id)
        .order_by(ActivityLog.timestamp.desc())
        .limit(limit)
    )
    # #447 — optional outcome/engine filters use the first-class indexed
    # columns (ix_activity_logs_room_outcome), so an outcome-narrowed
    # per-room timeline stays off a json_extract scan.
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
            timestamp=r.timestamp.isoformat(),
            request_id=r.request_id,
            outcome=r.outcome,
            engine=r.engine,
            details=r.details,
        )
        for r in rows
    ]


# #593 support — read-only delegation mirrors for the shared channel bound
# to a room. Kept in its own module; see rooms/delegation_status.py.
from anygarden.rooms.delegation_status import router as delegation_status_router  # noqa: E402

router.include_router(delegation_status_router)

# #986 — ``/clear``: start agents' engine sessions in a room over.
from anygarden.rooms.session_reset import router as session_reset_router  # noqa: E402

router.include_router(session_reset_router)
