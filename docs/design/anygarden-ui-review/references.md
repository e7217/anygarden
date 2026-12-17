# 에이전트 화면 설계 브리프와 참고 자료

[공유받은 Threads 글](https://www.threads.com/@hwanmago/post/Dg15R_Lj48k)을 출발점으로 삼았다. [화면 시안](../../research/agent-ui/workspace.html)은 예시 데이터로만 동작한다. [제품 디자인 규칙](../../../DESIGN.md)과 제품의 기존 권한 및 대화 구조를 우선한다.

## 먼저 풀 문제

관리자가 제품팀의 개발자에게 로그인 오류 안내 수정을 맡긴다. 개발자가 프론트엔드에 구현을 요청한다. 프론트엔드가 다시 품질 검증에 모바일 확인을 요청한다. 개발자가 따로 요청한 코드 리뷰는 검토를 끝내고 제품팀에 보고서를 공유해도 되는지 묻는다.

- 관계도에서 누가 누구에게 질문할 수 있는지, 실제 어느 경로에서 일하고 있는지 구별할 수 있어야 한다.
- 멤버를 이름으로 찾고 에이전트 상세에서 설정을 연다. 설정을 닫으면 같은 선택과 검색어를 유지한다.
- 대화에선 원래 요청, 현재 담당자, 사용자 결정이 필요한 일, 최종 답변 순으로 읽는다. 협업은 한 줄로 시작한다. 담당자별 원문과 답글은 기존 스레드에서 읽는다.
- 승인은 파일명과 공개 범위를 먼저 보여준다. 검토 완료, 공유 승인, 실제 전송 결과는 서로 다른 사실이다. 만료 후에는 이전 승인 버튼을 없앤다.

## 레퍼런스에서 선택한 부분

| 확인한 예시 | 적용한 결정 | 직접 확인할 곳 |
| --- | --- | --- |
| [Beautiful UI](https://www.beautifului.dev/)의 Task Rows, Task Plan | 작업마다 제목과 상태를 같은 행에 둔다. 상세가 있는 행에만 화살표를 붙인다. 진행 중 사용자의 판단이 필요한 일을 따로 보여준다. | 대화에서 협업 펼치기 → 품질 검증 선택 |
| 같은 사이트의 Approval Card, Expired Approval | 질문과 결과를 분리하고, 사용자가 다시 결정할 수 없는 상태에서는 선택지를 제거한다. 시안의 초기화는 데모 제어다. | 실행 기록 → 검토 보고서 공유 → 만료 예시 보기 |
| 같은 사이트의 Thinking, Streaming Text, Chat | 현재 하는 일을 짧게 알리고 한 답변 안에서 결과를 이어 쓴다. 동작 줄이기에서는 예시 답변 전체를 바로 표시한다. | 대화 → 시안에서 최종 답변 보기 |
| [21st.dev의 Settings Card with Sidebar](https://21st.dev/@cnippet-dev/components/v-card-17) | 선택한 대상의 설정 섹션만 교체한다. 데스크톱에서는 섹션 이름을 왼쪽에 고정하고 상단에 복귀 경로를 둔다. | 멤버 → 개발자 → 설정 → 모델 연결 |
| [21st.dev의 Sidebar with Search and Profile](https://21st.dev/@uiable/components/sidebar-5) | 탐색과 계정을 상하로 나누고 목록 검색은 필터 옆에 둔다. 프로젝트 방은 프로젝트 아래에 둔다. | 멤버 검색과 제품팀 펼치기 |

기존 React 컴포넌트와 테마 변수를 사용해 다시 구현했다. 외부 UI 소스나 유료 컴포넌트는 포함하지 않았다. 각 제품 화면의 변경 여부는 [계획 2절](../../plans/2026-12-17-agent-workspace-v2.md)에서 확인한다.

## 개발 스킬과 적용 범위

| 설치한 원본과 고정 버전 | 검토에 쓸 지침 |
| --- | --- |
| [Taste Skill](https://github.com/Leonxlnx/taste-skill/tree/952435f63acece7d2fcb4b4d3c1786c1c43603e0/skills/taste-skill) · `design-taste-frontend` | 주 작업이 먼저 보이도록 정렬하고 실제 화면 네 가지 폭을 검토한다. 마케팅 사이트용 히어로와 자동 재생 효과는 업무 화면에서 제외한다. |
| [UI Skills](https://www.ui-skills.com/)의 [baseline-ui](https://github.com/ibelick/skills/tree/9cbc21ecaadc099e4ba6478b051b615cbe9d066a/skills/baseline-ui) | 기존 프리미티브, 아이콘의 접근 가능한 이름, 입력 오류 위치, 필터 초기화, 표의 숫자 정렬을 확인한다. |
| [Emil Design Engineering](https://github.com/emilkowalski/skills/tree/2f93ed7588b98677c9c7906ff60f9691dc4dd50a/skills/emil-design-eng) | 반복하는 탭·키보드 조작은 즉시 반영한다. 마우스 누름 피드백만 120ms로 제한하고 동작 줄이기를 따른다. |

세 스킬은 이 작업 트리의 `.agents/skills/`에 설치했다. 설치된 파일은 Git 추적 대상에서 빠지므로 다른 체크아웃에서 같은 버전이 필요하면 저장소 루트에서 아래 명령을 쓴다. 같은 이름의 기존 설치를 덮어쓰지 않는다.

```bash
installer="${CODEX_HOME:-$HOME/.codex}/skills/.system/skill-installer/scripts/install-skill-from-github.py"
dest="$PWD/.agents/skills"
mkdir -p "$dest"
python3 "$installer" --dest "$dest" --repo Leonxlnx/taste-skill --path skills/taste-skill --ref 952435f63acece7d2fcb4b4d3c1786c1c43603e0
python3 "$installer" --dest "$dest" --repo ibelick/skills --path skills/baseline-ui --ref 9cbc21ecaadc099e4ba6478b051b615cbe9d066a
python3 "$installer" --dest "$dest" --repo emilkowalski/skills --path skills/emil-design-eng --ref 2f93ed7588b98677c9c7906ff60f9691dc4dd50a
```

Codex를 다시 시작하면 스킬 목록에 반영된다. 사용자 전역 설정과 제품 안에서 실행되는 에이전트의 스킬은 이 작업의 범위에서 제외했다.
