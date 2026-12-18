// Dev-only component samples. No router, workspace data, persisted preferences or network.
import { useState } from 'react'
import { Check, Clock3, CodeXml, FileCheck2, Monitor, Moon, Sun, X } from 'lucide-react'
import { Face } from './sample'
import { AgentTaskRow } from '@/components/ui/agent-task-row'
import { AgentApproval } from '@/components/ui/agent-approval'
import { AgentNodeCard } from '@/components/ui/agent-node-card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'

export function Specimens({ dark, theme: setDark }: { dark: boolean; theme: (dark: boolean) => void }) {
  const [english, setEnglish] = useState(false)
  const [response, decide] = useState<boolean | null>(null)
  const [selected, setSelected] = useState(0)
  const [filter, setFilter] = useState('')
  const [query, setQuery] = useState('')
  const t = (ko: string, en: string) => (english ? en : ko)
  const agents = [
    { name: t('개발자', 'Developer'), status: t('응답 중', 'Responding'), icon: CodeXml },
    { name: t('프론트엔드', 'Frontend'), status: t('답변 대기', 'Waiting for reply'), icon: Monitor },
    {
      name: t('모바일 접근성 품질 검증', 'Mobile accessibility reviewer'),
      status: t('오프라인', 'Offline'),
      icon: FileCheck2,
    },
  ]
  const rows = agents.filter(
    (a) => (!filter || a.status === filter) && a.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const approvals = [
    {
      title: t('검토 보고서 제출', 'Submit review report'),
      badge: t('승인 대기', 'Approval pending'),
      tone: 'warning',
      icon: Clock3,
    },
    {
      title: t('테스트 결과 공유', 'Share test results'),
      badge: t('승인됨', 'Approved'),
      tone: 'success',
      icon: Check,
    },
    {
      title: t('외부 파일 전송', 'Send external file'),
      badge: t('거절됨', 'Rejected'),
      tone: 'destructive',
      icon: X,
    },
  ] as const
  const section = 'min-w-0 border-t pt-[var(--agent-panel-padding)]'
  return (
    <main className="workspace-ui min-h-dvh bg-[var(--color-surface)] px-5 py-8">
      <div className="mx-auto grid max-w-6xl gap-[var(--agent-section-gap)]">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <a href="#graph" className="text-caption text-[var(--color-brand-text)]">
              ← Anygarden
            </a>
            <h1 className="mt-2 text-heading">{t('에이전트 디자인 시스템', 'Agent design system')}</h1>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                document.documentElement.lang = english ? 'ko' : 'en'
                setEnglish(!english)
                setFilter('')
                setQuery('')
              }}
            >
              {t('English', '한국어')}
            </Button>
            <Button
              variant="outline"
              size="icon"
              aria-label={t('다크 모드', 'Dark mode')}
              aria-pressed={dark}
              onClick={() => {
                document.documentElement.dataset.theme = dark ? 'light' : 'dark'
                setDark(!dark)
              }}
            >
              {dark ? <Sun /> : <Moon />}
            </Button>
          </div>
        </header>
        <div className="grid grid-cols-3 gap-3 text-badge sm:grid-cols-6">
          {[
            [t('본문', 'Content'), 'foreground'],
            [t('보조 문구', 'Secondary'), 'foreground-muted'],
            [t('주요 행동', 'Action'), 'brand'],
            [t('완료', 'Completed'), 'success'],
            [t('주의', 'Attention'), 'warning'],
            [t('오류', 'Error'), 'danger'],
          ].map(([title, token]) => (
            <div key={token}>
              <div
                className="mb-2 h-8 rounded-[var(--radius-sm)]"
                style={{ background: 'var(--color-' + token + ')' }}
              />
              <strong>{title}</strong>
              <span className="ml-1 text-[var(--color-foreground-muted)]">{token}</span>
            </div>
          ))}
        </div>
        <section className={section}>
          <h2 className="mb-4 text-section font-semibold">{t('관계도 노드', 'Graph nodes')}</h2>
          <div className="flex flex-wrap gap-4">
            {agents.map(({ name, status }, i) => (
              <AgentNodeCard
                key={name}
                label={name}
                detail={status}
                icon={<Face id={[1, 4, 7][i]} />}
                selected={selected === i}
                onClick={() => setSelected(i)}
              />
            ))}
          </div>
          <p className="mt-4 text-caption text-[var(--color-foreground-muted)]" aria-live="polite">
            {t('선택', 'Selected')} · {agents[selected].name}
          </p>
        </section>
        <div className="grid items-start gap-10 md:grid-cols-2">
          <section className={section}>
            <h2 className="mb-4 text-section font-semibold">{t('멤버', 'Members')}</h2>
            <div className="mb-2 grid gap-2 sm:grid-cols-2">
              <Input
                type="search"
                density="compact"
                aria-label={t('멤버 검색', 'Find a member')}
                placeholder={t('이름 검색', 'Search by name')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Select
                density="compact"
                aria-label={t('상태', 'Status')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">{t('모든 상태', 'All states')}</option>
                {agents.map((a) => (
                  <option key={a.status}>{a.status}</option>
                ))}
              </Select>
            </div>
            <Table aria-label={t('멤버', 'Members')}>
              <TableBody>
                {rows.map(({ name, status, icon: Icon }) => (
                  <TableRow
                    key={name}
                    className="agent-member-row"
                    data-state={name === agents[selected].name ? 'selected' : undefined}
                  >
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Icon size={18} aria-hidden className="shrink-0" />
                        <div>
                          <div className="font-medium leading-normal">{name}</div>
                          <div className="text-badge leading-normal text-[var(--color-foreground-muted)]">
                            studio-01
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant="secondary" className="text-left">
                        {status}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!rows.length && (
              <p className="py-4 text-caption">{t('일치하는 멤버가 없습니다.', 'No matching members.')}</p>
            )}
            <div className="mt-8 border-t pt-5">
              <h2 className="mb-2 text-section font-semibold">{t('협업과 승인', 'Collaboration and approval')}</h2>
              {agents.slice(0, 2).map((a, i) => (
                <AgentTaskRow
                  key={i}
                  label={a.name}
                  description={
                    i ? t('모바일 테스트 요청', 'Request mobile tests') : t('로그인 화면 개선', 'Improve sign-in')
                  }
                  icon={<Face id={i ? 4 : 1} />}
                  status={a.status}
                />
              ))}
            </div>
            <div className="mt-5">
              {' '}
              <AgentApproval
                question={t('제품팀에 검토 보고서를 공유할까요?', 'Share the review with Product?')}
                impact={t(
                  '모든 방 멤버가 login-review.md 파일을 읽을 수 있습니다.',
                  'All members can read login-review.md.',
                )}
                status={
                  response === null
                    ? t('승인 대기', 'Pending')
                    : response
                      ? t('승인됨 · 전송 미확인', 'Approved · Delivery unconfirmed')
                      : t('거절됨', 'Declined')
                }
                decision={
                  response === null
                    ? { approve: t('공유 승인', 'Approve'), decline: t('거절', 'Decline'), onDecide: decide }
                    : undefined
                }
              />
            </div>
          </section>
          <div className="grid min-w-0 gap-[var(--agent-section-gap)]">
            <section className={section}>
              <h2 className="mb-2 text-section font-semibold">{t('에이전트 설정', 'Agent settings')}</h2>
              <div className="settings-field">
                <Label htmlFor="name">{t('이름', 'Name')}</Label>
                <Input id="name" key={agents[selected].name} defaultValue={agents[selected].name} />
              </div>
              <div className="settings-field">
                <Label htmlFor="machine">{t('머신', 'Machine')}</Label>
                <Select id="machine">
                  <option>studio-01</option>
                  <option>studio-02</option>
                </Select>
              </div>
              <dl className="settings-properties mt-3">
                <dt>{t('엔진', 'Engine')}</dt>
                <dd>codex-cli</dd>
              </dl>
            </section>
            <section className={section}>
              <h2 className="mb-2 text-section font-semibold">{t('실행 기록과 승인', 'Runs and approvals')}</h2>
              <Table aria-label={t('승인 상태', 'Approval status')}>
                <TableBody>
                  {approvals.map(({ title, tone, badge, icon: Icon }) => (
                    <TableRow key={tone} className="agent-run-row">
                      <TableCell>{title}</TableCell>
                      <TableCell className="text-right">
                        <Badge variant={tone} className="gap-1 text-left">
                          <Icon aria-hidden className="shrink-0" size={14} />
                          {badge}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          </div>
        </div>
      </div>
    </main>
  )
}
