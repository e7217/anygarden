"""Snapshots for the additive v1 machine/task public error contract."""

from __future__ import annotations

import ast
import json
from pathlib import Path
from typing import Any

import pytest
from anygarden.api.v1.errors import (
    PUBLIC_ERROR_CODES,
    make_api_error,
    public_api_error_handler,
)
from starlette.requests import Request

STRING_DETAIL_CASES = (
    (
        "MACHINE_REGISTRATION_FORBIDDEN",
        403,
        "Only users can register machines",
        {},
    ),
    ("MACHINE_LIST_FORBIDDEN", 403, "Forbidden", {}),
    ("MACHINE_OFFLINE", 409, "Machine is not connected", {}),
    ("MACHINE_NOT_FOUND", 404, "Machine not found", {}),
    ("MACHINE_ACCESS_DENIED", 403, "Not the owner of this machine", {}),
    (
        "TASK_ASSIGNEE_NOT_IN_ROOM",
        400,
        "assignee_participant_id is not a participant of this room",
        {"field": "assignee_participant_id"},
    ),
    ("TASK_ROOM_NOT_FOUND", 404, "Room not found", {}),
    ("TASK_SOURCE_MESSAGE_NOT_FOUND", 404, "Message not found", {}),
    ("TASK_NOT_FOUND", 404, "Task not found", {}),
    (
        "TASK_INVALID_MUTATION",
        400,
        "Change an assignee or a status in one request, not both",
        {},
    ),
    (
        "TASK_ROOM_PARTICIPANT_REQUIRED",
        403,
        "Room participant required",
        {},
    ),
    (
        "TASK_HUMAN_ASSIGNMENT_DISABLED",
        403,
        "Human task assignment is disabled for this room",
        {},
    ),
    (
        "PROJECT_EXECUTION_TASK_MANAGED",
        409,
        "Execution tasks must use the project execution workflow",
        {},
    ),
    (
        "CAMPAIGN_CYCLE_TASK_MANAGED",
        409,
        (
            "This task is an open campaign cycle; stop or pause the campaign "
            "instead of changing or deleting the task"
        ),
        {},
    ),
    # #930 — campaigns (``reason`` carries the specific rule on 409/422).
    ("CAMPAIGN_NOT_FOUND", 404, "Campaign not found", {}),
    ("CAMPAIGN_ATTEMPT_NOT_FOUND", 404, "Campaign attempt not found", {}),
    ("CAMPAIGN_FORBIDDEN", 403, "Only the campaign's owner or an admin can change it", {}),
    (
        "CAMPAIGN_EVALUATOR_FORBIDDEN",
        403,
        (
            "The evaluator command runs on the agent's machine: only that machine's "
            "owner or an admin can set it"
        ),
        {},
    ),
    ("CAMPAIGN_INVALID", 422, "metric.target must be a number", {"reason": "INVALID_METRIC"}),
    (
        "CAMPAIGN_CONFLICT",
        409,
        "Not possible while the campaign is stopped",
        {"reason": "ILLEGAL_TRANSITION"},
    ),
)


@pytest.mark.parametrize(
    ("code", "status_code", "message", "context"),
    STRING_DETAIL_CASES,
    ids=[case[0] for case in STRING_DETAIL_CASES],
)
@pytest.mark.asyncio
async def test_string_detail_error_snapshots(
    code: str,
    status_code: int,
    message: str,
    context: dict[str, Any],
) -> None:
    """Every migrated string detail stays unchanged; metadata is additive."""
    exc = make_api_error(
        code=code,
        status_code=status_code,
        message=message,
        **context,
    )

    response = await public_api_error_handler(
        Request({"type": "http", "method": "GET", "path": "/"}), exc
    )

    assert response.status_code == status_code
    assert json.loads(response.body) == {
        "detail": message,
        "code": code,
        "message": message,
        **context,
    }


@pytest.mark.asyncio
async def test_machine_active_agents_object_detail_snapshot() -> None:
    """The sole pre-existing object detail keeps all legacy nested fields."""
    message = (
        "2 agent(s) are still placed on this machine. Stop or reassign them, "
        "or pass ?force=true to forcibly stop them."
    )
    exc = make_api_error(
        code="MACHINE_HAS_ACTIVE_AGENTS",
        status_code=409,
        message=message,
        legacy_error="machine_has_active_agents",
        agent_count=2,
    )

    response = await public_api_error_handler(
        Request({"type": "http", "method": "DELETE", "path": "/"}), exc
    )

    assert json.loads(response.body) == {
        "detail": {
            "error": "machine_has_active_agents",
            "agent_count": 2,
            "message": message,
        },
        "code": "MACHINE_HAS_ACTIVE_AGENTS",
        "message": message,
    }


def test_machine_task_call_sites_match_public_error_registry() -> None:
    """Adding a migrated error requires an explicit snapshot and registry entry."""
    api_dir = Path(__file__).parents[1] / "anygarden" / "api" / "v1"
    observed: set[tuple[str, int]] = set()
    for filename in (
        "machines.py",
        "tasks.py",
        "system.py",
        "campaigns.py",
        "machine_pairing.py",
    ):
        tree = ast.parse((api_dir / filename).read_text())
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            if not isinstance(node.func, ast.Name) or node.func.id != "make_api_error":
                continue
            keywords = {keyword.arg: keyword.value for keyword in node.keywords}
            code_node = keywords.get("code")
            status_node = keywords.get("status_code")
            assert isinstance(code_node, ast.Constant)
            assert isinstance(code_node.value, str)
            assert isinstance(status_node, ast.Constant)
            assert isinstance(status_node.value, int)
            observed.add((code_node.value, status_node.value))

    snapshotted = {(case[0], case[1]) for case in STRING_DETAIL_CASES} | {
        ("MACHINE_HAS_ACTIVE_AGENTS", 409),
        # #927 — node self-update (messages carry the version or reason).
        ("NODE_UPDATE_BUSY", 409),
        ("NODE_UPDATE_NO_TARGET", 409),
        ("NODE_UPDATE_REJECTED", 409),
        ("NODE_UPDATE_UNAVAILABLE", 409),
        # #1081 — LAN machine pairing (messages carry the service's reason).
        ("PAIRING_CODE_AMBIGUOUS", 409),
        ("PAIRING_DISABLED", 404),
        ("PAIRING_INVALID_STATE", 409),
        ("PAIRING_INVALID_VALUE", 422),
        ("PAIRING_LIMIT_EXCEEDED", 429),
        ("PAIRING_PROTOCOL_UNSUPPORTED", 400),
        ("PAIRING_REQUEST_NOT_FOUND", 404),
    }
    assert {code for code, _status in observed} == set(PUBLIC_ERROR_CODES)
    assert observed == snapshotted


def test_error_context_cannot_replace_envelope_fields() -> None:
    with pytest.raises(ValueError, match="cannot replace envelope fields: detail"):
        make_api_error(
            code="MACHINE_NOT_FOUND",
            status_code=404,
            message="Machine not found",
            detail="forged",
        )
