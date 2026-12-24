"""The time zone a person means when they say "every day at 9"."""

from __future__ import annotations

from collections import Counter

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import Goal
from anygarden.db.workspace_action_models import DraftRequest


async def known_timezone(db: AsyncSession, user_id: str) -> str | None:
    """The person's IANA time zone, from what their browser last told us.

    A draft request carries it, and so does every routine they made in the
    browser. One routine may be meant for another place, so the zone most of
    them use wins, and the newest of equals. ``None`` when neither exists.
    """
    drafted = await db.scalar(
        select(DraftRequest.timezone)
        .where(DraftRequest.requested_by_user_id == user_id, DraftRequest.timezone.is_not(None))
        .order_by(DraftRequest.created_at.desc())
        .limit(1)
    )
    if drafted:
        return drafted
    configs = await db.scalars(
        select(Goal.trigger_config)
        .where(Goal.owner_id == user_id, Goal.trigger_type == "cron")
        .order_by(Goal.created_at.desc())
    )
    zones = Counter(c["timezone"] for c in configs if c and c.get("timezone"))
    # Equal counts keep the order they were met in: newest first.
    return zones.most_common(1)[0][0] if zones else None
