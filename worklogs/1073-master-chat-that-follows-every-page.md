# feat(chat): master chat that follows every page (#1073)

- Commit: `d27ef78` (d27ef78)
- Author: Claude Opus 5.5
- Date: 2026-12-04
- Issue: #1073

## Situation

사용자가 현재 보고 있는 화면을 떠나지 않고 에이전트에게 바로 질문하거나 작업을 맡길 방법이 없었다. 채널톡·Intercom처럼 어느 화면에서도 뜨는 런처가 필요했으나, 기존 DM 생성 경로(`POST /agents/{id}/dms`)는 관리자 전용이어서 일반 사용자가 직접 대화방을 만들 수 없었다. 위젯이 쓸 에이전트와 대화방을 서버가 보장해야 했으며, 소켓 이중 연결 문제(#731, participant 단위 4040 끊김)도 함께 다뤄야 했다.

## Task

- 관리자가 기존 에이전트 하나를 **마스터**로 지정하고, 선택적으로 `workspace_tools`와 `permission_level=trusted`를 함께 켤 수 있게 한다.
- 서버는 로그인 사용자마다 마스터와의 DM을 보장한다(없으면 생성, 있으면 재사용). 마이그레이션은 없어야 한다.
- 위젯은 `<Routes>` 바깥에 단 한 번 마운트되어 페이지 전환에도 대화 상태를 유지한다.
- 같은 DM이 현재 화면인 경우에는 소켓을 열지 않고 본 화면으로 안내만 한다.
- 비로그인·게스트·로그인 페이지·초대 경로에서는 위젯을 숨긴다.

## Action

**백엔드**

- `packages/cluster/anygarden/master_chat/` 패키지 신설
  - `settings.py`: `MASTER_KEY="master_chat"`, `master_agent_id(db)`, `set_master_agent_id(db, agent_id|None)` — `ServerSetting` 키/값 테이블 사용, 마이그레이션 없음
  - `service.py`: `find_master_dm` (owner + representative_agent_id + archived_at IS NULL 쿼리, created_at 오름차순으로 가장 오래된 DM 반환), `ensure_master_dm` (find → create_dm_room)
  - `router.py`:
    - `GET /api/v1/master-chat` — 마스터 에이전트 정보 + room_id(없으면 null) + `can_designate` 반환, 부작용 없음
    - `POST /api/v1/master-chat/room` — `ensure_master_dm` 실행, 멱등, 마스터 미지정 시 409 `MASTER_NOT_SET`
    - `PUT /api/v1/master-chat/settings` — 관리자 전용, agent_id null로 해제 가능, 도구 설정은 에이전트 자신의 PATCH에 위임
- `packages/cluster/anygarden/rooms/dms.py` 신설: 기존 `create_agent_dm` 내부 DM 생성 흐름(`Room` 생성 → owner `Participant` 추가 → `ensure_agent_in_room` → `lifecycle.on_room_added`)을 `create_dm_room(db, request, user_id, agent_id, name)` 헬퍼로 추출, `api/v1/agents.py`의 `create_agent_dm`과 `ensure_master_dm` 양쪽에서 공유
- `packages/cluster/anygarden/app.py`: `master_chat_router` 등록
- `packages/cluster/tests/test_master_chat.py`: 지정·해제 권한(관리자/일반), 미지정·삭제된 에이전트, DM 1회 생성·재사용·보관된 DM 제외, 일반 사용자가 받은 DM을 열 수 있는지

**프론트엔드**

- `frontend/src/lib/masterChat.ts`: API 타입 정의 및 fetch 헬퍼
- `frontend/src/hooks/useMasterChat.ts`: GET으로 마스터 정보 조회, 열 때 POST로 room_id 확보(진행 중 중복 요청 차단), 실패 시 재시도
- `frontend/src/hooks/useMasterChatLayout.ts`: 열림/접힘 상태를 브라우저 단위 `localStorage`에 저장(try/catch 보호)
- `frontend/src/components/master-chat/MasterChatConversation.tsx`: `useWebSocket(roomId)` + `useRoomParticipants` + `ChatArea` + `MessageInput` 조합, 패널이 열린 동안만 소켓 연결
- `frontend/src/components/master-chat/MasterChatPanel.tsx`: 헤더(에이전트 이름·본 화면에서 열기·닫기) + 대화 영역
- `frontend/src/components/master-chat/MasterChatLauncher.tsx`: 고정 버튼(에이전트 아바타, 접근성 이름)
- `frontend/src/components/master-chat/MasterChatWidget.tsx`: 표시 여부 제어(비로그인·게스트·`/login`·`/invite/*`·`/g/*`·`/__preview/*`·미지정+비관리자는 숨김), 같은 DM이 현재 화면이면 소켓 안 열고 안내
- `frontend/src/components/master-chat/MasterChatSlot.tsx`: 토큰·게스트·경로를 확인한 뒤에만 위젯 청크를 lazy 로드. 라우트 밖이라 경로 변경마다 토큰을 다시 읽어 로그인을 알아챔
- `frontend/src/components/agent-settings/MasterDesignation.tsx`: 관리자용 "마스터로 지정/해제" UI. 관리자만 여는 에이전트 설정의 `OverviewPanel`에 추가
- `frontend/src/App.tsx`: `<Routes>` 뒤에 `<MasterChatSlot />` 마운트
- `frontend/src/i18n/catalogs/masterChat.ts`: ko/en 문구
- `frontend/e2e/master-chat.spec.ts`: 열기→페이지 이동 후 대화 유지, 375px 시트, 같은 DM 안내, `/login` 비표시, 미지정 시 일반 사용자 비표시
- `docs/master-chat.md` 신설: 관리자 지정 방법 및 권장 AGENTS.md 예시
- `DESIGN.md` §5: 위젯 위치·z-index·폰 시트 규칙
- `docs/requirements.md`: ROOM-17(위젯), AGT-13(지정·DM 보장)

## Decisions

**결정 1 — 마스터의 두뇌를 무엇으로 할 것인가**
- A안(별도 모델 직접 연결): 머신 오프라인에도 답할 수 있으나, 턴·승인·첨부·도구 실행 파이프라인을 모두 새로 만들어야 함. 기각
- B안(기존 에이전트 지정, 채택): 지시문·스킬·엔진을 평소처럼 관리, 모든 파이프라인 재사용. 머신 오프라인 리스크는 위젯에 에이전트 연결 상태 표시로 드러냄
- C안(전용 도우미 에이전트 자동 생성): B + 초기 설정이므로 후속 과제로

**결정 2 — 누가 마스터를 정하는가**
- 사용자 개인 선택(초안): 비관리자는 DM을 새로 만들 수 없고 도구 설정도 못 바꿈 → 쓸 수 없는 사용자가 생김. 기각
- 관리자 서버 전체 1명 지정(채택): 설정 하나로 모두에게 같은 경험, DM은 서버가 보장

**결정 3 — DM 보장 시점**
- 런처를 처음 열 때 `POST /master-chat/room`(채택): 쓰지 않는 사용자에게 DM을 만들지 않음
- 마스터 지정 시 전 사용자 일괄 생성: 사이드바 오염 + 대량 `on_room_added` 이벤트 발생. 기각

**결정 4 — 설정 저장 방식**
- `ServerSetting` 키 하나(채택): 마이그레이션 불필요
- `Agent.is_master` 컬럼: "한 명만" 제약을 DB로 강제해야 하고 마이그레이션도 필요. 기각

**결정 5 — UI 컴포넌트**
- 기존 `ChatArea`/`MessageInput` 재사용(채택): 승인 카드·첨부·실행 추적 등 모든 UX 그대로 유지
- AI Elements/커뮤니티 레지스트리: AI SDK 메시지 모델 기준이고 의존성·토큰 재매핑 필요. 기각

**결정 6 — apply_recommended 처리 위치**
- 초기 설계에서 `PUT /master-chat/settings`가 직접 에이전트 도구 설정을 바꾸려 했으나, 감사 로그(`agent_*_changed`)와 재시작(`bump_generation`)을 중복 구현하지 않기 위해 프론트가 에이전트 자신의 `PATCH /agents/{id}`로 먼저 도구 설정을 바꾸고 지정하는 방식으로 변경

**가정**: 일반 사용자가 owner인 DM에 대해 기존 소켓·메시지 권한 검사가 그대로 허용된다고 가정(관리자가 만들어 준 DM에서 이미 동작 확인). 소켓 supersede는 participant 단위이므로 한 사용자가 방 A + DM B를 동시에 열어도 4040 없음.

## Result

- 어느 화면에서든 오른쪽 하단 런처로 마스터 에이전트 채팅 패널을 열 수 있다. 페이지 이동 후에도 대화와 소켓 연결이 유지된다.
- GET은 부작용 없이 마스터 정보와 기존 DM id를 반환하며, POST `/room`은 DM을 멱등하게 보장한다.
- DM 생성 로직이 `rooms/dms.py`의 `create_dm_room` 헬퍼로 통합되어 중복 코드 제거.
- 현재 화면이 같은 DM일 때 소켓 이중 연결(#731)을 사전에 방지하고 본 화면 열기 버튼을 제공.
- pytest, vitest, e2e 테스트 추가. `DESIGN.md §5`, `docs/requirements.md` ROOM-17·AGT-13, `docs/master-chat.md` 문서화 완료.
- 검증: pytest 전체 4771 passed, vitest 전체 통과, e2e 133 passed, `npm run build` 통과.
- 라이브: 격리 통합 노드(포트 8200, 별도 data-dir)에서 실제 codex-cli 에이전트를 마스터로 지정 → 일반 계정이 위젯에서 질문 → 약 9초 만에 답변 → 받은편지함으로 이동해도 대화 유지. 1440/1024/768/375px에서 가로 넘침 없음.
- 미검증: 두 계정이 동시에 질문할 때 서로 기다리지 않는지(코드상 방 단위 직렬화로 판단), 관리자 지정 UI의 실제 브라우저 조작(vitest로만 확인).
