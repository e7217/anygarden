# feat(agent-settings): remove the rooms section (#1079)

- Commit: `ebbb06a` (ebbb06a030a5458e49b134e5d00ac9ee1b8f8b9d)
- Author: Changyong Um
- Date: 2026-12-07T14:45:11+09:00
- PR: #1079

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
- **`i18n/catalogs/admin.ts`**: `agentRooms.*`, `admin.agentSettings.rooms` 키 14개 제거
- **`i18n/catalogs/federation.ts`**: `agentRooms` 번역 키 1개 제거

## Decisions

- **AgentRoomsDialog 도 함께 삭제**: DetailPanel 의 "View rooms" 진입점까지 같이 제거함으로써 룸 멤버십 관리를 단일 경로(ManageRoomAgentsDialog)로 집중. 절반만 지우면 사용자가 두 가지 UI에서 서로 다른 동작을 경험할 수 있어 혼란이 커진다고 판단.
- **onRoomsChange prop 제거**: 더 이상 패널이 없으므로 콜백이 불필요. 호출처를 함께 정리해 prop drilling 잔재를 남기지 않음.
- **i18n 키 즉시 삭제**: 쓰이지 않는 카탈로그 키를 남기면 번역 도구 경고와 불필요한 번들 크기가 발생하므로 같은 커밋에 정리.
- **대안으로 고려한 것**: RoomsPanel 을 비활성화(hidden)만 하되 코드는 유지하는 방식 — 미사용 코드가 테스트·번들에 남아 유지 비용만 발생하므로 채택하지 않음.

## Result

- Work 탭의 rooms 섹션이 제거되어 Links 섹션이 화면 안에서 보인다.
- 에이전트 설정 대화상자의 `onRoomsChange` prop이 사라져 호출부 코드가 단순해진다.
- Topology DetailPanel 에서 "View rooms" 버튼이 사라진다.
- `RoomsPanel.test.tsx` 삭제, `AgentSettingsDialog.test.tsx` 갱신으로 테스트 suite 가 새 UI 구조를 반영한다.
- 관련 i18n 키 15개 제거로 카탈로그가 정리된다.
