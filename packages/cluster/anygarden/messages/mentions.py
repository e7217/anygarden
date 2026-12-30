"""Show mention tokens as names wherever text is quoted outside the chat.

Messages store mentions as ``<@user:PARTICIPANT_ID>`` and ``<#room:ID>``.
The chat renders them; a search result, a run title or a task title is
plain text and has to do it here. Names are looked up when the text is
read, for the person reading it: storing a name would freeze it, and could
leave the name of a room the reader cannot open.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import Agent, Participant, Room, User

MENTION_TOKEN = re.compile(r"<@user:([^>]+)>|<#room:([^>]+)>")
_LEADING_MENTIONS = re.compile(r"^(?:\s*(?:<@user:[^>]*>|@everyone(?![\w-])))+\s*")
# A token an earlier length limit cut in half.
_CUT_TOKEN = re.compile(r"\s*<(?:@|#)[a-z]*(?::[\w-]*)?…?$")

UNKNOWN_USER = "알 수 없음"
UNKNOWN_ROOM = "방"
EMPTY_TITLE = "요청 작업"


def strip_leading_mentions(text: str) -> str:
    """Drop who the text is addressed to; what it asks comes after."""
    return _LEADING_MENTIONS.sub("", text)


def clip_title(text: str, limit: int) -> str:
    """At most ``limit`` characters, never ending inside a mention token."""
    if len(text) <= limit:
        return text
    end = limit - 1
    for token in MENTION_TOKEN.finditer(text):
        if token.start() < end < token.end():
            end = token.start()
            break
    return text[:end].rstrip() + "…"


async def participant_names(
    db: AsyncSession, participant_ids: Collection[str]
) -> dict[str, str]:
    """Participant id → the name shown for it; an unknown id is left out."""
    if not participant_ids:
        return {}
    rows = await db.execute(
        select(Participant.id, Agent.name, User.display_name, User.email)
        .outerjoin(Agent, Agent.id == Participant.agent_id)
        .outerjoin(User, User.id == Participant.user_id)
        .where(Participant.id.in_(participant_ids))
    )
    names: dict[str, str] = {}
    for pid, agent_name, display_name, email in rows:
        name = agent_name or display_name or (email.split("@")[0] if email else None)
        if name:
            names[pid] = name
    return names


async def mention_names(
    db: AsyncSession, texts: Iterable[str], visible_room_ids: Collection[str]
) -> tuple[dict[str, str], dict[str, str]]:
    """Names for the tokens in ``texts``: participant id → name, room id → name.

    Rooms outside ``visible_room_ids`` are left out, so they stay unnamed.
    """
    user_ids: set[str] = set()
    room_ids: set[str] = set()
    for text in texts:
        for match in MENTION_TOKEN.finditer(text):
            if match.group(1) is not None:
                user_ids.add(match.group(1))
            elif match.group(2) in visible_room_ids:
                room_ids.add(match.group(2))
    users = await participant_names(db, user_ids)
    rooms: dict[str, str] = {}
    if room_ids:
        rows = await db.execute(select(Room.id, Room.name).where(Room.id.in_(room_ids)))
        rooms = {rid: name for rid, name in rows}
    return users, rooms


def render_title(
    text: str, users: dict[str, str], rooms: dict[str, str], *, limit: int | None = None
) -> str:
    """One plain title: no addressee in front, names instead of ids."""

    def name(match: re.Match[str]) -> str:
        if match.group(1) is not None:
            return f"@{users.get(match.group(1), UNKNOWN_USER)}"
        return f"#{rooms.get(match.group(2), UNKNOWN_ROOM)}"

    title = _CUT_TOKEN.sub("…", MENTION_TOKEN.sub(name, strip_leading_mentions(text)))
    if title.strip() in {"", "…"}:
        return EMPTY_TITLE
    return title if limit is None else clip_title(title, limit)


async def render_titles(
    db: AsyncSession,
    titles: Sequence[str | None],
    *,
    visible_room_ids: Collection[str] = frozenset(),
    limit: int | None = None,
) -> list[str | None]:
    """Render ``titles`` together; an absent or empty one stays as it is."""
    users, rooms = await mention_names(db, [t for t in titles if t], visible_room_ids)
    return [render_title(t, users, rooms, limit=limit) if t else t for t in titles]
