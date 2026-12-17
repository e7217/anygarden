import { createContext, useContext } from 'react'
import {
  AudioLines,
  CheckCircle2,
  CircleDashed,
  Clock3,
  CodeXml,
  FilePenLine,
  FileSearch,
  GitPullRequest,
  Network,
  PanelTop,
  ScanSearch,
  ShieldCheck,
  WifiOff,
} from 'lucide-react'
import { EngineGlyph } from '@/components/EngineGlyph'

export const states = {
  running: [AudioLines, '진행 중', 'foreground'],
  waiting: [Clock3, '승인 대기', 'warning'],
  ready: [CircleDashed, '대기 중', 'foreground-muted'],
  offline: [WifiOff, '오프라인', 'foreground-muted'],
  approved: [CheckCircle2, '승인됨', 'success'],
  declined: [Clock3, '거절됨', 'foreground-muted'],
  expired: [Clock3, '기한 만료', 'foreground-muted'],
  done: [CheckCircle2, '완료', 'success'],
} as const
export type State = keyof typeof states
export function Signal({ state, compact }: { state: State; compact?: boolean }) {
  const [Icon, label, tone] = states[state]
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap align-middle text-badge font-medium"
      style={{ color: `var(--color-${tone})` }}
    >
      <Icon aria-hidden size={14} />
      {!compact && label}
    </span>
  )
}

function agent(
  name: string,
  job: string,
  icon: typeof Network,
  tone: number,
  state: State,
  engine: string,
  model: string,
  machine = 'studio-01',
) {
  return { name, job, icon, tone, state, engine, model, machine }
}
export const team = [
  agent('코디네이터', '업무 분배와 일정 조율', Network, 4, 'ready', 'Claude Code', 'Sonnet 4.5'),
  agent('개발자', '기능 구현과 코드 통합', CodeXml, 2, 'running', 'Codex CLI', 'gpt-5.4'),
  agent('리서처', '사용자 조사와 자료 분석', ScanSearch, 6, 'ready', 'Gemini CLI', 'Gemini 2.5 Pro'),
  agent('콘텐츠 기획', '제품 문구와 콘텐츠 기획', FilePenLine, 5, 'ready', 'Claude Code', 'Sonnet 4.5'),
  agent('프론트엔드', '화면 구현과 접근성 개선', PanelTop, 8, 'running', 'Codex CLI', 'gpt-5.4', 'studio-02'),
  agent('코드 리뷰', '코드 검토와 품질 관리', GitPullRequest, 4, 'waiting', 'Claude Code', 'Sonnet 4.5'),
  agent(
    '문서 편집',
    '도움말과 변경 내역 작성',
    FileSearch,
    7,
    'offline',
    'Gemini CLI',
    'Gemini 2.5 Pro',
    'studio-03',
  ),
  agent('품질 검증', '모바일 테스트와 오류 재현', ShieldCheck, 3, 'running', 'Codex CLI', 'gpt-5.4', 'studio-02'),
]
export const links = [
  [0, 2],
  [0, 1],
  [0, 3],
  [1, 4],
  [1, 5],
  [3, 6],
  [4, 7],
]
export function Face({ id, size = 32 }: { id: number; size?: number }) {
  const { icon: Icon, tone } = team[id]
  return (
    <span
      aria-hidden
      className="face"
      style={{
        width: size,
        height: size,
        background: `var(--color-tone-${tone})`,
        color: `var(--color-tone-${tone}-fg)`,
      }}
    >
      <Icon size={Math.round(size * 0.56)} strokeWidth={1.9} />
    </span>
  )
}
export const Engine = ({ id }: { id: number }) => (
  <span className="inline-flex items-center gap-2">
    <EngineGlyph engine={team[id].engine} />
    {team[id].engine}
  </span>
)
export const runs: { time: string; id: number; title: string; state: State; note: string }[] = [
  {
    time: '14:33:26',
    id: 7,
    title: '모바일 로그인 테스트',
    state: 'running',
    note: '작은 화면에서 오류 문구가 가려지는지 확인하고 있습니다.',
  },
  {
    time: '14:32:54',
    id: 5,
    title: '검토 보고서 공유',
    state: 'waiting',
    note: '코드 검토를 마쳤습니다. 보고서 공유에 승인이 필요합니다.',
  },
  {
    time: '14:32:12',
    id: 4,
    title: '입력 오류 안내 추가',
    state: 'running',
    note: '이메일과 비밀번호 안내를 추가하고 모바일 검증을 요청했습니다.',
  },
  {
    time: '14:31:08',
    id: 1,
    title: '로그인 화면 개선',
    state: 'running',
    note: '화면 수정과 코드 검토를 요청했습니다.',
  },
  {
    time: '13:48:22',
    id: 2,
    title: '사용자 인터뷰 요약',
    state: 'done',
    note: '인터뷰 내용에서 주요 개선점 세 가지를 정리했습니다.',
  },
  { time: '11:16:05', id: 3, title: '출시 안내 초안 작성', state: 'done', note: '출시 안내 초안을 작성했습니다.' },
]
export const request = '로그인 화면에 입력 오류 안내를 추가하고, 모바일에서도 잘 동작하는지 테스트해 줘.'
export type Decision = 'pending' | 'approved' | 'declined' | 'expired'
export interface ReviewProps {
  decision: Decision
  decide: (next: Decision) => void
}

export const DecisionContext = createContext<Decision>('pending')
export function useScenario() {
  const decision = useContext(DecisionContext)
  const notes = {
    pending: runs[1].note,
    approved: '공유를 승인했습니다. 파일 전송 결과는 아직 확인되지 않았습니다.',
    declined: '공유를 거절했습니다. 보고서를 보내지 않았습니다.',
    expired: '요청 기한이 지났습니다. 다시 공유하려면 새 요청이 필요합니다.',
  }
  function current<T extends { state: State }>(row: T): T {
    return row.state === 'waiting' && decision !== 'pending' ? { ...row, state: decision } : row
  }
  return {
    team: team.map(current),
    runs: runs.map((r) => (r.state === 'waiting' ? { ...current(r), note: notes[decision] } : r)),
  }
}
