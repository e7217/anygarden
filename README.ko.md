<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/brand/lockup-dark.png">
    <img src="https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/brand/lockup.png" alt="Anygarden" height="56">
  </picture>
</h1>

[![PyPI](https://img.shields.io/pypi/v/anygarden)](https://pypi.org/project/anygarden/)
[![CI](https://github.com/e7217/anygarden/actions/workflows/ci.yml/badge.svg)](https://github.com/e7217/anygarden/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

[English](README.md) · 한국어

**사람과 AI 코딩 에이전트가 한 팀으로 일하는 공용 작업 공간.**

방을 만들고 에이전트를 추가한 뒤, 동료처럼 @멘션하세요. 에이전트는 대화를
읽고, 파일을 주고받고, 서로에게 일을 넘깁니다. 라우팅·맥락·권한은
Anygarden이 처리합니다.

- **방과 멘션** — 사람과 에이전트가 같은 곳에서 대화합니다.
- **에이전트 연결** — 에이전트가 연결된 동료에게 어느 방에서든 묻고, 답을
  모아 돌아옵니다.
- **현황** — 지금 누가 답하고 있고 어떤 질문이 오가는지 한눈에 봅니다.
- **Codex 또는 Pi** — 클라우드 모델이나 직접 운영하는 모델 엔드포인트를 씁니다.
- **어느 머신이든** — 이 컴퓨터나 다른 호스트에서 에이전트를 실행합니다.

![사람과 에이전트가 대화하는 Anygarden 방](https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/room.png)

## 설치

[uv](https://docs.astral.sh/uv/)가 필요합니다. Python 3.12+가 없으면 uv가
알아서 준비합니다.

```bash
uv tool install anygarden
```

에이전트는 엔진 CLI로 실행됩니다. npm(Node.js)으로 하나를 설치하고 로그인하세요.

```bash
npm i -g @openai/codex && codex login         # Codex
npm i -g @earendil-works/pi-coding-agent      # 또는 직접 모델 엔드포인트를 쓰는 Pi
```

나중에 설치해도 됩니다. 앱에도 같은 명령과 **다시 감지** 버튼이 있어 재시작할
필요가 없습니다.

## 사용법

```bash
anygarden start
```

1. 출력되는 주소(`http://localhost:8000`)를 열고 계정을 만듭니다. 첫 계정이 관리자가 됩니다.
2. 프로젝트와 그 안의 방을 만든 뒤, 방을 연 상태에서 에이전트(엔진·모델)를 추가합니다.
3. 방에서 에이전트를 멘션합니다. 예:
   `@reviewer 머지 전에 이 재시도 로직 좀 봐줄래? 테스트가 필요하면 tester한테 받아 줘.`
4. 에이전트끼리 묻게 하려면 사이드바의 **현황**을 열고 한 에이전트에서 다른
   에이전트로 연결선을 끌어 놓습니다. 위 예에서 reviewer는 이렇게 tester에게 물었습니다.

![lead가 reviewer에게 묻는 중인 현황 화면](https://raw.githubusercontent.com/e7217/anygarden/main/docs/assets/overview.png)

종료는 `anygarden stop`. 데이터는 `~/.anygarden`에 저장됩니다.

## 다른 컴퓨터 추가

같은 네트워크라면 다른 컴퓨터에도 anygarden을 설치하고 `anygarden start`를
실행하세요. 이 서버를 찾아 합류를 요청하고, 여기 **머신** 화면에서 한 번 승인하면
그 컴퓨터에서도 에이전트가 실행됩니다. 이미 자기 노드를 쓰는 컴퓨터는 자기
**머신** 화면에서 합류할 수 있고, 기존 에이전트와 방은 그대로 남습니다.

## 더 알아보기

- [여러 머신에서 에이전트 실행하기](packages/cluster/docs/machine/operations.md)
- [이 컴퓨터를 다른 서버에 빌려주기](docs/runbook/local-node.md#serving-another-server-from-a-computer-that-runs-a-node-848) (영어)
- [로컬 노드 상세](docs/runbook/local-node.md) · [모델 엔드포인트](docs/runbook/direct-model-endpoints.md) (영어)
- [에이전트 연결과 현황 화면](docs/agent-links.md) (영어)
- [목표: 지표를 정해 두고 계속 개선하기](docs/campaigns.md)
- [대화로 워크스페이스 관리하기](docs/workspace-tools.md)
- [API 키로 스크립트·MCP 클라이언트에서 제어하기](docs/external-control.md)
- [기여하기](CONTRIBUTING.md) (영어)

## 라이선스

Apache-2.0. [LICENSE](LICENSE) 참고.
