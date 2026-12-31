import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Pause, Play, Square, Target } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { campaignErrorMessage, campaignStatusDetail } from '@/components/campaign/campaignErrors'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import { useAuth } from '@/hooks/useAuth'
import { canManageGoal, type RoomWorkValue } from '@/hooks/useRoomWork'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MessageKey } from '@/i18n/messages'
import { useNow } from '@/lib/elapsed'
import type { Participant } from '@/lib/participants'
import type { GoalGroup, WorkItem } from '@/lib/roomWork'
import {
  campaignActions,
  campaignStatusTone,
  type Campaign,
  type CampaignAction,
  type CampaignAttempt,
  type CampaignConfirmAdvice,
  type CampaignExtendInput,
  type CampaignStatus,
} from '@/lib/campaigns'
import { useGoalScore } from './RoomWorkList'
import WorkPanelHeader from './WorkPanelHeader'
import { TaskRow } from './WorkRow'

const BADGE_VARIANT = { neutral: 'secondary', warning: 'warning', success: 'success' } as const

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const { t } = useLocale()
  const tone = campaignStatusTone(status)
  return (
    <Badge variant={BADGE_VARIANT[tone]} data-testid="campaign-status" data-tone={tone} className="shrink-0">
      {t(`campaigns.status.${status}` as MessageKey)}
    </Badge>
  )
}

/** ``<input type="datetime-local">`` value for *iso*, in local time. */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function useCampaignFormat() {
  const { t, formatNumber, formatDate } = useLocale()
  const score = (value: number | null | undefined) =>
    value == null ? '—' : formatNumber(value, { maximumFractionDigits: 4 })
  const timeLeft = (iso: string, now: number = Date.now()): string => {
    const ms = new Date(iso).getTime() - now
    if (ms <= 0) return t('campaigns.time.passed')
    const minutes = Math.max(1, Math.round(ms / 60_000))
    const time = minutes < 60
      ? t('campaigns.time.minutes', { count: minutes })
      : minutes < 48 * 60
        ? t('campaigns.time.hours', { count: Math.round(minutes / 60) })
        : t('campaigns.time.days', { count: Math.round(minutes / 1440) })
    return t('campaigns.time.left', { time })
  }
  const date = (iso: string) => formatDate(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })
  return { t, score, timeLeft, date, formatNumber }
}

function AttemptRow({ attempt }: { attempt: CampaignAttempt }) {
  const { t, score } = useCampaignFormat()
  const label = attempt.kind === 'retrospective'
    ? t('campaigns.attempts.retrospective')
    : t('campaigns.attempts.cycle', { no: attempt.cycle_no })
  const state = attempt.outcome
    ? t(`campaigns.outcome.${attempt.outcome}` as MessageKey)
    : attempt.eval_status === 'running' || (attempt.closed_at && attempt.eval_status === 'pending')
      ? t('campaigns.attempts.scoring')
      : t('campaigns.attempts.inProgress')
  const value = attempt.trusted_score ?? attempt.dev_score
  return (
    <li className="flex min-w-0 items-baseline justify-between gap-2 py-1 text-caption font-medium" data-testid={`campaign-attempt-${attempt.id}`}>
      <span className="min-w-0 truncate text-[var(--color-foreground)]">{label} · {state}</span>
      {attempt.kind !== 'retrospective' && (
        <span className="shrink-0 tabular-nums text-[var(--color-foreground-muted)]">{score(value)}</span>
      )}
    </li>
  )
}

/**
 * Check an extension before sending it (``campaigns/service.py``
 * ``extend_campaign``): a new deadline lies ahead of now and of the
 * current one, a new budget is above the current one, and a campaign
 * ended by its deadline or budget gets what clears that end.
 */
export function validateExtend(
  campaign: Pick<Campaign, 'status' | 'deadline_at' | 'budget'>,
  deadline: string,
  budget: string,
  initialDeadline: string,
  initialBudget: string,
  now: number = Date.now(),
): { input: CampaignExtendInput } | { error: MessageKey } {
  const input: CampaignExtendInput = {}
  if (deadline && deadline !== initialDeadline) {
    const at = new Date(deadline).getTime()
    const current = campaign.deadline_at ? new Date(campaign.deadline_at).getTime() : null
    if (Number.isNaN(at) || at <= now || (current != null && at <= current)) {
      return { error: 'campaigns.error.invalidDeadline' }
    }
    input.deadline_at = new Date(at).toISOString()
  }
  if (budget.trim() !== initialBudget) {
    const tokens = Number(budget.trim())
    if (!Number.isInteger(tokens) || tokens <= 0) return { error: 'campaigns.form.positiveInteger' }
    if (campaign.budget.max_total_tokens == null) return { error: 'campaigns.extend.nothing' }
    if (tokens <= campaign.budget.max_total_tokens) return { error: 'campaigns.error.invalidBudget' }
    input.max_total_tokens = tokens
  }
  if (!input.deadline_at && input.max_total_tokens === undefined) {
    if (campaign.status === 'deadline_reached') return { error: 'campaigns.extend.needDeadline' }
    if (campaign.status === 'budget_exhausted') return { error: 'campaigns.extend.needBudget' }
    return { error: 'campaigns.extend.nothing' }
  }
  // What ended the campaign must be cleared, or the server refuses.
  const deadlinePassed = campaign.deadline_at != null && new Date(campaign.deadline_at).getTime() <= now
  if (campaign.status === 'deadline_reached' && deadlinePassed && !input.deadline_at) {
    return { error: 'campaigns.extend.needDeadline' }
  }
  if (campaign.status === 'budget_exhausted' && input.max_total_tokens === undefined) {
    return { error: 'campaigns.extend.needBudget' }
  }
  return { input }
}

function ExtendForm({ campaign, onExtend, onCancel }: {
  campaign: Campaign
  onExtend: (input: CampaignExtendInput) => Promise<void>
  onCancel: () => void
}) {
  const { t, formatNumber } = useLocale()
  const initialDeadline = toLocalInput(campaign.deadline_at)
  // #963 — a goal without a token budget extends by its deadline only.
  const hasBudget = campaign.budget.max_total_tokens != null
  const initialBudget = hasBudget ? String(campaign.budget.max_total_tokens) : ''
  const [deadline, setDeadline] = useState(initialDeadline)
  const [budget, setBudget] = useState(initialBudget)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const base = `campaign-extend-${campaign.id}`

  const currentBudget = hasBudget ? formatNumber(campaign.budget.max_total_tokens!) : ''

  const submit = async () => {
    const result = validateExtend(campaign, deadline, budget, initialDeadline, initialBudget)
    if ('error' in result) {
      setError(t(result.error, { current: currentBudget }))
      return
    }
    setBusy(true)
    setError(null)
    try { await onExtend(result.input) }
    catch (e) { setError(campaignErrorMessage(t, e, 'change', { current: currentBudget })) }
    finally { setBusy(false) }
  }

  return (
    <form
      className="flex flex-col gap-3 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
      onSubmit={event => { event.preventDefault(); void submit() }}
      noValidate
    >
      <p className="text-caption font-medium text-[var(--color-foreground-muted)]">{t(hasBudget ? 'campaigns.extend.hint' : 'campaigns.extend.hintNoBudget')}</p>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${base}-deadline`} className="text-caption font-medium">{t('campaigns.extend.deadline')}</label>
        <Input id={`${base}-deadline`} type="datetime-local" value={deadline} onChange={e => setDeadline(e.target.value)} />
      </div>
      {hasBudget && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${base}-budget`} className="text-caption font-medium">{t('campaigns.extend.budget')}</label>
          <Input id={`${base}-budget`} inputMode="numeric" value={budget} onChange={e => setBudget(e.target.value)} />
        </div>
      )}
      {error && <p role="alert" className="text-caption font-medium text-[var(--color-danger)]">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={busy}>{t('common.cancel')}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t('campaigns.extend.submit')}</Button>
      </div>
    </form>
  )
}

/** #969 — the lead's advice, so a person does not confirm against it unknowingly. */
function ConfirmAdvice({ advice }: { advice: CampaignConfirmAdvice }) {
  const { t } = useLocale()
  const hold = advice.advice === 'hold'
  const Icon = hold ? AlertTriangle : CheckCircle2
  return (
    <div
      data-testid="campaign-confirm-advice"
      data-advice={advice.advice}
      className="flex min-w-0 gap-2 rounded-[var(--radius-sm)] bg-[var(--color-surface-alt)] px-2 py-1.5"
    >
      <Icon
        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${hold ? 'text-[var(--color-warning)]' : 'text-[var(--color-success)]'}`}
        aria-hidden
      />
      <div className="min-w-0 text-caption font-medium">
        <p className="font-medium text-[var(--color-foreground)]">
          {t(hold ? 'campaigns.advice.hold' : 'campaigns.advice.confirm')}
        </p>
        <p className="text-[var(--color-foreground-muted)] [overflow-wrap:anywhere]">{advice.reason}</p>
      </div>
    </div>
  )
}

interface GoalDetailProps {
  group: GoalGroup
  participants: Record<string, Participant>
  api: RoomWorkValue['goals']
  onOpen: (item: WorkItem) => void
  onBack: () => void
  onClose: () => void
}

/**
 * One goal (#930 §3.9): its score, the tasks working on it, and what each
 * attempt gained. Changes are offered to its owner and admins only.
 */
export default function GoalDetail({ group: { campaign, tasks }, participants, api, onOpen, onBack, onClose }: GoalDetailProps) {
  const { t, score, timeLeft, date, formatNumber } = useCampaignFormat()
  const { confirm, notify } = useFeedback()
  const { user } = useAuth()
  const standing = useGoalScore()(campaign)
  const [busy, setBusy] = useState(false)
  const [extending, setExtending] = useState(false)
  // "time left" is relative to now: re-render once a minute.
  useNow(60_000)
  const now = Date.now()
  const canManage = canManageGoal(campaign, user)
  const allowed = campaignActions(campaign.status)
  const attempts = api.attempts[campaign.id] ?? []
  const best = campaign.final ?? campaign.best
  const percent = campaign.usable_tokens == null
    ? null  // #963 — no token budget: show the tokens used only
    : campaign.usable_tokens > 0
      ? Math.min(100, Math.round((campaign.tokens_used / campaign.usable_tokens) * 100))
      : 0
  const ended = !allowed.stop

  const run = async (action: CampaignAction) => {
    if (busy) return
    if (action === 'stop') {
      const ok = await confirm({
        title: t('campaigns.stopTitle'),
        description: t('campaigns.stopConfirm', { name: campaign.title }),
        confirmLabel: t('campaigns.action.stop'),
        destructive: true,
      })
      if (!ok) return
    }
    setBusy(true)
    try { await api.act(campaign.id, action) }
    catch (e) { notify({ message: campaignErrorMessage(t, e, 'change'), tone: 'error' }) }
    finally { setBusy(false) }
  }

  const criterion = campaign.mode === 'target' && campaign.metric.target != null
    ? t(campaign.metric.direction === 'minimize' ? 'campaigns.score.targetLower' : 'campaigns.score.targetHigher', { target: score(campaign.metric.target) })
    : campaign.deadline_at
      ? t('campaigns.score.optimizeUntil', { date: date(campaign.deadline_at) })
      : null
  const unverified = campaign.trusted_eval === 'external' && best && !best.verified

  return (
    <>
      <WorkPanelHeader
        onBack={onBack}
        onClose={onClose}
        actions={canManage && <>
          {allowed.pause && <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run('pause')} aria-label={t('campaigns.action.pause')} title={t('campaigns.action.pause')} className="text-[var(--color-foreground-muted)]"><Pause /></Button>}
          {allowed.resume && <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run('resume')} aria-label={t('campaigns.action.resume')} title={t('campaigns.action.resume')} className="text-[var(--color-brand-text)]"><Play /></Button>}
          {allowed.stop && <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run('stop')} aria-label={t('campaigns.action.stop')} title={t('campaigns.action.stop')} className="text-[var(--color-foreground-muted)] hover:text-[var(--color-danger)]"><Square /></Button>}
        </>}
      >
        <Target aria-hidden="true" className="size-4 shrink-0 text-[var(--color-foreground-muted)]" />
        <span className="truncate">{t('roomWork.goal')}</span>
        <CampaignStatusBadge status={campaign.status} />
      </WorkPanelHeader>
      <article data-testid={`campaign-card-${campaign.id}`} aria-label={campaign.title} className="grid min-w-0 gap-4 p-3 text-caption">
        <div className="grid min-w-0 gap-1 px-2">
          <p className="font-semibold [overflow-wrap:anywhere]">{campaign.title}</p>
          <p data-testid="campaign-score" className="min-w-0 text-[var(--color-foreground-muted)] [overflow-wrap:anywhere]">
            {standing && best && <span className="mr-1.5 text-body font-semibold tabular-nums text-[var(--color-foreground)]">{standing}</span>}
            {campaign.metric.name}
            {!best && <> · {t('campaigns.score.none')}</>}
            {unverified && <> {t('campaigns.score.unverified')}</>}
            {criterion && <> · {criterion}</>}
          </p>
          <p data-testid="campaign-budget" className="text-[var(--color-foreground-muted)]">
            {percent == null
              ? t('campaigns.budget.tokensUsed', { count: formatNumber(campaign.tokens_used) })
              : t('campaigns.budget.used', { percent })}
            {campaign.deadline_at && !ended && <> · {timeLeft(campaign.deadline_at, now)}</>}
          </p>
          {campaign.status_detail && (
            <p className="text-[var(--color-foreground-muted)] [overflow-wrap:anywhere]">{campaignStatusDetail(t, campaign.status_detail)}</p>
          )}
        </div>

        {allowed.decide && (
          <div className="grid min-w-0 gap-2 px-2">
            <p>{t('campaigns.confirmPrompt')}</p>
            {campaign.confirm_advice && <ConfirmAdvice advice={campaign.confirm_advice} />}
            {canManage && <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => void run('confirm')}>{t('campaigns.action.confirm')}</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('reject')}>{t('campaigns.action.reject')}</Button>
            </div>}
          </div>
        )}
        {canManage && allowed.extend && (extending
          ? <ExtendForm campaign={campaign} onCancel={() => setExtending(false)} onExtend={async input => { await api.extend(campaign.id, input); setExtending(false) }} />
          : <div className="px-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => setExtending(true)}>{t('campaigns.action.extend')}</Button></div>)}

        {tasks.length > 0 && (
          <section className="min-w-0">
            <h3 className="px-2 pb-1 text-caption font-semibold">{t('chat.tasks')}</h3>
            {tasks.map(task => <TaskRow key={task.id} task={task} participants={participants} now={now} onOpen={onOpen} />)}
          </section>
        )}
        <section className="min-w-0 px-2">
          <h3 className="pb-1 text-caption font-semibold">{t('campaigns.attempts.summary')}</h3>
          {attempts.length === 0
            ? <p className="text-[var(--color-foreground-muted)]">{t('campaigns.attempts.empty')}</p>
            : <ul className="divide-y divide-[var(--color-border)]">{attempts.map(a => <AttemptRow key={a.id} attempt={a} />)}</ul>}
        </section>
      </article>
    </>
  )
}
