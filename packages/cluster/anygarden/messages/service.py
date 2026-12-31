"""Message service — append and paginate, integrating with the repository."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal
from uuid import uuid4

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from anygarden.db.models import (
    AgentTurn,
    AgentTurnTask,
    Message,
    Participant,
    Room,
    User,
)
from anygarden.db.repository import append_message as _repo_append
from anygarden.db.repository import replay_since_seq

if TYPE_CHECKING:
    from anygarden.db.models import Task
    from anygarden.ws.manager import ConnectionManager


async def append_message(
    db: AsyncSession,
    room_id: str,
    participant_id: str | None,
    content: str,
    metadata: dict | None = None,
    *,
    thread_root_id: str | None = None,
) -> Message:
    """Persist a root or direct reply and return it with assigned room seq.

    Clients provide only ``thread_root_id``. The server locks and validates
    that it names a top-level message in the same room, then derives both
    stored relationship columns. This rejects cross-room and nested replies.
    """
    parent_message_id: str | None = None
    root_message_id: str | None = None
    if thread_root_id is not None:
        root = await get_thread_root(db, room_id, thread_root_id, for_update=True)
        parent_message_id = root.id
        root_message_id = root.id
    return await _repo_append(
        db,
        room_id,
        participant_id,
        content,
        metadata,
        parent_message_id=parent_message_id,
        root_message_id=root_message_id,
    )


async def get_thread_root(
    db: AsyncSession,
    room_id: str,
    root_message_id: str,
    *,
    for_update: bool = False,
) -> Message:
    """Return a same-room top-level message or raise a stable API error."""

    stmt = select(Message).where(
        Message.id == root_message_id,
        Message.room_id == room_id,
    )
    if for_update:
        stmt = stmt.with_for_update()
    root = await db.scalar(stmt)
    if root is None:
        # Same response for an unknown id and a root in another room so the
        # endpoint does not become a cross-room message-id oracle.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Thread root not found",
        )
    if root.root_message_id is not None or root.parent_message_id is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Thread root must be a top-level message",
        )
    return root


async def get_message_history(
    db: AsyncSession,
    room_id: str,
    since_seq: int = 0,
    limit: int = 50,
) -> list[Message]:
    """Return paginated messages for a room, ordered by seq ascending.

    If *since_seq* is 0, returns the latest *limit* messages.
    Otherwise returns messages with seq > since_seq.
    """
    if since_seq > 0:
        return await replay_since_seq(db, room_id, since_seq, limit)

    # Return last `limit` messages (most recent first, then reverse)
    result = await db.execute(
        select(Message)
        .where(Message.room_id == room_id)
        .order_by(Message.seq.desc())
        .limit(limit)
    )
    messages = list(result.scalars().all())
    messages.reverse()
    return messages


async def get_thread_roots(
    db: AsyncSession,
    room_id: str,
    since_seq: int = 0,
    limit: int = 50,
) -> list[Message]:
    """Return root timeline rows in room-seq order.

    With the zero cursor, mirror legacy history behavior by returning the
    latest page and reordering it ascending. A positive cursor streams forward.
    """

    stmt = select(Message).where(
        Message.room_id == room_id,
        Message.root_message_id.is_(None),
        Message.parent_message_id.is_(None),
    )
    if since_seq > 0:
        rows = await db.scalars(
            stmt.where(Message.seq > since_seq).order_by(Message.seq.asc()).limit(limit)
        )
        return list(rows.all())
    rows = await db.scalars(stmt.order_by(Message.seq.desc()).limit(limit))
    messages = list(rows.all())
    messages.reverse()
    return messages


async def get_thread_messages(
    db: AsyncSession,
    room_id: str,
    root_message_id: str,
    since_seq: int = 0,
    limit: int = 50,
) -> list[Message]:
    """Return direct replies for one validated root in room-seq order."""

    await get_thread_root(db, room_id, root_message_id)
    stmt = select(Message).where(
        Message.room_id == room_id,
        Message.root_message_id == root_message_id,
        Message.seq > since_seq,
    )
    rows = await db.scalars(stmt.order_by(Message.seq.asc()).limit(limit))
    return list(rows.all())


# ── Task assignment injection (#266) ─────────────────────────────────


async def inject_task_assignment_message(
    db: AsyncSession,
    *,
    room: Room,
    task: Task,
    sender_participant_id: str | None,
    event: Literal["assigned", "reassigned", "resumed"] = "assigned",
    manager: ConnectionManager | None = None,
    request_id: str | None = None,
    redispatch_count: int = 0,
) -> Message:
    """Drop a synthetic mention-bearing message into *room* announcing
    that *task* has been (re)assigned to its current assignee.

    The agent that owns the assignee participant wakes up through its
    existing ``decide_policy`` mention path — see plan §3.2 decision 1.
    The frontend renders these as compact task cards via the
    ``metadata.task_assignment`` flag (plan §3.1, Step 8).

    ``sender_participant_id`` is the participant the message is recorded
    against. Caller is responsible for picking it, typically the inviting
    user's participant. If
    neither is available the caller may pass ``None`` — the row is
    persisted with a NULL ``participant_id`` and stamped with
    ``metadata.system_origin = "task_assignment"`` so renderers can
    distinguish it from a stray no-participant message.

    ``manager`` — when provided, the persisted row is also broadcast as
    a ``MessageOut`` frame on the room's WS channel, mirroring the
    ``fanout_task_event`` pattern. Without this fanout the agent never
    receives the wake-up frame even though the row sits in the DB
    (#314). ``None`` is accepted for tests / unit isolation.

    ``request_id`` / ``redispatch_count`` (#463, reliability Wave 2) — the
    lifecycle→Task re-dispatch bridge. This helper is the *single funnel*
    for all assignment injection (goal scheduler / ``create_task`` /
    auto-route / reassign), so it is where we correlate the turn it wakes
    with the Task. A server-side ``request_id`` is minted here (unless the
    caller passes one) and stamped onto ``metadata["request_id"]`` — the
    *same key the live user-send path uses* — so the assignee agent threads
    it onto its emitted LifecycleFrames unchanged. We also persist one
    :class:`AgentTurnTask` row linking that ``request_id`` to ``task.id``.
    When the turn's ``handler_finished`` frame returns a terminal non-ok
    outcome the WS handler looks the turn up by ``request_id`` and (if the
    Task is still unresolved) returns it to ``todo`` and re-dispatches once.
    ``redispatch_count`` is the chain count carried forward by that
    re-dispatch path (default 0 for the original assignment); the handler
    increments it on each re-wake so the flip-loop stays bounded.

    Live (user-send / peer-handoff) turns never call this helper, so they
    never get an ``AgentTurnTask`` row and the bridge leaves them untouched
    — the core scope invariant.
    """
    assignee_pid = task.assignee_participant_id
    if not assignee_pid:
        raise ValueError(
            "inject_task_assignment_message requires task.assignee_participant_id"
        )
    # An assignment is a server instruction, even when the assignee is the
    # sender. Recording it as that agent's own message would
    # make the SDK discard both the notification and the leased execution.
    if sender_participant_id == assignee_pid:
        sender_participant_id = None

    active_room_id = await db.scalar(
        select(Room.id).where(Room.id == room.id, Room.archived_at.is_(None))
    )
    if active_room_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Room is archived",
        )

    # #463 — mint (or accept) the server-side turn correlation id and put
    # it on the metadata under the SAME ``request_id`` key the live path
    # uses. The assignee agent threads ``metadata.request_id`` onto its
    # LifecycleFrames unchanged, so a terminal failure of this turn can be
    # mapped back to ``task`` via the ``AgentTurnTask`` row written below.
    rid = request_id or str(uuid4())

    metadata: dict = {
        "mentions": [{"type": "user", "id": assignee_pid}],
        "task_assignment": {
            "task_id": task.id,
            "assignee_pid": assignee_pid,
            "event": event,
        },
        "request_id": rid,
    }
    if sender_participant_id is None:
        metadata["system_origin"] = "task_assignment"
    if task.dependency_results:
        metadata["task_assignment"]["dependency_results"] = task.dependency_results
    if task.schedule_context:
        metadata["task_assignment"]["schedule_context"] = task.schedule_context
    if task.execution_id:
        metadata["task_assignment"].update({
            "execution_id": task.execution_id,
            "parent_task_id": task.parent_task_id,
            "input_revision": task.input_revision,
            "role": task.role,
        })

    # Multi-line content (#275, #338). First line stays the canonical
    # ``<@user:pid> [TASK] {title}`` form so ``decide_policy`` mention
    # matching, frontend title extraction, and message-log readers keep
    # working unchanged. The following action block is a self-instruction
    # the assignee LLM reads on this very turn: it tells the agent to
    # report progress through the existing ``mark_task_status`` MCP tool
    # so status updates flow without admins toggling them by hand.
    #
    # The frontend short-circuits on ``metadata.task_assignment`` and
    # renders only ``TaskAssignmentCard``, so this trailing prose does
    # not leak into the chat UI; ``stripTaskMentionPrefix`` likewise
    # keeps the card title to the first line. See plan §3.1 / §6 R3.
    if event == "resumed":
        # #808 — a general task resumed by the user's thread answer. The
        # assignee did not change and the server already put the task back
        # in progress; the assignment steps and their auto-failure warning
        # pushed resumed turns into reporting failed work as done.
        content = (
            f"<@user:{assignee_pid}> [TASK] {task.title}\n"
            "\n"
            "**RESUMED** - 사용자가 질문에 답했습니다. 아래 입력의 답변을 반영해 같은 작업을 "
            "이어가세요. 이 task는 이미 in_progress이므로 착수를 다시 기록하지 않아도 됩니다.\n"
            "\n"
            "결과를 실제로 만들고 확인했을 때만 "
            f'`mark_task_status(task_id="{task.id}", status="done")`에 결과를 담아 보고하세요. '
            '도구 오류 등으로 끝내지 못했다면 done이 아니라 `status="blocked"` 또는 '
            '`status="failed"`와 이유를 보고하세요. 정보가 더 필요하면 request_task_input으로 '
            "다시 질문하세요."
        )
    elif task.campaign_id and not task.execution_id:
        # #930 — a campaign cycle runs as a project execution rooted at this
        # task; completion goes through the execution, not mark_task_status.
        content = (
            f"<@user:{assignee_pid}> [TASK] {task.title}\n"
            "\n"
            "**REQUIRED ACTIONS** - 캠페인 사이클이 당신에게 배정되었습니다. "
            "첫 동작으로 `begin_project_execution`을 호출하세요. 이 task가 실행의 루트가 됩니다. "
            "아래 브리프의 규칙(시도 기록은 사이클당 한 번, 평가기·고정 파일 수정 금지)을 따르세요."
        )
    else:
        content = (
            f"<@user:{assignee_pid}> [TASK] {task.title}\n"
            "\n"
            "**REQUIRED ACTIONS** - 이 task는 당신에게 배정되었습니다. "
            "다음 두 단계를 반드시 수행하세요:\n"
            "\n"
            "1. **시작 직후**: "
            f'`mark_task_status(task_id="{task.id}", status="in_progress")` '
            "를 호출하여 작업 착수를 기록.\n"
            '2. **응답 완료 시**: 같은 도구로 `status="done"` 을 호출. '
            '차단되면 `status="blocked"` + 이유 설명.\n'
            "\n"
            + ("이 실행의 기한과 서버 상태를 따르세요. 질문이나 승인 대기 중에는 완료로 표시하지 마세요."
               if task.execution_id else "이 호출을 누락하면 작업이 5분 후 자동 실패 처리됩니다.")
        )
    if task.spec:
        content += f"\n\n**TASK INPUT AND CONSTRAINTS**\n{task.spec}"
    if task.execution_id:
        content += (
            f"\n\n**PROJECT EXECUTION**\nExecution: {task.execution_id}; "
            f"task: {task.id}; input revision: {task.input_revision}.\n"
            "완료할 때 mark_task_status에 실제 result_markdown과 검증 근거를 전달하세요. "
            "추가 사실이 필요하면 request_project_input을 사용하세요. "
            "서버가 운영실로 질문을 전달하고 사용자 답변 후 같은 작업을 재개합니다. "
            "문서 산출물은 publish_project_artifact로 실제 파일을 저장하세요."
        )
    if task.dependency_results:
        content += "\n\n**ACCEPTED PREREQUISITE RESULTS**"
        for item in task.dependency_results:
            content += (
                f"\n\nTask {item['task_id']} ({item['title']}); "
                f"result SHA-256: {item['result_sha256'] or 'not collected'}\n"
                + (f"Accepted result ID: {item['result_id']}; numeric result version: {item['result_version']}\n"
                   if item.get("result_id") and item.get("result_version") else "")
                + (f"Accepted artifact references: {item['artifacts']}\n" if item.get("artifacts") else "")
                + f"{item['result_markdown'] if item['result_markdown'] is not None else 'Result not collected; do not infer missing evidence.'}"
            )

    from anygarden.task_service import source_thread_root_id

    thread_root_id = await source_thread_root_id(db, task)
    msg = await append_message(
        db,
        room.id,
        sender_participant_id,
        content,
        metadata,
        thread_root_id=thread_root_id,
    )
    if task.execution_id:
        # Preserve the original human authorization on ProjectExecution;
        # this Task source is the concrete wake required by workspace fencing.
        task.source_message_id = msg.id
        await db.flush()
    assignee_agent_id = await db.scalar(
        select(Participant.agent_id).where(
            Participant.id == assignee_pid,
            Participant.room_id == room.id,
            Participant.agent_id.isnot(None),
        )
    )
    if assignee_agent_id is None:
        raise ValueError("task assignment target must be an agent participant")
    from anygarden.turns.service import create_turn

    turn = await create_turn(
        db,
        room_id=room.id,
        participant_id=assignee_pid,
        agent_id=assignee_agent_id,
        trigger_message_id=msg.id,
        thread_root_id=msg.root_message_id,
        task_id=task.id,
        request_id=rid,
        retry_count=redispatch_count,
    )
    durable_delivery = turn.state == "pending"

    # #463 — persist the request_id↔task correlation so the WS handler can
    # map a terminal-non-ok ``handler_finished`` frame for this turn back to
    # ``task`` and re-dispatch it. ``redispatch_count`` carries the chain
    # count forward (0 for the original assignment, incremented by each
    # re-wake) so the flip-loop is bounded. Flushed — not committed — so it
    # shares the caller's transaction with the message row above.
    db.add(
        AgentTurnTask(
            request_id=rid,
            task_id=task.id,
            redispatch_count=redispatch_count,
        )
    )
    await db.flush()

    # #314 — fanout the persisted row as a ``MessageOut`` frame so the
    # agent's WS session receives the wake-up signal. Without this the
    # row sits silently in the DB until the agent reconnects and
    # ``replay_since_seq`` catches up — for an always-on agent that's
    # effectively never. Mirrors the api/v1/tasks.py path where the
    # router broadcasts after commit; here we accept that scheduler-
    # injected frames can race the commit, but the receiver's frame
    # already carries the full message content (no DB lookup needed)
    # and any reconnect will reconcile via ``replay_since_seq``.
    if manager is not None:
        from anygarden.messages.serialization import message_to_frame

        frame = message_to_frame(msg)
        # D-1 (#624) attention norm — in-flight suppression: when the
        # assignee agent already has an in-flight turn, skip the live ping.
        # The synthetic message row persists, so the agent receives it via
        # replay_since_seq on its next sync instead of a mid-turn interrupt.
        assignee_busy = await db.scalar(
            select(func.count())
            .select_from(AgentTurn)
            .where(
                AgentTurn.agent_id == assignee_agent_id,
                AgentTurn.state.in_(("pending", "running")),
                AgentTurn.request_id != turn.request_id,
            )
        )
        assignee_suppressed = bool(assignee_busy)
        if hasattr(manager, "broadcast_tailored"):
            await manager.broadcast_tailored(
                room.id,
                lambda pid: (
                    None
                    if (durable_delivery or assignee_suppressed) and pid == assignee_pid
                    else frame
                ),
            )
        else:
            await manager.broadcast(room.id, frame)

    return msg


async def _build_task_ws_payload(
    db: AsyncSession, task: Task, room_name: str
) -> dict[str, Any]:
    """Shape the WS ``task.updated`` ``task`` payload.

    The frontend keys its 2차 view (에이전트 프로필) by ``agent_id``,
    so we resolve the assignee's underlying agent here once. Bot+human
    rooms are mixed: an assignee may be a user participant, in which
    case ``agent_id`` is ``None`` and the 2차 view simply ignores the
    row.
    """
    agent_id: str | None = None
    if task.assignee_participant_id:
        p = await db.get(Participant, task.assignee_participant_id)
        if p is not None:
            agent_id = p.agent_id
    from anygarden.messages.mentions import render_titles
    from anygarden.task_service import source_thread_root_id

    # One frame reaches everyone in the room, so only this room is named.
    [title] = await render_titles(db, [task.title], visible_room_ids={task.room_id})
    payload = {
        "id": task.id,
        "room_id": task.room_id,
        "room_name": room_name,
        "title": title,
        "status": task.status,
        "assignee_participant_id": task.assignee_participant_id,
        "agent_id": agent_id,
        "created_by": task.created_by,
        "created_at": task.created_at.isoformat() if task.created_at else None,
        "assigned_at": task.assigned_at.isoformat() if task.assigned_at else None,
        "started_at": task.started_at.isoformat() if task.started_at else None,
        "finished_at": task.finished_at.isoformat() if task.finished_at else None,
        "source_message_id": task.source_message_id,
        "source_thread_root_id": await source_thread_root_id(db, task),
        "goal_id": task.goal_id,
        "campaign_id": task.campaign_id,
        "triggered_by": task.triggered_by,
        "spec": task.spec,
        "result_markdown": task.result_markdown,
        "error": task.error,
        "dependency_results": task.dependency_results,
        "schedule_context": task.schedule_context,
        "is_silent": task.is_silent,
    }
    if task.execution_id:
        from anygarden.db.models import ProjectExecution

        execution = await db.get(ProjectExecution, task.execution_id)
        room = await db.get(Room, task.room_id)
        if execution and room and room.project_id == execution.project_id:
            from anygarden.project_executions.authorization import disposition
            from anygarden.project_executions.serialization import (
                execution_operation_projection,
            )

            is_current, task_disposition = disposition(execution, task.input_revision)
            [objective] = await render_titles(
                db, [execution.objective], visible_room_ids={task.room_id}
            )
            payload.update(await execution_operation_projection(db, execution))
            payload.update({
                "execution_id": execution.id,
                "execution_operating_room_id": execution.operating_room_id,
                "execution_source_message_id": execution.source_message_id,
                "execution_objective": objective,
                "execution_status": execution.status,
                "execution_input_revision": execution.input_revision,
                "is_current": is_current,
                "disposition": task_disposition,
                "parent_task_id": task.parent_task_id,
                "input_revision": task.input_revision,
                "delegation_depth": task.delegation_depth,
                "role": task.role,
                "result_version": task.result_version,
            })
    return payload


async def _admin_user_ids(db: AsyncSession) -> set[str]:
    """Return the set of admin user ids — recipients of the agent
    profile 2차 view fanout. Recomputed per call: the cohort is small
    in practice and admin flag changes are rare."""
    rows = (
        (await db.execute(select(User.id).where(User.is_admin.is_(True))))
        .scalars()
        .all()
    )
    return set(rows)


async def fanout_task_event(
    db: AsyncSession,
    *,
    manager: ConnectionManager | None,
    event: Literal[
        "created", "updated", "deleted", "assigned", "reassigned", "claimed"
    ],
    task: Task,
    room_name: str,
) -> None:
    """Push a ``task.updated`` frame to both the room channel (1차) and
    every admin user's WS sessions (2차) — see plan §3.1 / §3.2 결정 4.

    No-op when *manager* is ``None`` (tests that don't wire up a
    ``ConnectionManager``). Failures inside the manager are already
    swallowed at the per-recipient level.
    """
    if manager is None:
        return
    from anygarden.ws.protocol import TaskUpdateOut

    payload = await _build_task_ws_payload(db, task, room_name)
    frame = TaskUpdateOut(event=event, task=payload)
    await manager.broadcast(task.room_id, frame)
    operating_room_id = payload.get("execution_operating_room_id")
    if operating_room_id and operating_room_id != task.room_id:
        await manager.broadcast(operating_room_id, frame)
    user_ids = await _admin_user_ids(db)
    if user_ids:
        await manager.push_to_users(user_ids, frame)
