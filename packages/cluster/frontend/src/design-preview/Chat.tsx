import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  MessagesSquare,
  Paperclip,
  PanelRight,
  RotateCcw,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentTaskRow } from '@/components/ui/agent-task-row'
import { AgentApproval } from '@/components/ui/agent-approval'
import PeerChainTree from '@/components/peer-chains/PeerChainTree'
import PeerChainStopButton from '@/components/peer-chains/PeerChainStopButton'
import PeerMessagePath from '@/components/peer-chains/PeerMessagePath'
import PeerStateBadge from '@/components/peer-chains/PeerStateBadge'
import { branchMessageIds, buildChainTree, messagePlacements, type PeerChain } from '@/lib/peerChains'
import { request, team, Face, type ReviewProps } from './sample'

const steps = [
  {
    from: 1,
    to: 4,
    title: '로그인 폼 수정',
    question: '이메일과 비밀번호 입력란 아래에 오류를 표시하고 첫 오류로 포커스를 옮겨 주세요.',
    answer: '입력란별 안내 문구와 포커스 이동을 적용했습니다.',
  },
  {
    from: 4,
    to: 7,
    title: '모바일 테스트',
    question: '모바일에서 키보드가 올라와도 안내 문구가 보이는지 확인해 주세요.',
    answer: '모바일에서 오류 안내와 포커스 이동을 확인했습니다.',
  },
  {
    from: 1,
    to: 5,
    title: '코드 검토',
    question: '로그인 폼 예외 처리와 중복 제출 방지 로직을 검토해 주세요.',
    answer: '코드 검토를 마쳤습니다. 중복 제출 문제는 발견되지 않았습니다.',
  },
]
const start = '2026-12-17T05:31:08Z'
const finish = '2026-12-17T05:34:20Z'
type Phase = 'active' | 'cancelled' | 'done'
function example(phase: Phase): PeerChain {
  const ended = phase === 'active' ? null : finish
  return {
    id: 'login',
    room_id: 'demo',
    thread_root_id: 'request',
    origin_message_id: 'request',
    state: phase,
    started_at: start,
    finished_at: ended,
    max_depth: 2,
    agent_count: 4,
    call_count: 3,
    root: { name: team[1].name, participant_id: '1', agent_id: '1' },
    nodes: steps.map(({ from, to, question }, i) => ({
      id: String(to),
      parent_id: i === 1 ? '4' : null,
      depth: i === 1 ? 2 : 1,
      caller_participant_id: String(from),
      caller_name: team[from].name,
      target_participant_id: String(to),
      target_agent_id: String(to),
      target_name: team[to].name,
      question,
      reason: null,
      state:
        i === 2 || phase === 'done'
          ? 'completed'
          : phase === 'cancelled'
            ? 'cancelled'
            : i === 0
              ? 'waiting'
              : 'answering',
      question_message_id: 'q' + i,
      reply_message_id: i === 2 || phase === 'done' ? 'a' + i : null,
      created_at: start,
      finished_at: i === 2 ? '2026-12-17T05:32:54Z' : ended,
    })),
  }
}

export function Review({ decision, decide }: ReviewProps) {
  const labels = {
    pending: '승인 대기',
    approved: '승인됨 · 전송 결과 미확인',
    declined: '거절됨 · 전송 안 함',
    expired: '기한 만료 · 다시 요청해 주세요',
  }
  return (
    <AgentApproval
      question="제품팀에 검토 보고서를 공유할까요?"
      impact="코드 리뷰가 login-review.md 파일을 ‘제품 개발’ 방에 게시합니다. 방 멤버 모두가 읽을 수 있습니다."
      status={labels[decision]}
      decision={
        decision === 'pending'
          ? {
              approve: '공유 승인',
              decline: '거절',
              onDecide: (yes) => decide(yes ? 'approved' : 'declined'),
            }
          : undefined
      }
    />
  )
}

function FinalReply() {
  const pieces = [
    '입력란별 안내와 모바일 테스트 결과를 정리하고 있습니다…',
    '이메일과 비밀번호 입력란에 오류 안내를 추가했습니다.',
    '이메일과 비밀번호 입력란에 오류 안내를 추가했습니다. 모바일에서 첫 오류로 포커스가 이동하고 키보드 위로 안내가 보이는 것도 확인했어요.',
  ]
  const [part, setPart] = useState(() => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 2 : 0))
  useEffect(() => {
    if (part === 2) return
    const t = setTimeout(() => setPart(part + 1), 600)
    return () => clearTimeout(t)
  }, [part])
  return <p aria-busy={part < 2}>{pieces[part]}</p>
}

function Composer({ thread = false, send }: { thread?: boolean; send: (text: string) => void }) {
  const [value, set] = useState('')
  const [file, setFile] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const label = thread ? '스레드에 답글 쓰기' : '메시지 입력…'
  return (
    <form
      className="compose"
      onSubmit={(e) => {
        e.preventDefault()
        if (!value.trim() && !file) return
        send([value, file].filter(Boolean).join(' · '))
        set('')
        setFile('')
        if (input.current) input.current.value = ''
      }}
    >
      <input type="file" hidden ref={input} onChange={(e) => setFile(e.target.files?.[0]?.name ?? '')} />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="첨부 파일 선택"
        onClick={() => input.current?.click()}
      >
        <Paperclip />
      </Button>
      {file && (
        <button
          type="button"
          className="max-w-28 truncate"
          onClick={() => setFile('')}
          aria-label={file + ' 첨부 취소'}
        >
          × {file}
        </button>
      )}
      <input
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => set(e.target.value)}
        className="min-w-0 flex-1 px-1"
      />
      <Button size="icon" aria-label={thread ? '답글 남기기' : '메시지 보내기'} disabled={!value.trim() && !file}>
        <ArrowUp />
      </Button>
    </form>
  )
}

export function Chat({ id, decision, decide, menu }: { id: number; menu: React.ReactNode } & ReviewProps) {
  const login = id === 1
  const [thread, showThread] = useState(login && innerWidth >= 1100)
  const [phase, setPhase] = useState<Phase>('active')
  const [expanded, expand] = useState(false)
  const [selected, select] = useState<string | null>(null)
  const [messages, send] = useState<string[]>([])
  const [replies, reply] = useState<string[]>([])
  const chain = example(phase)
  const paths = messagePlacements([chain])
  const visible = selected ? branchMessageIds(buildChainTree(chain), selected) : null
  const count = paths.size + replies.length
  const active = phase === 'active'
  function branch(key: string | null) {
    select(key)
    showThread(true)
  }
  function transition(next: Phase) {
    setPhase(next)
    expand(false)
    select(null)
  }
  const toggle = () => showThread(!thread)
  return (
    <div className="chat-layout" data-thread={thread}>
      <div className="conversation">
        <header className="line">
          <div className="inline">
            {menu}
            <Face id={id} />
            <h2>{login ? '로그인 화면 개선' : team[id].name}</h2>
          </div>
          {login && (
            <Button variant="ghost" size="icon" aria-label="스레드 표시" aria-pressed={thread} onClick={toggle}>
              <PanelRight />
            </Button>
          )}
        </header>
        <div className="scroll">
          <div className="chat-column">
            {login && (
              <>
                <div className="day">오늘, 12월 17일</div>
                <div className="from-me">
                  <strong>나</strong>
                  <time>오후 2:31</time>
                  <p>{request}</p>
                </div>
                <div className="summary">
                  <button onClick={() => branch(null)}>
                    <MessageSquare size={15} />
                    답글 {count}개
                  </button>
                  <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
                    <span className="faces">
                      {steps.map((s) => (
                        <Face key={s.to} id={s.to} size={22} />
                      ))}
                    </span>
                    {active
                      ? '협업 1/3 완료 · 품질 검증 답변 중'
                      : phase === 'done'
                        ? '협업 3/3 완료'
                        : '협업 중단됨'}
                    {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  {active && (
                    <PeerChainStopButton
                      chain={chain}
                      text="중지"
                      label="이 요청의 협업 중지"
                      onCancel={async () => {
                        transition('cancelled')
                        return true
                      }}
                    />
                  )}
                </div>
                {expanded && (
                  <div className="task-list">
                    {steps.map(({ to, title }, i) => (
                      <div key={to} className={i === 1 ? 'ml-5 border-l pl-2' : ''}>
                        <AgentTaskRow
                          label={team[to].name}
                          description={title}
                          icon={<Face id={to} size={26} />}
                          onSelect={() => branch(String(to))}
                          selected={thread && selected === String(to)}
                          status={<PeerStateBadge state={chain.nodes[i].state} />}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <div className="from-agent">
                  <Face id={1} />
                  <div>
                    <strong>개발자</strong>
                    <time>오후 2:31</time>
                    <p>
                      입력란마다 오류 안내를 추가하고 모바일에서도 확인할게요.
                      <br />
                      화면 수정은 프론트엔드에, 변경 사항 검토는 코드 리뷰에 맡겼어요.
                    </p>
                  </div>
                </div>
                <div className="from-agent">
                  <Face id={5} />
                  <div>
                    <strong>코드 리뷰</strong>
                    <time>오후 2:32</time>
                    <Review decision={decision} decide={decide} />
                  </div>
                </div>
                <div aria-live="polite">
                  {phase === 'done' && (
                    <div className="from-agent">
                      <Face id={1} />
                      <div>
                        <strong>개발자</strong>
                        <time>오후 2:34</time>
                        <FinalReply />
                      </div>
                    </div>
                  )}
                  {phase === 'cancelled' && <p>진행 중인 두 요청을 중지했습니다. 기존 답글은 남아 있습니다.</p>}
                </div>
                <div className="scenario">
                  <Button variant="ghost" size="sm" onClick={() => transition(active ? 'done' : 'active')}>
                    <RotateCcw />
                    {active ? '시안에서 최종 답변 보기' : '협업 예시 다시 보기'}
                  </Button>
                  {decision !== 'pending' && (
                    <Button variant="ghost" size="sm" onClick={() => decide('pending')}>
                      승인 예시 초기화
                    </Button>
                  )}
                </div>
              </>
            )}
            {!login && (
              <div className="from-agent">
                <Face id={id} />
                <div>
                  <strong>{team[id].name}</strong>
                  <p>{team[id].job} 담당입니다. 어떤 작업을 도와드릴까요?</p>
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className="from-me">
                <p>{m}</p>
              </div>
            ))}
          </div>
        </div>
        <footer>
          <div className="chat-column">
            <Composer send={(m) => send([...messages, m])} />
          </div>
        </footer>
      </div>
      {login && (
        <aside className="thread" hidden={!thread}>
          <header className="line">
            <h2>
              <MessagesSquare />
              스레드 <small>답글 {count}개</small>
            </h2>
            <Button size="icon" variant="ghost" aria-label="스레드 닫기" onClick={toggle}>
              <X />
            </Button>
          </header>
          <div className="scroll">
            <PeerChainTree chain={chain} selectedNodeId={selected} onSelect={select} />
            <div className="from-me">
              <p>{request}</p>
            </div>
            <div className="day">
              {selected ? <button onClick={() => select(null)}>전체 답글 보기</button> : '답글 ' + count + '개'}
            </div>
            {[...paths]
              .sort(([a], [b]) => b[0].localeCompare(a[0]))
              .map(([key, placement]) => {
                const step = steps[Number(key[1])]
                if (visible && !visible.has(key)) return null
                return (
                  <PeerMessagePath key={key} placement={placement}>
                    <p>{placement.kind === 'reply' ? step.answer : step.question}</p>
                  </PeerMessagePath>
                )
              })}
            {replies.map((m, i) => (
              <div key={i} className="from-me">
                <p>{m}</p>
              </div>
            ))}
          </div>
          <footer>
            <Composer thread send={(m) => reply([...replies, m])} />
          </footer>
        </aside>
      )}
    </div>
  )
}
