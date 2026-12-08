"""Auth REST endpoints — ``/api/v1/auth``."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.auth.dependencies import ACCOUNT_DISABLED_DETAIL, Identity
from anygarden.auth.invite_token import verify_invite_token
from anygarden.auth.limiter import FailureLimiter
from anygarden.auth.jwt import create_guest_token, create_user_token
from anygarden.auth.password import hash_password, verify_password
from anygarden.auth.settings import (
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    registration_open,
)
from anygarden.db.models import Participant, Room, RoomInviteLink, User
from anygarden.dependencies import forbid_guest, get_db
from anygarden.observability.metrics import invites_used_total
from anygarden.rooms.authorization import require_active_room

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

# #790 — failed logins allowed per email within the window before 429.
# In-process, like the invite creation limit: enough for the
# single-process node; a multi-replica deployment needs a shared store.
LOGIN_FAILURE_LIMIT = 5
LOGIN_FAILURE_WINDOW_SECONDS = 15 * 60


class LoginFailureLimiter(FailureLimiter):
    """Sliding-window count of failed logins, keyed by normalized email."""

    def __init__(self) -> None:
        super().__init__(LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_SECONDS)


def _login_limiter(request: Request) -> LoginFailureLimiter:
    limiter = getattr(request.app.state, "login_limiter", None)
    if limiter is None:
        limiter = request.app.state.login_limiter = LoginFailureLimiter()
    return limiter


# ── Request / Response schemas ───────────────────────────────────────


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255, pattern=r"^\S+@\S+$")
    password: str = Field(
        ..., min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )


class RegisterResponse(BaseModel):
    user_id: str
    token: str


class LoginRequest(BaseModel):
    email: str
    password: str


class LoginUserOut(BaseModel):
    id: str
    email: str
    is_admin: bool


class LoginResponse(BaseModel):
    token: str
    user: LoginUserOut


class MeResponse(BaseModel):
    id: str
    email: str
    is_admin: bool


class JoinedServer(BaseModel):
    name: str
    url: str


class SetupStatusResponse(BaseModel):
    needs_first_account: bool
    # #1058 — false once an admin closes sign-up; the login page then
    # hides "Create account". Always true while no account exists.
    registration_open: bool = True
    # #1083 — set while no account exists on a node that joined another
    # server at first start: the page points there instead of sign-up.
    joined: JoinedServer | None = None


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str = Field(
        ..., min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )


# ── Endpoints ────────────────────────────────────────────────────────


@router.get("/setup", response_model=SetupStatusResponse, response_model_exclude_none=True)
async def setup_status(request: Request, db: AsyncSession = Depends(get_db)):
    """Whether this node still waits for its first (admin) account (#902).

    Public so the login page can open on "Create account" for a fresh node.
    It reveals nothing new: while no account exists, anyone who can reach
    the page can already register and become the admin.
    """
    has_user = (await db.execute(select(exists(select(User.id))))).scalar()
    joined = None
    data_dir = getattr(request.app.state.config, "local_node_data_dir", None)
    if not has_user and data_dir is not None:
        from anygarden.node import role as node_role

        role = node_role.load(data_dir)
        if role is not None and role.role == "joined":
            joined = JoinedServer(name=role.server_name, url=role.server_url)
    return SetupStatusResponse(
        needs_first_account=not has_user,
        registration_open=not has_user or await registration_open(db),
        joined=joined,
    )



@router.post("/register", status_code=status.HTTP_201_CREATED, response_model=RegisterResponse)
async def register(
    body: RegisterRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Register a new user account."""
    # #1058 — the first account can always register (it becomes the
    # admin); after that an admin may close sign-up.
    if not await registration_open(db):
        has_user = (await db.execute(select(exists(select(User.id))))).scalar()
        if has_user:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Registration is closed",
            )
    # Check email uniqueness
    existing = await db.execute(select(User).where(User.email == body.email))
    if existing.scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email already registered",
        )

    user = User(
        email=body.email,
        password_hash=hash_password(body.password),
        is_admin=False,
        # Registering signs the person in.
        last_login_at=datetime.now(timezone.utc),
    )
    db.add(user)
    await db.flush()
    # First user gets admin privileges. #790 — decide in the same write
    # transaction as the insert: counting first let two concurrent
    # registrations on an empty DB both see zero users.
    others = select(User.id).where(User.id != user.id)
    promoted = await db.execute(
        update(User)
        .where(User.id == user.id, ~exists(others))
        .values(is_admin=True)
    )
    user.is_admin = promoted.rowcount == 1

    config = request.app.state.config
    token = create_user_token(
        user_id=user.id,
        email=user.email,
        is_admin=user.is_admin,
        secret=config.jwt_secret,
    )

    await db.commit()

    local_execution = getattr(request.app.state, "local_execution", None)
    if local_execution is not None:
        await local_execution.ensure_registered()
    return RegisterResponse(user_id=user.id, token=token)


@router.post("/login", response_model=LoginResponse)
async def login(
    body: LoginRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Authenticate with email and password."""
    limiter = _login_limiter(request)
    key = body.email.strip().lower()
    retry_after = limiter.retry_after(key)
    if retry_after is not None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed login attempts; retry later",
            headers={"Retry-After": str(retry_after)},
        )

    result = await db.execute(select(User).where(User.email == body.email))
    user = result.scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        limiter.record_failure(key)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    limiter.reset(key)
    if user.disabled_at is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=ACCOUNT_DISABLED_DETAIL,
        )
    user.last_login_at = datetime.now(timezone.utc)
    await db.commit()

    config = request.app.state.config
    token = create_user_token(
        user_id=user.id,
        email=user.email,
        is_admin=user.is_admin,
        secret=config.jwt_secret,
    )

    return LoginResponse(
        token=token,
        user=LoginUserOut(id=user.id, email=user.email, is_admin=user.is_admin),
    )


@router.get("/dev-token", response_model=LoginResponse)
async def dev_token(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Auto-login as admin in dev mode. Disabled in production."""
    config = request.app.state.config
    if not config.dev:
        raise HTTPException(status_code=404, detail="Not found")

    result = await db.execute(
        select(User)
        .where(User.is_admin.is_(True), User.disabled_at.is_(None))
        .limit(1)
    )
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=503, detail="No admin user")

    token = create_user_token(
        user_id=user.id, email=user.email, is_admin=True, secret=config.jwt_secret,
    )
    return LoginResponse(
        token=token,
        user=LoginUserOut(id=user.id, email=user.email, is_admin=user.is_admin),
    )


@router.get("/me", response_model=MeResponse)
async def me(
    # Guests shouldn't hit ``/me`` — their JWT already carries all
    # the self-info they need (``room_id``, ``display_name``) and
    # this endpoint's payload shape is registered-user only. Use
    # ``forbid_guest`` instead of ``get_current_identity`` so they
    # get a clean 403 instead of a KeyError on ``.email``.
    identity: Identity = Depends(forbid_guest),
):
    """Return the current authenticated user's info."""
    if identity.claims is None or not hasattr(identity.claims, "email"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User claims not available",
        )
    return MeResponse(
        id=identity.claims.user_id,
        email=identity.claims.email,
        is_admin=identity.claims.is_admin,
    )


@router.post("/password", response_model=LoginResponse)
async def change_password(
    body: ChangePasswordRequest,
    request: Request,
    identity: Identity = Depends(forbid_guest),
    db: AsyncSession = Depends(get_db),
):
    """Change the caller's password (#1058).

    Every other session of the account ends; the response carries a
    fresh token so the caller stays signed in.
    """
    # A personal API key must not be able to take over the account.
    if identity.kind != "user" or identity.api_key_id is not None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Sign in with your password to change it",
        )
    user = await db.get(User, identity.id)
    if user is None or not verify_password(body.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )
    user.password_hash = hash_password(body.new_password)
    user.credentials_changed_at = datetime.now(timezone.utc)
    await db.commit()

    token = create_user_token(
        user_id=user.id,
        email=user.email,
        is_admin=user.is_admin,
        secret=request.app.state.config.jwt_secret,
    )
    return LoginResponse(
        token=token,
        user=LoginUserOut(id=user.id, email=user.email, is_admin=user.is_admin),
    )


# ── Guest acceptance ─────────────────────────────────────────────────


class GuestAuthRequest(BaseModel):
    token: str = Field(..., min_length=12, max_length=256)
    # Displayed in the room's participant list. Enforced length limit
    # keeps UI layout predictable; we don't try to sanitise further —
    # the frontend renders with autoescaping.
    display_name: str = Field(..., min_length=1, max_length=64)


class GuestAuthResponse(BaseModel):
    """Issued once per accepted invite. The client stores ``token``
    and replays it as ``Authorization: Bearer <jwt>`` or via WS
    subprotocol ``bearer.<jwt>``."""

    token: str
    user_id: str
    room_id: str
    display_name: str
    expires_at: datetime


# Fallback expiry when the invite has no ``expires_at`` of its own.
# Keeps leaked guest tokens from outliving their apparent purpose.
_DEFAULT_GUEST_EXPIRY = timedelta(hours=24)


@router.post(
    "/guest",
    status_code=status.HTTP_201_CREATED,
    response_model=GuestAuthResponse,
)
async def accept_guest_invite(
    body: GuestAuthRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Exchange an invite token for a scoped guest JWT.

    Atomically:
    1. Resolve the invite by ``lookup_hint`` and argon2-verify the
       submitted plaintext.
    2. Reject if revoked, expired, or at its ``max_uses``.
    3. Create a fresh ``User(is_anonymous=True, display_name=…)``
       and a ``Participant`` row in the invite's room.
    4. Increment ``use_count``.
    5. Issue a guest JWT bound to the room, clamped to the invite's
       expiry (or to ``_DEFAULT_GUEST_EXPIRY`` if the invite never
       expires).
    6. Broadcast ``RoomMembershipChangedOut`` so existing room
       members' UIs refresh — mirrors the registered-user path added
       in #19.
    """
    token = body.token
    hint = token[:12]

    invite = (
        await db.execute(
            select(RoomInviteLink).where(RoomInviteLink.lookup_hint == hint)
        )
    ).scalar_one_or_none()
    # Running argon2 on a sentinel keeps the error-path timing close
    # to the happy path. Purely defensive — the attack surface is
    # small, but the cost is negligible.
    if invite is None or not verify_invite_token(token, invite.token_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired invite",
        )

    now = datetime.now(timezone.utc)
    if invite.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invite has been revoked",
        )
    # SQLite returns naive datetimes; normalize before comparing so
    # a "-aware vs -naive" error can't pass as a happy path.
    expires_at_aware = (
        invite.expires_at.replace(tzinfo=timezone.utc)
        if invite.expires_at is not None and invite.expires_at.tzinfo is None
        else invite.expires_at
    )
    if expires_at_aware is not None and expires_at_aware <= now:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invite has expired",
        )
    # #790 — claim one use atomically: a separate check-then-increment let
    # concurrent accepts exceed ``max_uses``.
    claimed = await db.execute(
        update(RoomInviteLink)
        .where(
            RoomInviteLink.id == invite.id,
            RoomInviteLink.revoked_at.is_(None),
            or_(
                RoomInviteLink.max_uses.is_(None),
                RoomInviteLink.use_count < RoomInviteLink.max_uses,
            ),
        )
        .values(use_count=RoomInviteLink.use_count + 1)
    )
    if claimed.rowcount != 1:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invite has no uses remaining",
        )

    # An invite may outlive the room's active period. Gate current room state
    # before creating either the anonymous User or its Participant row.
    room = await db.get(Room, invite.room_id)
    if room is None:  # defensive: the FK normally cascades the invite
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired invite",
        )
    require_active_room(room)

    guest = User(
        email=None,
        password_hash=None,
        is_anonymous=True,
        display_name=body.display_name,
    )
    db.add(guest)
    await db.flush()

    participant = Participant(
        room_id=invite.room_id,
        user_id=guest.id,
        role="member",
    )
    db.add(participant)


    # Clamp expiry. A concrete invite expiry caps the JWT; unlimited
    # invites fall back to the default so tokens cannot persist
    # indefinitely. ``expires_at_aware`` was normalized above.
    expires_at = (
        min(expires_at_aware, now + _DEFAULT_GUEST_EXPIRY)
        if expires_at_aware is not None
        else now + _DEFAULT_GUEST_EXPIRY
    )

    config = request.app.state.config
    jwt_token = create_guest_token(
        user_id=guest.id,
        room_id=invite.room_id,
        invite_id=invite.id,
        display_name=guest.display_name or "",
        secret=config.jwt_secret,
        expires_at=expires_at,
    )

    await db.commit()
    await db.refresh(participant)

    invites_used_total.inc()

    # Best-effort UI-refresh push to *existing* room members. The
    # guest itself has no prior WS in this (or any) room, so the
    # only interesting audience is the people already subscribed —
    # their participant_ids are scoped by room, not by user_id.
    # (An earlier version of this code filtered by the newly-made
    # guest's user_id, which was always empty — the notification
    # never fired. Review feedback for PR C.)
    manager = getattr(request.app.state, "connection_manager", None)
    if manager is not None:
        from anygarden.ws.protocol import RoomMembershipChangedOut

        other_pids = (
            await db.execute(
                select(Participant.id).where(
                    Participant.room_id == invite.room_id,
                    Participant.id != participant.id,
                )
            )
        ).scalars().all()
        frame = RoomMembershipChangedOut(
            action="added", room_id=invite.room_id, user_id=guest.id
        )
        for pid in other_pids:
            await manager.send_to(pid, frame)

        # #732 — the frame above refreshes users' sidebars; the agents
        # seated in the room need the roster snapshot to see the guest.
        from anygarden.rooms.roster import broadcast_roster

        await broadcast_roster(manager, db, room_id=invite.room_id)

    return GuestAuthResponse(
        token=jwt_token,
        user_id=guest.id,
        room_id=invite.room_id,
        display_name=guest.display_name or "",
        expires_at=expires_at,
    )
