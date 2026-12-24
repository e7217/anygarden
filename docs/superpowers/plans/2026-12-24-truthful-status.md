# 상태와 기록을 사실대로 표시하기 (묶음 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 실패한 실행, 실행 제목, 활동 상태, 검색 이동, 루틴 시각이 실제와 같게 보인다.

**Architecture:** 실패 안내 답변은 메시지로 받되 턴은 `mark_turn_terminal`로 `failed`로 닫는다. 멘션 표시는 공용 모듈 하나가 읽을 때 처리한다. 나머지는 화면과 루틴 생성 경로의 작은 수정이다. DB 마이그레이션은 없다.

**Tech Stack:** FastAPI, SQLAlchemy async, pytest / React, vitest

**Spec:** `docs/superpowers/specs/2026-12-22-truthful-status-design.md` (묶음 1의 1~5번)

## Global Constraints

- 프로젝트 실행(`turn.execution_id`)의 실패·복구 경로는 바꾸지 않는다.
- 실패 안내는 정확히 한 번 게시하고, 같은 턴을 다시 실행하지 않는다.
- 이미 저장된 턴·제목·루틴은 고치지 않는다.
- 제목 규칙: 맨 앞 멘션 제거, 중간은 `@이름`, 모르는 이름 `@알 수 없음`, 볼 수 없는 방 `#방`, 멘션만 있으면 `요청 작업`.
- 길이: 실행 제목 160자, 작업 제목 120자. 토큰 중간에서 자르지 않는다.
- 시간대가 없는 기존 루틴은 UTC로 표시하고 실행 시각을 유지한다.
- 새 문구는 en/ko 카탈로그에 함께 넣고, 색은 시맨틱 토큰만 쓴다.

## Review Focus

1. 실패 직후 늦게 온 `handler_finished(cancelled)` → 턴은 `failed`로 남는다 (Task 1).
2. 다른 에이전트나 옛 lease가 거절된 턴에 안내를 보냄 → 거부된다 (Task 1).
3. 맨 앞 멘션이 여러 개라 160자를 넘는 요청 → 본문이 제목에 보인다 (Task 2).
4. 검색 결과가 지금 열린 방의 메시지 → 그 자리로 이동한다 (Task 4).
5. 브라우저가 시간대를 알려주지 않음 → 루틴이 UTC로 저장되고 UTC로 표시된다 (Task 5).

---

### Task 1: 실패한 실행은 `failed`로 끝난다

**Files:** Modify `anygarden/turns/service.py`, `anygarden/ws/handler.py`, `anygarden/orchestration/agent_alerts.py` · Test `tests/test_failed_reply_turns.py`(신규), `tests/test_agent_alerts.py`

**Interfaces (Produces):**
- `FAILURE_REPLY_OUTCOMES = frozenset({"failed", "timeout", "retry_exhausted", "rejected"})`
- `CompletionDecision.outcome`에 `"accept_failed"` 추가, `reply_outcome: str | None` 필드 추가. `decision.accepted`는 `accept`와 `accept_failed`에서 참.
- `finish_completion(db, *, turn, attempt, message_id, failure: str | None = None)`
- 활동 기록 `response_failed`: `details = {room_id, attempt, generation, message_id, outcome}`

- [ ] 실패하는 테스트: 네 결과 각각 턴·시도 `failed`, `terminal_reason == outcome`, `accepted_message_id` 기록, `response_failed` 1건, `response_sent` 0건; 중복 안내 `idempotent`; 안내 뒤 `handler_finished`는 `True`이고 상태 유지(`cancelled` 포함); lease 불일치는 `False`; `rejected` 이벤트가 먼저면 즉시 `failed`이고 재배달 0, 뒤따른 안내는 1회만 게시; 만료된 lease 복구가 재배달하지 않음; `ask_peer` 대상이 `failed`; 실제 WebSocket으로 실패 안내 1회 게시.
- [ ] 구현 후 `uv run pytest tests/test_failed_reply_turns.py tests/test_durable_turns.py tests/test_peer_ask.py tests/test_turn_cancel.py tests/test_turn_terminal_hook.py` 통과.
- [ ] 배지: `rejected`는 최근 결과 계산에서 제외, 실패 안내도 읽지 않은 답변으로 셈.
- [ ] 커밋.

### Task 2: 제목에 내부 ID가 나오지 않는다 (#961)

**Files:** Create `anygarden/messages/mentions.py` · Modify `api/v1/search.py`, `api/v1/turns.py`, `api/v1/tasks.py`, `api/v1/agents.py`, `messages/service.py`, `general_tasks.py`, `project_executions/inbox.py`, `project_executions/approval_router.py` · Test `tests/test_mention_titles.py`(신규)

**Interfaces (Produces):**
- `strip_leading_mentions(text: str) -> str`
- `async mention_names(db, texts: Iterable[str], visible_room_ids) -> tuple[dict, dict]`
- `render_title(text, users, rooms, *, limit: int | None = None) -> str`
- `async render_titles(db, titles: Sequence[str | None], *, visible_room_ids=frozenset(), limit=None) -> list[str | None]`
- `clip_title(text, limit) -> str` (토큰을 자르지 않음)

- [ ] 실패하는 테스트: 규칙별 렌더링, 두 길이 경계, 실행 목록·작업 목록·WS `task.updated`의 제목.
- [ ] 구현, 관련 테스트 통과, 커밋.

### Task 3: 쉬는 에이전트가 "처리 중"으로 남지 않는다

**Files:** Modify `frontend/src/components/agent-settings/ActivityPanel.tsx`, `frontend/src/hooks/useAgentActivity.ts` · Test 같은 폴더의 `*.test.ts`

- [ ] 실패하는 테스트: `stale_completion`뿐인 요청은 `turns`가 아니라 `system`에 들어감; `response_failed`만 있는 요청은 해당 결과로 끝난 턴; `hasPendingActivity`도 끝난 것으로 봄.
- [ ] 구현, 통과, 커밋.

### Task 4: 검색 결과가 그 메시지로 이동한다

**Files:** Modify `api/v1/search.py`, `frontend/src/components/SearchDialog.tsx` · Test `tests/test_search_guest_scope.py`, `SearchDialog.test.tsx`

**Interfaces:** `SearchResult.room_name: str | None`, `SearchResult.author_name: str | None`

- [ ] 실패하는 테스트: 응답에 두 이름이 있음; 클릭하면 `/rooms/r1?message=m1`; 이름 표시.
- [ ] 구현, 통과, 커밋.

### Task 5: 루틴이 화면에 보이는 시각에 실행된다

**Files:** Create `frontend/src/lib/schedule.ts` · Modify `GoalForm.tsx`, `GoalsPanel.tsx`, `GoalsSection.tsx`, `DraftParts.tsx`, `mcp/workspace_tools.py`, 카탈로그 · Test `GoalForm.test.tsx`, `GoalsPanel.test.tsx`, `tests/workspace/test_workspace_tools.py`

**Interfaces:** `describeSchedule`을 `lib/schedule.ts`로 옮기고 `scheduleTimezone(config): string`(없으면 `UTC`)을 추가. 서버는 `known_timezone(db, user_id) -> str | None`.

- [ ] 실패하는 테스트: 스펙 5번 표의 다섯 경우와 시간대를 모르는 브라우저.
- [ ] 구현, 통과, 커밋.

### Task 6: 문서와 전체 확인

- [ ] `docs/requirements.md`에 ENG-17, ENG-18, MSG·EXE 항목 추가와 `@req` 연결, 워크로그 작성.
- [ ] `uv run pytest -n logical`, `uv run ruff check`, `npm run build`, vitest 통과.
- [ ] 임시 노드에서 실패를 일으켜 "실패" 필터, 제목, 검색 이동, 루틴 시각을 확인.
- [ ] 푸시하고 PR을 연다. 머지는 사용자 확인 후.
