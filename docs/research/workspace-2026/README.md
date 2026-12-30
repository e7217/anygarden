# Anygarden 화면 비교

[두 번째 검토 · 설정과 기능 배치 14개 화면](navigation/README.md)은 PR의 직전 버전 `057b68d`와 비교합니다. 아래는 첫 검토 당시 main `3136735` 기준입니다.

각 이미지에서 **왼쪽은 기존 화면, 오른쪽은 개선 화면**입니다. 브랜치를 내려받으면 [비교 화면](compare.html)을 브라우저에서 열어 같은 위치에서 전후를 전환할 수 있습니다. [초기 디자인 3안](directions.png)과 [검토 기록](../../plans/2026-12-21-workspace-polish.md)도 제공됩니다.

실제 Chromium에서 제품 빌드를 실행했습니다. 실행 기록, 연합, 토폴로지, 사용량, 예산, 사용자 관리는 로컬 SQLite 테스트 서버에서 촬영했습니다. 그 외 화면은 REST와 WebSocket의 예시 응답을 사용했습니다. 시각, 요청 ID, 테스트 서버 주소는 실행할 때마다 달라질 수 있습니다. 모바일은 375 × 812, 데스크톱은 1440 × 900입니다.

| 화면 | 확인할 변화 |
| --- | --- |
| [관계도](screens/map.webp) | 도구를 묶고 점과 광택을 줄여 실제 위임 경로를 강조 |
| [관계도 · 모바일](screens/map-phone.webp) | 이름을 읽기 쉽게 확대하고 오른쪽 위에 대화 버튼 배치 |
| [멤버](screens/agents-members.webp) | 표 머리글을 고정하고 행과 검색창을 인박스에 맞춤 |
| [멤버 · 모바일](screens/members-phone.webp) | 마지막 행의 설정 버튼을 대화 버튼과 분리 |
| [인박스](screens/inbox.webp) | 한 줄에 한 요청, 업데이트 시간을 가리지 않는 하단 영역 |
| [인박스 · 모바일](screens/inbox-phone.webp) | 상단 대화 버튼과 작업 탭을 분리 |
| [승인 요청](screens/detail.webp) | 영향 범위와 파일을 결정 버튼 위에 모아 표시 |
| [작업](screens/inbox-task.webp) | 담당자와 상태를 같은 행에서 비교 |
| [실행 기록](screens/run-detail.webp) | 실행 목록과 승인 출처를 동시에 확인 |
| [대화와 위임](screens/chat-thread.webp) | 스레드 헤더와 내 메시지의 색 대비 조정 |
| [어두운 테마](screens/chat-dark.webp) | 대화와 선택 상태에 서로 다른 표면 사용 |
| [대화 · 모바일](screens/chat-mobile.webp) | 답글과 현재 담당자, 작업 중단 범위를 유지 |
| [완료된 위임](screens/chat-done.webp) | 응답이 끝난 뒤의 타임라인 |
| [에이전트 설정](screens/settings.webp) | 같은 관계도 위에서 세부 정보 편집 |
| [권한](screens/set-permissions.webp) | 설명과 선택지를 묶고 제어 높이 유지 |
| [워크스페이스](screens/workspace.webp) | 파일 목록, 검색, 지침 편집기 |
| [머신](screens/machine-detail.webp) | 등록 버튼을 제목 옆으로 이동 |
| [개인 설정](screens/personal.webp) | 계정 옆에서 언어와 테마 변경 |
| [로그인](screens/login.webp) | 공통 워드마크와 필드 간격 |
| [첫 방문](screens/first-use.webp) | 첫 프로젝트 만들기를 중심에 배치 |
| [프로젝트 만들기](screens/onboarding.webp) | 모달에서 입력하고 원래 화면으로 복귀 |
| [인박스 오류](screens/unavailable.webp) | 빈 목록으로 오해하지 않도록 실패와 재시도 표시 |
| [검색 결과 없음](screens/empty.webp) | 초기화로 목록 복귀 |
| [에이전트 50명](screens/dense.webp) | 단일 허브와 긴 이름이 있는 방사형 보기 |
| [사용량](screens/live-admin-usage.webp) | 요청, 토큰, 비용을 한 줄로 비교 |
| [예산](screens/live-admin-budgets.webp) | 예산이 없을 때의 다음 행동 |
| [사용자 관리](screens/live-admin-users.webp) | 계정과 관리 권한 확인 |
| [스킬](screens/admin-skills.webp) | 승인 대기 목록의 빈 상태 |
| [MCP 서버](screens/admin-mcp-templates.webp) | 기본 제공 목록과 사용자 지정 목록 |
| [연합](screens/live-admin-federation.webp) | 연결과 교환 상태 |
| [토폴로지](screens/live-topology.webp) | 노드와 연결 방향 확인 |
| [게스트 초대](screens/invite-test.webp) | 기존 세션 종료 안내와 참여 양식 |
| [게스트 대화](screens/guest.webp) | 현재 방으로 제한된 대화 |
| [잘못된 주소](screens/unknown.webp) | 홈으로 복귀 |

### 관계도

![관계도 전후 비교](screens/map.webp)

### 관계도 · 모바일

![관계도 · 모바일 전후 비교](screens/map-phone.webp)

### 멤버

![멤버 전후 비교](screens/agents-members.webp)

### 멤버 · 모바일

![멤버 · 모바일 전후 비교](screens/members-phone.webp)

### 인박스

![인박스 전후 비교](screens/inbox.webp)

### 인박스 · 모바일

![인박스 · 모바일 전후 비교](screens/inbox-phone.webp)
