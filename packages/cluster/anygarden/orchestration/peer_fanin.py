"""Async fan-in for ``ask_peer`` questions (#762).

``ask_peer`` used to post a caller's questions only after its final reply,
so the caller never saw the answers and nothing woke it again. The flow is
now:

1. ``ask_peer`` opens (or joins) a :class:`PeerAskGroup` for the caller's
   turn, posts each question in the trigger's thread at once, and starts
   the peer's turn (:func:`post_question`).
2. The caller's reply for that turn is not posted; it is kept as the
   group's draft (:func:`absorb_caller_reply`) and the turn closes.
3. Every terminal turn transition calls :func:`on_turn_terminal`, which
   settles the matching target row or marks the caller closed. When both
   sides are done the group becomes ``ready``.
4. The turn-recovery worker (:func:`dispatch_peer_ask_groups`) settles
   targets whose peer turn will not settle them itself (never started,
   missing, or past the group's last-resort cap), wakes the caller of
   every ``ready`` group with a hidden result message in the caller's
   original conversation, and keeps the caller's "waiting for peers"
   indicator alive meanwhile.

#1006 — a peer that was asked may ask on. Its turn then ends with a draft
too, and the question it was answering waits for that group
(``awaiting_group_id``) instead of settling; when the peer is woken, the
question follows the peer's wake turn and settles with its final answer.
Every group of one person's message shares a ``chain_id``; a chain never
asks an agent that is already answering higher up in it, and a person can
stop the whole chain (:func:`cancel_chain`).

The state lives in the database because peer work often takes minutes and
must survive a restart. Only :func:`dispatch_peer_ask_groups` broadcasts;
everything else runs inside the caller's transaction.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import (
    AgentTurn,
    AgentTurnAttempt,
    Message,
    Participant,
    PeerAskGroup,
    PeerAskTarget,
)

logger = structlog.get_logger(__name__)

# Last-resort cap on a whole group (#900). A peer that is working is
# waited for; the turn system ends stalled turns, so this only guards
# against a turn that keeps renewing its lease forever.
DEFAULT_DEADLINE_SECONDS = 86400
# How long a peer turn may sit unstarted (agent not connected, machine
# down) before its question is settled as ``peer_unavailable``. Generous,
# because a peer may be queued behind its own earlier turn.
DEFAULT_START_TIMEOUT_SECONDS = 900
WAITING_HEARTBEAT_SECONDS = 3.0
MAX_ORIGIN_CHARS = 1000
RESULTS_SYSTEM_ORIGIN = "peer_ask_results"
TERMINAL_TARGET_STATES = frozenset({"completed", "failed", "cancelled", "timeout"})

# group_id → monotonic time of the last "waiting" typing frame.
_last_heartbeat: dict[str, float] = {}


def _env_seconds(name: str, default: int) -> int:
    raw = os.environ.get(name)
    try:
        value = int(raw) if raw else default
    except ValueError:
        value = default
    return max(1, value)


def deadline_seconds() -> int:
    return _env_seconds("ANYGARDEN_PEER_ASK_DEADLINE_SEC", DEFAULT_DEADLINE_SECONDS)


def start_timeout_seconds() -> int:
    return _env_seconds(
        "ANYGARDEN_PEER_ASK_START_TIMEOUT_SEC", DEFAULT_START_TIMEOUT_SECONDS
    )


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


async def group_for_caller(db: AsyncSession, request_id: str) -> PeerAskGroup | None:
    return (
        await db.execute(
            select(PeerAskGroup).where(PeerAskGroup.caller_request_id == request_id)
        )
    ).scalar_one_or_none()


async def target_for_turn(db: AsyncSession, request_id: str) -> PeerAskTarget | None:
    return (
        await db.execute(
            select(PeerAskTarget).where(PeerAskTarget.request_id == request_id)
        )
    ).scalar_one_or_none()


async def _targets(db: AsyncSession, group_id: str) -> list[PeerAskTarget]:
    return list(
        (
            await db.execute(
                select(PeerAskTarget)
                .where(PeerAskTarget.group_id == group_id)
                .order_by(PeerAskTarget.created_at, PeerAskTarget.id)
            )
        ).scalars()
    )


@dataclass
class ChainPosition:
    """Where a group opened by a turn sits in its question chain (#1006)."""

    parent_target_id: str | None
    chain_id: str | None
    depth: int


async def chain_position(db: AsyncSession, turn: AgentTurn | None) -> ChainPosition:
    """The chain a question asked from *turn* joins, and at what depth.

    A turn that answers a question (or a peer's wake turn, which the
    question follows) asks one level deeper. A caller's own wake turn asks
    again at its group's level. Anything else starts a new chain.
    """
    if turn is None:
        return ChainPosition(None, None, 1)
    row = await target_for_turn(db, turn.request_id)
    if row is not None:
        parent = await db.get(PeerAskGroup, row.group_id)
        if parent is not None:
            return ChainPosition(row.id, parent.chain_id or parent.id, parent.depth + 1)
    woken = (
        await db.execute(
            select(PeerAskGroup).where(PeerAskGroup.wake_request_id == turn.request_id)
        )
    ).scalars().first()
    if woken is not None:
        return ChainPosition(
            woken.parent_target_id, woken.chain_id or woken.id, woken.depth
        )
    return ChainPosition(None, None, 1)


async def chain_ancestor_agents(db: AsyncSession, position: ChainPosition) -> set[str]:
    """Agents answering higher up the chain: asking one would loop."""
    agents: set[str] = set()
    seen: set[str] = set()
    target_id = position.parent_target_id
    while target_id is not None and target_id not in seen:
        seen.add(target_id)
        target = await db.get(PeerAskTarget, target_id)
        if target is None:
            break
        group = await db.get(PeerAskGroup, target.group_id)
        if group is None:
            break
        if group.caller_agent_id:
            agents.add(group.caller_agent_id)
        target_id = group.parent_target_id
    return agents


async def chain_question_count(db: AsyncSession, chain_id: str | None) -> int:
    if chain_id is None:
        return 0
    return int(
        await db.scalar(
            select(func.count(PeerAskTarget.id))
            .join(PeerAskGroup, PeerAskGroup.id == PeerAskTarget.group_id)
            .where(PeerAskGroup.chain_id == chain_id)
        )
        or 0
    )


async def open_or_join_group(
    db: AsyncSession, *, caller_turn: AgentTurn, caller_participant_id: str
) -> PeerAskGroup:
    """Return the caller turn's group, creating it on the first ask."""
    group = await group_for_caller(db, caller_turn.request_id)
    if group is not None:
        return group
    position = await chain_position(db, caller_turn)
    group_id = str(uuid4())
    trigger = (
        await db.get(Message, caller_turn.trigger_message_id)
        if caller_turn.trigger_message_id
        else None
    )
    group = PeerAskGroup(
        id=group_id,
        room_id=caller_turn.room_id,
        caller_participant_id=caller_participant_id,
        caller_agent_id=caller_turn.agent_id,
        caller_request_id=caller_turn.request_id,
        trigger_message_id=caller_turn.trigger_message_id,
        scope_thread_root_id=(
            trigger.root_message_id if trigger is not None else caller_turn.thread_root_id
        ),
        state="collecting",
        deadline_at=_now() + timedelta(seconds=deadline_seconds()),
        parent_target_id=position.parent_target_id,
        chain_id=position.chain_id or group_id,
        depth=position.depth,
    )
    # Two ask_peer calls from one turn can race to create the group; the
    # loser re-reads the winner's row instead of failing its questions.
    try:
        async with db.begin_nested():
            db.add(group)
            await db.flush()
    except IntegrityError:
        existing = await group_for_caller(db, caller_turn.request_id)
        if existing is None:
            raise
        return existing
    return group


@dataclass
class PostedQuestion:
    target: PeerAskTarget
    message: Message
    turn: AgentTurn
    # #1006 — the target was seated in the room for this question.
    seated: bool = False


async def post_question(
    db: AsyncSession,
    *,
    group: PeerAskGroup,
    target: Participant,
    question: str,
    references: list[dict[str, Any]] | None = None,
) -> PostedQuestion:
    """Post one question in the trigger's thread and start the peer's turn.

    The question is authored by the caller and mentions the target; the
    peer's turn answers this row, so a question it asks in turn opens a
    group one level deeper (:func:`chain_position`). The target row is
    flushed before the turn exists so a turn that is born cancelled (agent
    not running) settles it through ``on_turn_terminal``.
    """
    from anygarden.messages.service import append_message
    from anygarden.turns.service import create_turn

    # Anchor on the message the exchange started from: after a wake the
    # trigger is the hidden result message, which cannot host a visible
    # thread.
    origin = await _origin_message(db, group)
    thread_root = (
        (origin.root_message_id or origin.id)
        if origin is not None
        else group.scope_thread_root_id
    )
    row_id = str(uuid4())
    metadata: dict[str, Any] = {
        "mentions": [{"type": "user", "id": target.id}],
        "peer_ask": {
            "via": "tool",
            "group_id": group.id,
            "target_id": row_id,
            "chain_id": group.chain_id,
            "depth": group.depth,
        },
        "peer_depth": 1,
        "kind": "peer_query",
    }
    # #969 — files the caller named; the peer's turn downloads them into
    # its inbox like any attached file.
    if references:
        metadata["references"] = references
    msg = await append_message(
        db,
        group.room_id,
        group.caller_participant_id,
        f"<@user:{target.id}> {question}",
        metadata,
        thread_root_id=thread_root,
    )
    rid = str(uuid4())
    row = PeerAskTarget(
        id=row_id,
        group_id=group.id,
        target_participant_id=target.id,
        question=question,
        question_message_id=msg.id,
        request_id=rid,
        state="pending",
        forwarded_requests=[],
    )
    db.add(row)
    await db.flush()
    turn = await create_turn(
        db,
        room_id=group.room_id,
        participant_id=target.id,
        agent_id=target.agent_id,
        trigger_message_id=msg.id,
        thread_root_id=msg.root_message_id,
        request_id=rid,
    )
    return PostedQuestion(target=row, message=msg, turn=turn)


async def absorb_caller_reply(db: AsyncSession, *, request_id: str, content: str) -> bool:
    """Keep a caller's reply as its draft instead of posting it.

    Returns ``False`` when the turn asked no peers (post normally).
    """
    group = await group_for_caller(db, request_id)
    if group is None:
        return False
    text = content.strip()
    if text:
        group.caller_draft = (
            f"{group.caller_draft}\n\n{text}" if group.caller_draft else text
        )
    return True


async def record_forwarded_request(
    db: AsyncSession, *, request_id: str, participant_id: str, question: str
) -> bool:
    """Hand a hop-2 peer's own ``ask_peer`` call back to its caller."""
    row = await target_for_turn(db, request_id)
    if row is None:
        return False
    row.forwarded_requests = [
        *(row.forwarded_requests or []),
        {"participant_id": participant_id, "question": question},
    ]
    return True


def _target_outcome(turn: AgentTurn) -> tuple[str, str | None]:
    if turn.state == "completed":
        if turn.terminal_reason == "agent_skipped":
            return "completed", "declined"
        return "completed", None
    return turn.state, turn.terminal_reason


async def _asked_on(db: AsyncSession, turn: AgentTurn) -> PeerAskGroup | None:
    """The group a peer's turn opened when it asked on (#1006)."""
    if turn.state != "completed" or turn.terminal_reason != "awaiting_peers":
        return None
    group = await group_for_caller(db, turn.request_id)
    if group is None or group.state not in {"collecting", "ready", "waking"}:
        return None
    return group


async def on_turn_terminal(db: AsyncSession, turn: AgentTurn) -> None:
    """Settle the fan-in state a terminal turn belongs to (DB only)."""
    row = await target_for_turn(db, turn.request_id)
    if row is not None and row.state not in TERMINAL_TARGET_STATES:
        asked_on = await _asked_on(db, turn)
        if asked_on is not None:
            # The peer answers once its own peers have; the question
            # follows its wake turn (:func:`_follow_wake`).
            row.awaiting_group_id = asked_on.id
            row = None
    if row is not None and row.state not in TERMINAL_TARGET_STATES:
        row.state, row.reason = _target_outcome(turn)
        row.reply_message_id = turn.accepted_message_id
        row.finished_at = _now()
        group = await db.get(PeerAskGroup, row.group_id)
        if group is not None:
            await _mark_ready_if_done(db, group)
    group = await group_for_caller(db, turn.request_id)
    if group is not None and group.caller_closed_at is None:
        group.caller_closed_at = _now()
        await _mark_ready_if_done(db, group)


async def _mark_ready_if_done(db: AsyncSession, group: PeerAskGroup) -> None:
    if group.state != "collecting" or group.caller_closed_at is None:
        return
    targets = await _targets(db, group.id)
    if all(t.state in TERMINAL_TARGET_STATES for t in targets):
        group.state = "ready"


async def _origin_message(db: AsyncSession, group: PeerAskGroup) -> Message | None:
    """The message the whole exchange started from (skips earlier wakes)."""
    msg = await db.get(Message, group.trigger_message_id) if group.trigger_message_id else None
    seen: set[str] = set()
    while msg is not None and msg.id not in seen:
        seen.add(msg.id)
        origin_id = ((msg.extra_metadata or {}).get(RESULTS_SYSTEM_ORIGIN) or {}).get(
            "origin_message_id"
        )
        if not origin_id:
            return msg
        msg = await db.get(Message, origin_id)
    return msg


# Plain-language notes for reasons the fan-in itself assigns, so the
# caller can tell the user why a peer has no answer.
_REASON_NOTES = {
    "peer_unavailable": (
        "This agent never started working on the question "
        "(it is probably not connected)."
    ),
    "deadline": "This agent was still working when the waiting limit ran out.",
    "turn_missing": "This agent's turn no longer exists.",
    "rejected": "This agent was busy with other requests and did not take the question.",
}


def render_results(
    *,
    caller_pid: str,
    origin: str | None,
    draft: str | None,
    entries: list[dict[str, Any]],
) -> str:
    """Build the wake message the caller reads to write its final answer."""
    lines = [
        (
            f"<@user:{caller_pid}> [ask_peer results] The peers you asked have "
            "finished. Write your final answer to the user now, in one message, "
            "using these results together with your own findings. Say which "
            "peer failed or timed out and why. Do not ask again for anything "
            "already answered here."
        ),
    ]
    if origin:
        excerpt = origin if len(origin) <= MAX_ORIGIN_CHARS else origin[:MAX_ORIGIN_CHARS] + "…"
        lines += ["", "Original request:", excerpt]
    if draft:
        lines += ["", "Your draft from before you asked (not posted):", draft]
    for i, e in enumerate(entries, 1):
        status = e["state"] + (f" ({e['reason']})" if e.get("reason") else "")
        lines += ["", f"{i}. {e['name']} — {status}"]
        if e["state"] != "completed" and e.get("reason") in _REASON_NOTES:
            lines.append(_REASON_NOTES[e["reason"]])
        lines.append(f"Question: {e['question']}")
        if e.get("answer"):
            lines += ["Answer:", e["answer"]]
        elif e["state"] == "completed":
            lines.append("Answer: (no reply was posted)")
        for fwd in e.get("forwarded") or []:
            lines.append(
                f"It asked you to ask {fwd['name']}: {fwd['question']} "
                "(call ask_peer yourself if you still need this)"
            )
    return "\n".join(lines)


async def _open_caller_task(db: AsyncSession, group: PeerAskGroup) -> str | None:
    """The task the caller was working on when it asked, if still open.

    The wake turn continues that work, so it must stay bound to the task:
    an unbound turn cannot report the task done and the task would sit
    in_progress forever.
    """
    from anygarden.db.models import Task
    from anygarden.tasks_status import TERMINAL_STATUSES

    caller_turn = await db.get(AgentTurn, group.caller_request_id)
    if caller_turn is None or caller_turn.task_id is None:
        return None
    task = await db.get(Task, caller_turn.task_id)
    if task is None or task.status in TERMINAL_STATUSES:
        return None
    return task.id


async def _wake(db: AsyncSession, group: PeerAskGroup) -> Message | None:
    """Post the hidden result message and start the caller's next turn."""
    from anygarden.messages.service import append_message
    from anygarden.rooms.roster import build_participants_brief
    from anygarden.turns.service import create_turn

    caller = await db.get(Participant, group.caller_participant_id)
    agent_id = group.caller_agent_id or (caller.agent_id if caller else None)
    if caller is None or agent_id is None:
        group.state = "abandoned"
        logger.warning("peer_ask.abandoned", group_id=group.id, reason="caller_gone")
        await _follow_wake(db, group, None)
        return None

    names = {b.id: b.display_name for b in await build_participants_brief(db, room_id=group.room_id)}
    entries: list[dict[str, Any]] = []
    for t in await _targets(db, group.id):
        reply_id = t.reply_message_id
        if reply_id is None and t.state == "completed":
            turn = await db.get(AgentTurn, t.request_id)
            reply_id = turn.accepted_message_id if turn is not None else None
        reply = await db.get(Message, reply_id) if reply_id else None
        entries.append({
            "name": names.get(t.target_participant_id, t.target_participant_id),
            "state": t.state,
            "reason": t.reason,
            "question": t.question,
            "answer": reply.content if reply is not None else None,
            "forwarded": [
                {
                    "name": names.get(f.get("participant_id", ""), f.get("participant_id")),
                    "question": f.get("question", ""),
                }
                for f in t.forwarded_requests or []
            ],
        })
    origin = await _origin_message(db, group)
    content = render_results(
        caller_pid=caller.id,
        origin=origin.content if origin is not None else None,
        draft=group.caller_draft,
        entries=entries,
    )
    msg = await append_message(
        db,
        group.room_id,
        None,
        content,
        {
            "mentions": [{"type": "user", "id": caller.id}],
            "system_origin": RESULTS_SYSTEM_ORIGIN,
            RESULTS_SYSTEM_ORIGIN: {
                "group_id": group.id,
                "origin_message_id": origin.id if origin is not None else None,
            },
        },
        thread_root_id=group.scope_thread_root_id,
    )
    rid = str(uuid4())
    turn = await create_turn(
        db,
        room_id=group.room_id,
        participant_id=caller.id,
        agent_id=agent_id,
        trigger_message_id=msg.id,
        thread_root_id=msg.root_message_id,
        task_id=await _open_caller_task(db, group),
        request_id=rid,
    )
    group.wake_request_id = rid
    group.woken_at = _now()
    group.state = "woken" if turn.state == "pending" else "abandoned"
    if group.state == "abandoned":
        logger.warning(
            "peer_ask.abandoned", group_id=group.id, reason=turn.terminal_reason
        )
    await _follow_wake(db, group, turn)
    if group.id == group.chain_id:
        await _log_chain(db, group)
    return msg


async def _follow_wake(
    db: AsyncSession, group: PeerAskGroup, turn: AgentTurn | None
) -> None:
    """Hand the questions waiting on *group* over to the caller's wake turn.

    The caller was a peer answering those questions (#1006); its wake turn
    now writes that answer, so its terminal transition settles them. A
    wake that could not start settles them as failed.
    """
    rows = (
        await db.execute(
            select(PeerAskTarget).where(PeerAskTarget.awaiting_group_id == group.id)
        )
    ).scalars().all()
    now = _now()
    for row in rows:
        row.awaiting_group_id = None
        if turn is not None and turn.state == "pending":
            row.request_id = turn.request_id
            continue
        _settle(row, "failed", (turn.terminal_reason if turn else None) or "caller_gone", now)
        parent = await db.get(PeerAskGroup, row.group_id)
        if parent is not None:
            await _mark_ready_if_done(db, parent)


async def _log_chain(db: AsyncSession, root: PeerAskGroup) -> None:
    """Record how far one person's message spread (#1006 observability)."""
    rows = (
        await db.execute(
            select(PeerAskGroup.depth, PeerAskTarget.target_participant_id)
            .join(PeerAskTarget, PeerAskTarget.group_id == PeerAskGroup.id)
            .where(PeerAskGroup.chain_id == root.chain_id)
        )
    ).all()
    logger.info(
        "peer_ask.chain_settled",
        chain_id=root.chain_id,
        room_id=root.room_id,
        max_depth=max((d for d, _ in rows), default=0),
        questions=len(rows),
        peers=len({pid for _, pid in rows}),
        duration_s=round((_now() - _aware(root.created_at)).total_seconds(), 1),
    )


async def _last_attempt_times(
    db: AsyncSession, request_ids: list[str]
) -> dict[str, datetime]:
    """Latest time each turn's attempts were leased or ended."""
    if not request_ids:
        return {}
    ran = func.max(func.coalesce(AgentTurnAttempt.ended_at, AgentTurnAttempt.leased_at))
    rows = (
        await db.execute(
            select(AgentTurnAttempt.turn_id, ran)
            .where(AgentTurnAttempt.turn_id.in_(request_ids))
            .group_by(AgentTurnAttempt.turn_id)
        )
    ).all()
    return {rid: at for rid, at in rows if at is not None}


def _settle(target: PeerAskTarget, state: str, reason: str | None, now: datetime) -> None:
    target.state = state
    target.reason = reason
    target.finished_at = now


async def _advance_collecting(db: AsyncSession, now: datetime) -> None:
    """Settle targets by their peer turn's state; re-check group readiness.

    A peer turn that has started is left to the turn system: every terminal
    transition settles its target through :func:`on_turn_terminal`. What
    the turn system cannot settle is handled here (#900):

    - the turn is gone → ``failed (turn_missing)``
    - the turn is terminal but the hook missed the row → its real outcome
    - the turn never started within :func:`start_timeout_seconds` →
      ``timeout (peer_unavailable)``; the turn itself is left alone
    - the group passed ``deadline_at`` (last-resort cap) → ``timeout
      (deadline)``

    The terminal hook decides readiness from its own transaction, so a peer
    and the caller closing at the same moment can each miss the other's
    write; re-checking every closed-caller group here repairs that.
    """
    from anygarden.turns.service import ACTIVE_ATTEMPT_STATES, TERMINAL_TURN_STATES

    start_cutoff = now - timedelta(seconds=start_timeout_seconds())
    rows = (
        await db.execute(
            select(PeerAskTarget, PeerAskGroup, AgentTurn, AgentTurnAttempt.id)
            .join(PeerAskGroup, PeerAskGroup.id == PeerAskTarget.group_id)
            .outerjoin(AgentTurn, AgentTurn.request_id == PeerAskTarget.request_id)
            .outerjoin(
                AgentTurnAttempt,
                (AgentTurnAttempt.turn_id == PeerAskTarget.request_id)
                & AgentTurnAttempt.state.in_(ACTIVE_ATTEMPT_STATES),
            )
            .where(
                PeerAskGroup.state == "collecting",
                PeerAskTarget.state.notin_(TERMINAL_TARGET_STATES),
            )
        )
    ).all()
    touched: dict[str, PeerAskGroup] = {}
    unstarted: list[tuple[PeerAskTarget, PeerAskGroup]] = []
    for target, group, turn, active_attempt_id in rows:
        if target.awaiting_group_id is not None:
            if _aware(group.deadline_at) <= now:
                target.awaiting_group_id = None
                _settle(target, "timeout", "deadline", now)
                touched[group.id] = group
            else:
                await _repair_awaiting(db, target, now)
                if target.state in TERMINAL_TARGET_STATES:
                    touched[group.id] = group
            continue
        if turn is None:
            _settle(target, "failed", "turn_missing", now)
        elif turn.state in TERMINAL_TURN_STATES:
            _settle(target, *_target_outcome(turn), now)
            target.reply_message_id = turn.accepted_message_id
        elif _aware(group.deadline_at) <= now:
            _settle(target, "timeout", "deadline", now)
        elif (
            active_attempt_id is None
            and turn.state in {"pending", "retrying"}
            and _aware(turn.created_at) <= start_cutoff
        ):
            unstarted.append((target, group))
            continue
        else:
            continue
        touched[group.id] = group

    # A retrying turn already ran once: count its wait from when the last
    # attempt ended, not from when the question was asked.
    last_run = await _last_attempt_times(db, [t.request_id for t, _ in unstarted])
    for target, group in unstarted:
        ran = last_run.get(target.request_id)
        if ran is not None and _aware(ran) > start_cutoff:
            continue
        _settle(target, "timeout", "peer_unavailable", now)
        touched[group.id] = group

    closed = (
        await db.execute(
            select(PeerAskGroup).where(
                PeerAskGroup.state == "collecting",
                PeerAskGroup.caller_closed_at.isnot(None),
            )
        )
    ).scalars().all()
    for group in closed:
        touched[group.id] = group
    for group in touched.values():
        await _mark_ready_if_done(db, group)


async def _repair_awaiting(db: AsyncSession, target: PeerAskTarget, now: datetime) -> None:
    """Resolve a waiting question whose awaited group moved on without it."""
    awaited = await db.get(PeerAskGroup, target.awaiting_group_id)
    if awaited is None or awaited.state in {"abandoned", "cancelled"}:
        target.awaiting_group_id = None
        _settle(target, "failed", "caller_gone", now)
    elif awaited.state == "woken" and awaited.wake_request_id:
        target.awaiting_group_id = None
        target.request_id = awaited.wake_request_id


async def _heartbeat(
    db: AsyncSession, manager: Any, typing_tracker: Any | None = None
) -> None:
    from anygarden.ws.protocol import TypingOut

    waiting = (
        await db.execute(
            select(PeerAskGroup).where(
                PeerAskGroup.state == "collecting",
                PeerAskGroup.caller_closed_at.isnot(None),
            )
        )
    ).scalars().all()
    live = {g.id for g in waiting}
    for gid in [g for g in _last_heartbeat if g not in live]:
        _last_heartbeat.pop(gid, None)
    if not waiting:
        return
    now = time.monotonic()
    names: dict[str, dict[str, str]] = {}
    for group in waiting:
        if now - _last_heartbeat.get(group.id, 0.0) < WAITING_HEARTBEAT_SECONDS:
            continue
        _last_heartbeat[group.id] = now
        if group.room_id not in names:
            from anygarden.rooms.roster import build_participants_brief

            names[group.room_id] = {
                b.id: b.display_name
                for b in await build_participants_brief(db, room_id=group.room_id)
            }
        targets = await _targets(db, group.id)
        # #893 — waiting is still working time: keep the caller's typing
        # run alive in the tracker so its elapsed time carries on.
        elapsed_ms = None
        if typing_tracker is not None:
            typing_tracker.set_typing(group.room_id, group.caller_participant_id, True)
            elapsed_ms = typing_tracker.elapsed_ms(
                group.room_id, group.caller_participant_id
            )
        await manager.broadcast(
            group.room_id,
            TypingOut(
                room_id=group.room_id,
                participant_id=group.caller_participant_id,
                is_typing=True,
                stage="waiting_peers",
                waiting_done=sum(t.state in TERMINAL_TARGET_STATES for t in targets),
                waiting_total=len(targets),
                waiting_names=[
                    names[group.room_id].get(t.target_participant_id, "")
                    for t in targets
                ],
                elapsed_ms=elapsed_ms,
            ),
        )


async def dispatch_peer_ask_groups(
    session_factory: Any, manager: Any | None, *, typing_tracker: Any | None = None
) -> int:
    """Expire, wake and keep alive fan-in groups; return how many woke."""
    now = _now()
    async with session_factory() as db:
        await _advance_collecting(db, now)
        await db.commit()
        ready_ids = (
            await db.execute(select(PeerAskGroup.id).where(PeerAskGroup.state == "ready"))
        ).scalars().all()

    woken = 0
    for gid in ready_ids:
        try:
            woken += await _wake_one(session_factory, manager, gid, typing_tracker)
        # One bad group must not stall the others or the rest of the tick.
        except Exception:
            logger.exception("peer_ask.wake_failed", group_id=gid)

    if manager is not None:
        async with session_factory() as db:
            await _heartbeat(db, manager, typing_tracker)
    return woken


async def _wake_one(
    session_factory: Any, manager: Any | None, gid: str, typing_tracker: Any | None = None
) -> int:
    """Claim and wake one ready group; return 1 when the caller was woken."""
    from anygarden.messages.serialization import message_to_frame
    from anygarden.ws.protocol import TypingOut

    async with session_factory() as db:
        # Claim the group so two workers never wake a caller twice; the
        # claim rolls back with the wake if anything fails before commit.
        claimed = await db.execute(
            update(PeerAskGroup)
            .where(PeerAskGroup.id == gid, PeerAskGroup.state == "ready")
            .values(state="waking")
        )
        if claimed.rowcount != 1:
            return 0
        group = await db.get(PeerAskGroup, gid)
        if group is None:
            return 0
        msg = await _wake(db, group)
        await db.commit()
        room_id = group.room_id
        caller_pid = group.caller_participant_id
        durable = group.state == "woken"
    _last_heartbeat.pop(gid, None)
    if typing_tracker is not None:
        typing_tracker.set_typing(room_id, caller_pid, False)
    if manager is not None:
        await manager.broadcast(
            room_id,
            TypingOut(room_id=room_id, participant_id=caller_pid, is_typing=False),
        )
        if msg is not None:
            # The caller receives the message through its durable turn;
            # everyone else gets the (UI-hidden) row for history parity.
            frame = message_to_frame(msg)
            await manager.broadcast_tailored(
                room_id,
                lambda pid: None if durable and pid == caller_pid else frame,
            )
    return 1 if durable else 0
