# feat(agent-settings): remove the rooms section (#1079)

- Commit: `ebbb06a` (ebbb06a030a5458e49b134e5d00ac9ee1b8f8b9d)
- Author: Changyong Um
- Date: 2026-12-07T14:45:11+09:00
- PR: — (issue #1079)

## Situation

Agent Settings 의 Work 탭에는 에이전트가 속한 룸을 조회·변경하는 RoomsPanel 이 있었다. 그런데 #1006 에서 에이전트가 질문을 받기 위해 룸에 반드시 속해야 하는 요건이 제거됐고, 룸 멤버십은 ManageRoomAgentsDialog(룸 쪽에서 관리)로 충분해졌다. 모든 룸을 나열하는 평면 목록이 Work 탭 하단의 Links 섹션을 화면 밖으로 밀어내는 UX 문제도 있었다.

## Task

- Work 탭에서 `RoomsPanel` 및 `Section id="rooms"` 제거
- `AgentSettingsDialog` 의 `onRoomsChange` prop 제거 (호출처 `AdminMachines`, `Sidebar` 포함)
- Topology DetailPanel 에서 "View rooms" 버튼 및 `AgentRoomsDialog` 제거
- RoomsPanel 과 AgentRoomsDialog 에서만 쓰던 i18n 카탈로그 키 삭제
- 관련 테스트(`RoomsPanel.test.tsx`, `AgentSettingsDialog.test.tsx`) 갱신

## Action

- **`packages/cluster/frontend/src/components/agent-settings/RoomsPanel.tsx`** (삭제): 169줄짜리 패널 컴포넌트 전체 제거
- **`packages/cluster/frontend/src/components/agent-settings/RoomsPanel.test.tsx`** (삭제): 74줄 테스트 전체 제거
- **`packages/cluster/frontend/src/components/AgentRoomsDialog.tsx`** (삭제): 56줄짜리 Dialog 래퍼 전체 제거
- **`AgentSettingsDialog.tsx`**: `RoomsPanel` import·`onRoomsChange` prop·`Section id="rooms"` 제거; JSDoc 주석 갱신; `SECTION_TAB` 맵에서 `rooms` 항목 삭제
- **`AgentSettingsDialog.test.tsx`**: `agent-settings-section-rooms` 존재 검증 → `queryByTestId(...).toBeNull()` 으로 반전; links 섹션 존재 검증 추가; 패널 탭 상태 assertions 를 `rooms` → `links` 로 교체
- **`AdminMachines.tsx`**: `onRoomsChange` prop 전달 제거 (line 1057)
- **`Sidebar.tsx`**: `onRoomsChange` prop 전달 제거 (line 1583)
- **`topology/DetailPanel.tsx`**: "View rooms" 버튼 및 `AgentRoomsDialog` 렌더링 제거 (15줄 순감)
- **`i18n/catalogs/admin.ts`**: `admin.rooms.assigned/noneAssigned/available/noneAvailable/remove/add`, `admin.agentSettings.rooms` (en·ko 14줄) 제거. `admin.rooms.loading` 은 `CreateAgentDialog` 가 쓰므로 유지
- **`i18n/catalogs/federation.ts`**: `topology.viewRooms` 1줄 제거

## Decisions

출처: `.tmp/plan-1079-remove-agent-rooms-section.md`, 이슈 #1079.

- **축소가 아니라 전면 제거**: (A) 전면 제거, (B) "참여 중인 방" 칩 한 줄 + 검색형 추가 선택기, (C) 읽기 전용 목록을 비교했다. B 는 새 선택기를 만들어야 하고 방 쪽 다이얼로그와 기능이 계속 겹치며, C 는 관계도와 중복이다. 사용자가 통째로 없애기로 결정해 A 를 택했다. 결정적 관찰: 배정된 방 0개·연결 3개인 에이전트가 정상 운용 중이었다.
- **관계도의 "View rooms" 버튼도 제거**: `AgentRoomsDialog` 는 `RoomsPanel` 의 껍데기뿐이라 패널을 지우면 남길 내용이 없다. 관계도가 이미 에이전트–방 연결을 그린다.
- **`onRoomsChange` prop 삭제**: `RoomsPanel` 만 호출하던 콜백이라 남기면 호출되지 않는 prop 이 된다.
- **서버 API·방별 메모리는 유지**: `GET/POST/DELETE /api/v1/agents/{id}/rooms` 는 `ManageRoomAgentsDialog` 와 `MemoryPanel` 이 계속 쓴다. 방별 메모리는 에이전트의 장기 기억이라 이 섹션과 무관하다.
- **재검토 신호**: 관리자가 에이전트 하나를 여러 방에서 한꺼번에 빼야 하는 일이 잦아지면 B 를 다시 검토한다. 방 배정 개념 자체를 없애려면 방별 메모리 단위부터 다시 정해야 한다.
- 미확인: 방이 없는 에이전트는 스케줄러가 기동을 거부하는데(`lifecycle.spawn_refused_no_rooms`), 1:1 대화 방만으로 이 조건이 충족되는지는 확인하지 않았다.

## Result

- Work 탭의 rooms 섹션이 제거되어 Links 섹션이 화면 안에서 보인다.
- 에이전트 설정 대화상자의 `onRoomsChange` prop이 사라져 호출부 코드가 단순해진다.
- Topology DetailPanel 에서 "View rooms" 버튼이 사라진다.
- `RoomsPanel.test.tsx` 삭제, `AgentSettingsDialog.test.tsx` 갱신으로 테스트 suite 가 새 UI 구조를 반영한다.
- 관련 번역 15줄 제거.
- 검증: `npm run build` 통과, vitest 181 파일 1393건 통과. 실제 화면 확인과 e2e 는 로컬에서 돌리지 않았다(CI 에 맡김).
- 알려진 영향: 에이전트 한 명이 속한 방을 한 화면에서 보고 한꺼번에 빼는 곳이 사라졌다.
