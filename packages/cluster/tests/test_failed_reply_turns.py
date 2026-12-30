"""A run that ends with a failure notice ends as ``failed``, not ``completed``.

The runtime posts one notice in the room when its engine call failed, timed
out or was refused. The notice is kept as a message, but the turn's record
must say what happened: the run history filter, the overview badge and the
agent that asked a peer all read it.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from anygarden.db.models import (
    ActivityLog,
    AgentTurn,
    AgentTurnAttempt,
    AgentTurnOutbox,
    Message,
    PeerAskGroup,
    PeerAskTarget,
)
from anygarden.db.repository import append_message
from anygarden.turns.service import (
    begin_completion,
    deliver_pending_outbox,
    finish_completion,
    record_lifecycle,
    recover_stalled_turns,
)
from tests.test_durable_turns import _create_and_deliver
from tests.test_durable_turns import turn_env as turn_env

NOTICE = "요청을 처리하지 못했습니다."
FAILURES = ["failed", "timeout", "retry_exhausted", "rejected"]


async def _begin(env, db, request_id: str, proof: dict, outcome: str | None, **overrides):
    fields = {
        "request_id": request_id, "room_id": env["room"],
        "participant_id": env["agent_participant"], "agent_id": env["agent"],
        "attempt_number": proof["turn_attempt"], "generation": proof["turn_generation"],
        "lease_token": proof["turn_lease"], "reply_outcome": outcome,
    }
    return await begin_completion(db, **{**fields, **overrides})


async def _reply(env, request_id: str, proof: dict, outcome: str | None) -> str:
    """Post a reply the way the websocket handler does; returns the decision."""
    async with env["factory"]() as db:
        decision = await _begin(env, db, request_id, proof, outcome)
        if decision.accepted:
            message = await append_message(db, env["room"], env["agent_participant"], NOTICE)
            await finish_completion(db, turn=decision.turn, attempt=decision.attempt,
                                    message_id=message.id, failure=decision.reply_outcome)
        await db.commit()
        return decision.outcome


async def _finished(env, request_id: str, proof: dict, outcome: str) -> bool:
    async with env["factory"]() as db:
        accepted = await record_lifecycle(db, agent_id=env["agent"], frame=SimpleNamespace(
            request_id=request_id, room_id=env["room"], event="handler_finished", outcome=outcome,
            turn_attempt=proof["turn_attempt"], turn_generation=proof["turn_generation"],
            turn_lease=proof["turn_lease"],
        ))
        await db.commit()
        return accepted


async def _state(env, request_id: str):
    async with env["factory"]() as db:
        turn = await db.get(AgentTurn, request_id)
        attempts = (await db.scalars(select(AgentTurnAttempt).where(
            AgentTurnAttempt.turn_id == request_id))).all()
        notices = await db.scalar(select(func.count()).select_from(Message).where(
            Message.content == NOTICE))
        events = (await db.scalars(select(ActivityLog).where(
            ActivityLog.request_id == request_id))).all()
        return turn, attempts, notices, events


@pytest.mark.asyncio
@pytest.mark.req("ENG-17")
@pytest.mark.parametrize("outcome", FAILURES)
async def test_failure_notice_is_posted_once_and_the_turn_fails(turn_env, outcome) -> None:
    request_id, _, manager = await _create_and_deliver(turn_env)
    proof = manager.frames[0].metadata

    assert await _reply(turn_env, request_id, proof, outcome) == "accept_failed"
    assert await _reply(turn_env, request_id, proof, outcome) == "idempotent"

    turn, [attempt], notices, events = await _state(turn_env, request_id)
    assert (turn.state, turn.terminal_reason) == ("failed", outcome)
    assert turn.accepted_message_id is not None and turn.completed_at is not None
    assert (attempt.state, attempt.outcome) == ("failed", outcome)
    assert notices == 1
    assert [e.details["outcome"] for e in events if e.event_type == "response_failed"] == [outcome]
    assert not [e for e in events if e.event_type == "response_sent"]


@pytest.mark.asyncio
@pytest.mark.req("ENG-17")
@pytest.mark.parametrize("late", ["failed", "cancelled"])
async def test_lifecycle_after_the_notice_is_logged_but_changes_nothing(turn_env, late) -> None:
    request_id, _, manager = await _create_and_deliver(turn_env)
    proof = manager.frames[0].metadata
    await _reply(turn_env, request_id, proof, "failed")

    assert await _finished(turn_env, request_id, proof, late) is True

    turn, [attempt], _, events = await _state(turn_env, request_id)
    assert (turn.state, turn.terminal_reason, attempt.outcome) == ("failed", "failed", "failed")
    assert not [e for e in events if e.event_type == "stale_completion"]
    # Another lease's frame is still refused.
    assert await _finished(turn_env, request_id, {**proof, "turn_lease": "other"}, "failed") is False


@pytest.mark.asyncio
@pytest.mark.req("ENG-17")
async def test_failed_turn_is_never_run_again(turn_env) -> None:
    request_id, _, manager = await _create_and_deliver(turn_env)
    proof = manager.frames[0].metadata
    await _reply(turn_env, request_id, proof, "timeout")
    await _finished(turn_env, request_id, proof, "timeout")

    result = await recover_stalled_turns(
        turn_env["factory"], manager, now=datetime.now(UTC) + timedelta(days=1))
    assert (result.redispatched, result.failed) == (0, 0)
    assert await deliver_pending_outbox(turn_env["factory"], manager) == 0
    assert manager.broadcasts == []
    assert len(manager.frames) == 1


@pytest.mark.asyncio
@pytest.mark.req("ENG-17")
async def test_rejected_turn_closes_before_its_notice_and_still_posts_it(turn_env) -> None:
    """The runtime reports a busy room first and posts the notice after."""
    request_id, _, manager = await _create_and_deliver(turn_env)
    proof = manager.frames[0].metadata
    assert await _finished(turn_env, request_id, proof, "rejected") is True

    # Closed already: a lost notice cannot leave it open or start it again.
    turn, [attempt], notices, _ = await _state(turn_env, request_id)
    assert (turn.state, turn.terminal_reason, attempt.outcome) == ("failed", "rejected", "rejected")
    assert (turn.accepted_message_id, notices) == (None, 0)
    result = await recover_stalled_turns(
        turn_env["factory"], manager, now=datetime.now(UTC) + timedelta(days=1))
    assert (result.redispatched, result.failed) == (0, 0)
    async with turn_env["factory"]() as db:
        assert await db.scalar(select(func.count()).select_from(AgentTurnOutbox).where(
            AgentTurnOutbox.turn_id == request_id, AgentTurnOutbox.state == "pending")) == 0

    # Only the refused attempt may speak, and only once.
    async with turn_env["factory"]() as db:
        forged = await _begin(turn_env, db, request_id, proof, "rejected", lease_token="other")
        answer = await _begin(turn_env, db, request_id, proof, None)
        await db.commit()
    assert (forged.outcome, answer.outcome) == ("stale", "stale")
    assert await _reply(turn_env, request_id, proof, "rejected") == "accept_failed"
    assert await _reply(turn_env, request_id, proof, "rejected") == "idempotent"
    turn, _, notices, _ = await _state(turn_env, request_id)
    assert (turn.state, notices) == ("failed", 1)
    assert turn.accepted_message_id is not None


@pytest.mark.asyncio
@pytest.mark.req("ENG-17")
async def test_asking_agent_learns_that_its_peer_failed(turn_env) -> None:
    request_id, _, manager = await _create_and_deliver(turn_env)
    async with turn_env["factory"]() as db:
        group = PeerAskGroup(
            room_id=turn_env["room"], caller_request_id=str(uuid4()),
            caller_participant_id=turn_env["user_participant"], state="collecting",
            deadline_at=datetime.now(UTC) + timedelta(hours=1),
        )
        db.add(group)
        await db.flush()
        target = PeerAskTarget(
            group_id=group.id, request_id=request_id, question="확인해 주세요",
            target_participant_id=turn_env["agent_participant"], state="waiting",
        )
        db.add(target)
        await db.commit()
        target_id = target.id
    await _reply(turn_env, request_id, manager.frames[0].metadata, "failed")
    async with turn_env["factory"]() as db:
        target = await db.get(PeerAskTarget, target_id)
        assert (target.state, target.reason) == ("failed", "failed")
        assert target.reply_message_id is not None
