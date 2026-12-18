import {
  Check,
  ChevronRight,
  Cpu,
  GitBranch,
  MessageSquare,
  Search,
  Settings2,
  ShieldCheck,
  UserRound,
  X,
} from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { AgentTaskRow } from '@/components/ui/agent-task-row'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { Engine, Face, links, useScenario, states, Signal, team, type ReviewProps } from './sample'
import { Review } from './Chat'

type Selection = { selected: number; select: (id: number) => void }
type Filter = { q: string; state: string }
export function Directory({
  history,
  filter,
  update,
  selected,
  select,
}: { history: boolean; filter: Filter; update: (v: Filter) => void } & Selection) {
  const { team, runs } = useScenario()
  const data = history ? runs : team.map((a, i) => ({ id: i, title: a.name, state: a.state, time: '' }))
  const all = data
    .map((row, i) => ({ ...row, i }))
    .filter(({ id, state, title }) => {
      const a = team[id]
      return (
        (!filter.state || filter.state === state) &&
        [a.name, a.model, a.engine, a.machine, title]
          .join(' ')
          .toLowerCase()
          .includes(filter.q.trim().toLowerCase())
      )
    })
  return (
    <div className="directory scroll">
      <div className="line">
        <label className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            type="search"
            density="compact"
            aria-label="검색"
            placeholder={history ? '작업 또는 담당자 검색' : '이름, 모델, 머신 검색'}
            className="pl-9"
            value={filter.q}
            onChange={(e) => update({ ...filter, q: e.target.value })}
          />
        </label>
        <Select
          density="compact"
          className="w-auto"
          aria-label="상태"
          value={filter.state}
          onChange={(e) => update({ ...filter, state: e.target.value })}
        >
          <option value="">모든 상태</option>
          {[...new Set(data.map((a) => a.state))].map((s) => (
            <option key={s} value={s}>
              {states[s][1]}
            </option>
          ))}
        </Select>
      </div>
      <Table aria-label={history ? '실행 기록' : '멤버'}>
        <TableHeader>
          <TableRow>
            {(history ? ['작업', '담당자', '시작 시각', '상태', ''] : ['멤버', '엔진', '머신', '상태', '']).map(
              (t) => (
                <TableHead key={t}>{t}</TableHead>
              ),
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {all.map(({ i, id, title, state, time }) => (
            <TableRow
              key={i}
              className={history ? 'agent-run-row' : 'agent-member-row'}
              data-state={selected === i ? 'selected' : undefined}
            >
              <TableCell>
                <button className="inline text-left" onClick={() => select(i)} aria-pressed={selected === i}>
                  <Face id={id} />
                  <span>
                    <strong>{title}</strong>
                    <small className={history ? 'run-owner' : undefined}>
                      {history ? team[id].name : team[id].job}
                    </small>
                  </span>
                </button>
              </TableCell>
              <TableCell>{history ? team[id].name : <Engine id={id} />}</TableCell>
              <TableCell>{history ? <time>{time}</time> : team[id].machine}</TableCell>
              <TableCell>
                <Signal state={state} />
              </TableCell>
              <TableCell>
                <ChevronRight size={15} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!all.length && (
        <div className="empty">
          검색 결과가 없습니다.
          <Button variant="link" onClick={() => update({ q: '', state: '' })}>
            필터 초기화
          </Button>
        </div>
      )}
    </div>
  )
}

export function Detail({
  selected: id,
  select,
  openRun,
  close,
  chat,
  settings,
}: { openRun: (i: number) => void; close: () => void; chat: () => void; settings: () => void } & Selection) {
  const { team, runs } = useScenario()
  const a = team[id]
  const last = runs.findIndex((r) => r.id === id)
  return (
    <aside className="detail scroll">
      <section>
        <div className="line">
          <div className="inline">
            <Face id={id} size={44} />
            <div>
              <h1>{a.name}</h1>
              <Signal state={a.state} />
            </div>
          </div>
          <Button variant="ghost" size="icon" aria-label="상세 닫기" onClick={close}>
            <X />
          </Button>
        </div>
        <p>{a.job} 담당</p>
        <div className="inline">
          <Button className="flex-1" disabled={a.state === 'offline'} onClick={chat}>
            <MessageSquare />
            대화 열기
          </Button>
          <Button variant="outline" onClick={settings}>
            <Settings2 />
            설정
          </Button>
        </div>
      </section>
      {last >= 0 && (
        <section>
          <h3>최근 실행</h3>
          <AgentTaskRow
            label={runs[last].title}
            description={runs[last].time}
            status={<Signal state={runs[last].state} />}
            onSelect={() => openRun(last)}
          />
        </section>
      )}
      <section>
        <h3>실행 환경</h3>
        <dl>
          <dt>엔진</dt>
          <dd>
            <Engine id={id} />
          </dd>
          <dt>모델</dt>
          <dd>{a.model}</dd>
          <dt>머신</dt>
          <dd>{a.machine}</dd>
        </dl>
      </section>
      {[true, false].map((out) => {
        const ids = links.filter((pair) => pair[out ? 0 : 1] === id).map((pair) => pair[out ? 1 : 0])
        return (
          ids.length > 0 && (
            <section key={String(out)}>
              <h3>
                {out ? '질문할 수 있음' : '질문을 받음'} <small>{ids.length}</small>
              </h3>
              {ids.map((i) => (
                <AgentTaskRow
                  key={i}
                  label={team[i].name}
                  icon={<Face id={i} size={24} />}
                  status={<Signal state={team[i].state} />}
                  onSelect={() => select(i)}
                />
              ))}
            </section>
          )
        )
      })}
    </aside>
  )
}

export function RunDetail({ index, close, ...review }: { index: number; close: () => void } & ReviewProps) {
  const { team, runs } = useScenario()
  const run = runs[index]
  return (
    <aside className="detail scroll">
      <section>
        <div className="line">
          <Signal state={run.state} />
          <Button variant="ghost" size="icon" aria-label="상세 닫기" onClick={close}>
            <X />
          </Button>
        </div>
        <h1>{run.title}</h1>
        <p>{run.note}</p>
        <dl>
          <dt>시작</dt>
          <dd>12월 17일 {run.time}</dd>
          <dt>담당자</dt>
          <dd className="inline">
            <Face id={run.id} size={24} />
            {team[run.id].name}
          </dd>
        </dl>
      </section>
      {index === 1 && (
        <section>
          <Review {...review} />
          <Button
            size="sm"
            variant="link"
            onClick={() => review.decide(review.decision === 'pending' ? 'expired' : 'pending')}
          >
            {review.decision === 'pending' ? '만료 예시 보기' : '승인 예시 초기화'}
          </Button>
        </section>
      )}
      {index < 4 && (
        <section>
          <a className="inline" href="#chat">
            <MessageSquare size={16} />
            원래 대화 열기 <ChevronRight size={14} />
          </a>
        </section>
      )}
    </aside>
  )
}

export function initialDraft(id: number) {
  const a = team[id]
  return {
    name: a.name,
    description: id === 1 ? '제품 기능을 구현하고, 프론트엔드와 코드 리뷰 에이전트에게 검토를 요청합니다.' : a.job,
    model: a.model,
    permission: '표준',
    machine: a.machine,
  }
}
export function Settings({
  id,
  draft,
  save,
}: {
  id: number
  draft: ReturnType<typeof initialDraft>
  save: (next: ReturnType<typeof initialDraft>) => void
}) {
  const [page, go] = useState(0)
  const changed = JSON.stringify(initialDraft(id)) !== JSON.stringify(draft)
  const topics = [
    ['기본 정보', UserRound],
    ['모델 연결', Cpu],
    ['권한', ShieldCheck],
    ['에이전트 연결', GitBranch],
  ] as const
  const select = (label: string, key: 'model' | 'permission' | 'machine', values: string[]) => (
    <label className="setting settings-field">
      {label}
      <Select value={draft[key]} onChange={(e) => save({ ...draft, [key]: e.target.value })}>
        {values.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </Select>
    </label>
  )
  return (
    <div className="settings">
      <nav aria-label="설정 항목">
        {topics.map(([name, Icon], i) => (
          <button key={name} aria-current={i === page || undefined} onClick={() => go(i)}>
            <Icon />
            {name}
          </button>
        ))}
      </nav>
      <div className="scroll">
        <div className="fields">
          <div className="line">
            <h1>{topics[page][0]}</h1>
            {changed ? (
              <Button size="sm" variant="ghost" onClick={() => save(initialDraft(id))}>
                예시 초기화
              </Button>
            ) : (
              <small className="inline">
                <Check size={15} />
                시안 내 자동 저장
              </small>
            )}
          </div>
          {page === 0 && (
            <>
              <label className="setting settings-field">
                아이콘과 이름
                <span className="flex items-center gap-3">
                  <Face id={id} size={40} />
                  <Input aria-label="이름" required value={draft.name} onChange={(e) => save({ ...draft, name: e.target.value })} />
                </span>
              </label>
              {!draft.name.trim() && <p role="alert">이름을 입력하세요.</p>}
              <label className="setting settings-field">
                공개 설명
                <span>
                  <Textarea
                    rows={2}
                    className="min-h-14"
                    value={draft.description}
                    onChange={(e) => save({ ...draft, description: e.target.value })}
                  />
                  <small>사용자와 다른 에이전트가 이 설명을 볼 수 있습니다.</small>
                </span>
              </label>
              <h2>실행 환경</h2>
              <dl className="settings-properties mb-2">
                <dt>엔진</dt>
                <dd><Engine id={id} /></dd>
              </dl>
              {select('실행 머신', 'machine', ['studio-01', 'studio-02', 'studio-03'])}
              {['모델', '권한'].map((label, i) => (
                <div key={label} className="setting settings-field">
                  {label}
                  <div className="line">
                    {i ? draft.permission : draft.model}
                    <Button size="sm" variant="link" onClick={() => go(i + 1)}>
                      {topics[i + 1][0]}
                      <ChevronRight />
                    </Button>
                  </div>
                </div>
              ))}
            </>
          )}
          {page === 1 && select('모델', 'model', [team[id].model, '엔진 기본값'])}
          {page === 2 && select('권한', 'permission', ['읽기 전용', '표준', '모든 작업 확인'])}
          {page === 3 &&
            team.map(
              (a, i) =>
                i !== id && (
                  <AgentTaskRow
                    key={i}
                    label={a.name}
                    icon={<Face id={i} />}
                    status={links.some(([from, to]) => from === id && to === i) ? '질문 가능' : '연결 안 됨'}
                  />
                ),
            )}
          {changed && <small role="status">이 탭의 설정 예시에만 반영됩니다. 새로고침하면 초기화됩니다.</small>}
        </div>
      </div>
    </div>
  )
}
