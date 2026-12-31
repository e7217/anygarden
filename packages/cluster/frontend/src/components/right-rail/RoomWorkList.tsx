import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Loader2, Pause, Repeat, Target, Wand2, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import ExecutionApprovalsSection, { ExecutionApprovalsHistory } from '@/components/right-rail/ExecutionApprovalsSection'
import ExecutionRequestsSection, { ExecutionRequestsHistory } from '@/components/right-rail/ExecutionRequestsSection'
import ProjectExecutionsSection from '@/components/right-rail/ProjectExecutionsSection'
import type { Task } from '@/hooks/useRoomTasks'
import type { RoomWorkValue } from '@/hooks/useRoomWork'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MessageKey } from '@/i18n/messages'
import type { Campaign } from '@/lib/campaigns'
import { useNow } from '@/lib/elapsed'
import type { Participant } from '@/lib/participants'
import { isTaskReadOnly, taskAgents, type GoalGroup, type RoutineRow, type WorkItem } from '@/lib/roomWork'
import { autoRouteUnassigned } from '@/lib/routing'
import { formatNext } from '@/lib/taskTime'
import WorkRow, { AssigneeMark, TaskRow } from './WorkRow'
import { STATUS_ICON, statusIconColor } from './taskStatusIcon'

interface RoomWorkListProps {
  roomId: string
  participants: Record<string, Participant>
  work: RoomWorkValue
  /** Whether the add row was asked for; an empty list shows it anyway. */
  adding: boolean
  onAddingChange: (adding: boolean) => void
  onOpen: (item: WorkItem) => void
  onNavigate?: () => void
}

const META = 'shrink-0 text-badge font-normal tabular-nums text-[var(--color-foreground-muted)]'

/**
 * The room's work as one list: what waits for a person, goals with their
 * tasks, other tasks, then routines below a divider (ROOM-20).
 */
export default function RoomWorkList({ roomId, participants, work, adding, onAddingChange, onOpen, onNavigate }: RoomWorkListProps) {
  const { t } = useLocale()
  // Row times are minute-grained: a minute tick re-renders, and each
  // render reads the clock so freshly loaded rows are not behind.
  useNow(60_000)
  const now = Date.now()
  const { list, tasks: api, routines, goals, requests, approvals } = work
  const agents = taskAgents(participants)
  const byAgent = (agentId: string | null | undefined) => agents.find(p => p.agent_id === agentId)

  const openTasks = [...list.goals.flatMap(goal => goal.tasks), ...list.tasks]
  const unassigned = openTasks.filter(task => task.room_id === roomId && !task.execution_id && !task.assignee_participant_id).length
  const error = api.error ?? goals.error ?? routines.error
  const loading = api.loading && api.tasks.length === 0
  const empty = !loading && !error && openTasks.length === 0 && list.goals.length === 0 && list.routines.length === 0
    && list.recentDone.length === 0 && list.history.length === 0
  const hasPast = list.recentDone.length > 0 || list.history.length > 0 || list.endedGoals.length > 0
    || requests.requests.length > 0 || approvals.approvals.length > 0

  const taskRow = (task: Task, nested = false) => {
    const canAssign = !task.assignee_participant_id && !task.assignee_display_name && !isTaskReadOnly(task, roomId) && task.status !== 'done' && agents.length > 0
    return (
      <div key={task.id} data-testid={`right-rail-task-row-${task.id}`} className="flex min-w-0 items-center">
        <div className="min-w-0 flex-1">
          <TaskRow task={task} participants={participants} now={now} nested={nested} onOpen={onOpen} mark={canAssign ? null : undefined} />
        </div>
        {canAssign && (
          // Nobody has it yet: the mark itself is the picker, one step to hand it over.
          <span className="relative mr-[calc(1.125rem-var(--control-icon-size)/2)] grid size-[var(--control-icon-size)] shrink-0 place-items-center rounded-[var(--radius-sm)] hover:bg-[var(--color-surface-hover)] focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-[var(--color-brand-focus)]">
            <AssigneeMark />
            <select
              value=""
              onChange={event => void assign(task, event.target.value)}
              aria-label={t('tasks.reassign', { name: task.title })}
              title={t('tasks.pickAssignee')}
              data-testid={`right-rail-task-assignee-${task.id}`}
              className="absolute inset-0 cursor-pointer opacity-0"
            >
              <option value="">{t('tasks.unassigned')}</option>
              {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
            </select>
          </span>
        )}
      </div>
    )
  }

  const assign = async (task: Task, participantId: string) => {
    if (!participantId) return
    if (task.status === 'todo') await api.update(task.id, { assignee_participant_id: participantId })
    else await api.requeue(task.id, { reason: t('tasks.reassignedReason'), assignee_participant_id: participantId })
  }

  return (
    <div className="flex min-w-0 flex-col pb-2">
      {(adding || empty) && <AddTask api={api} assigneeId={agents.length === 1 ? agents[0].id : null} autoFocus={adding} onUse={() => onAddingChange(true)} onClose={() => onAddingChange(false)} />}
      <ExecutionRequestsSection data={requests} onNavigate={onNavigate} />
      <ExecutionApprovalsSection data={approvals} onNavigate={onNavigate} />
      <ProjectExecutionsSection roomId={roomId} onNavigate={onNavigate} />
      {error && <p role="alert" className="px-3 py-2 text-caption text-[var(--color-danger)]">{error.match(/HTTP (\d+)/) ? t('tasks.requestFailed', { status: error.match(/HTTP (\d+)/)?.[1] ?? '' }) : error}</p>}
      {loading && <p className="px-3 py-2 text-caption text-[var(--color-foreground-muted)]">{t('common.loading')}</p>}
      <div data-testid="room-work-open" className="min-w-0 px-1 pt-1">
        {list.goals.map(group => (
          <div key={group.campaign.id}>
            <GoalRow group={group} onOpen={onOpen} />
            {group.tasks.map(task => taskRow(task, true))}
          </div>
        ))}
        {list.tasks.map(task => taskRow(task))}
        <AutoRoute roomId={roomId} count={unassigned} participants={participants} onDone={api.refresh} />
      </div>
      {list.routines.length > 0 && (
        <div data-testid="room-work-routines" className="mx-1 mt-1 min-w-0 border-t border-[var(--color-border)] pt-1">
          {list.routines.map(row => <RoutineListRow key={row.routine.id} row={row} agent={byAgent(row.routine.assignee_agent_id)} now={now} onOpen={onOpen} />)}
        </div>
      )}
      {hasPast && (
        <div className="mx-1 mt-1 min-w-0 border-t border-[var(--color-border)] pt-1">
          {list.recentDone.length > 0 && <div data-testid="right-rail-recent-results">{list.recentDone.map(task => taskRow(task))}</div>}
          {list.history.length > 0 && (
            <details data-testid="right-rail-task-history" className="min-w-0">
              <summary className="min-h-[var(--control-sm-height)] cursor-pointer content-center px-2 text-caption text-[var(--color-foreground-muted)]">{t('contextRail.history')} ({list.history.length})</summary>
              {list.history.map(task => taskRow(task))}
            </details>
          )}
          {list.endedGoals.length > 0 && (
            <details data-testid="room-work-ended-goals" className="min-w-0">
              <summary className="min-h-[var(--control-sm-height)] cursor-pointer content-center px-2 text-caption text-[var(--color-foreground-muted)]">{t('roomWork.endedGoals')} ({list.endedGoals.length})</summary>
              {list.endedGoals.map(campaign => <GoalRow key={campaign.id} group={{ campaign, tasks: [] }} onOpen={onOpen} />)}
            </details>
          )}
          <ExecutionRequestsHistory data={requests} onNavigate={onNavigate} />
          <ExecutionApprovalsHistory data={approvals} onNavigate={onNavigate} />
        </div>
      )}
    </div>
  )
}

/**
 * One line, one field. Stays open so several tasks can be typed in a row.
 * The one an empty list offers becomes asked-for once used; a reload or a
 * failed request would otherwise take it away with the text in it.
 */
function AddTask({ api, assigneeId, autoFocus, onUse, onClose }: { api: RoomWorkValue['tasks']; assigneeId: string | null; autoFocus: boolean; onUse: () => void; onClose: () => void }) {
  const { t } = useLocale()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (autoFocus) input.current?.focus() }, [autoFocus])
  const submit = async () => {
    if (!title.trim() || busy) return
    setBusy(true)
    try {
      if (await api.create({ title: title.trim(), assignee_participant_id: assigneeId })) setTitle('')
    } finally {
      setBusy(false)
      input.current?.focus()
    }
  }
  return (
    <form
      data-testid="room-work-add"
      className="flex min-w-0 items-center gap-1 px-3 pt-2"
      onSubmit={event => { event.preventDefault(); void submit() }}
      onKeyDown={event => { if (event.key === 'Escape' && autoFocus) { event.stopPropagation(); onClose() } }}
    >
      <Input ref={input} value={title} onFocus={onUse} onChange={event => setTitle(event.target.value)} maxLength={500} placeholder={t('tasks.addPlaceholder')} aria-label={t('tasks.addPlaceholder')} className="min-w-0 flex-1" />
      <Button type="submit" variant="ghost" size="icon" disabled={busy || !title.trim()} aria-label={t('tasks.create')} title={t('tasks.create')} className="text-[var(--color-brand-text)] hover:bg-[var(--color-brand)] hover:text-[var(--color-on-brand)] focus-visible:bg-[var(--color-brand)] focus-visible:text-[var(--color-on-brand)]">
        {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <ArrowUp />}
      </Button>
    </form>
  )
}

/**
 * Hands every unassigned task to an agent (#313). Starts work, so it is named.
 * Stays mounted without the button: the last tasks leaving is the result to tell.
 */
function AutoRoute({ roomId, count, participants, onDone }: { roomId: string; count: number; participants: Record<string, Participant>; onDone: () => Promise<void> }) {
  const { t } = useLocale()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(null), 4000)
    return () => window.clearTimeout(timer)
  }, [message])
  const run = async () => {
    setBusy(true)
    try {
      const { routed, skipped } = await autoRouteUnassigned(roomId)
      const names: Record<string, number> = {}
      for (const item of routed) {
        const name = Object.values(participants).find(p => p.agent_id === item.assignee_agent_id)?.display_name ?? item.assignee_agent_id.slice(0, 6)
        names[name] = (names[name] ?? 0) + 1
      }
      const suffix = skipped.length > 0 ? ` (${t('tasks.skipped', { count: skipped.length })})` : ''
      setMessage(routed.length > 0
        ? t('tasks.routed', { names: Object.entries(names).map(([name, n]) => `${n} → ${name}`).join(', '), suffix })
        : skipped.length > 0 ? t('tasks.skipped', { count: skipped.length }) : t('tasks.noRoute'))
      await onDone()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('tasks.routeFailed'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {count > 1 && <Button variant="ghost" size="sm" onClick={() => void run()} disabled={busy} data-testid="right-rail-auto-route-button" className="w-full justify-start px-2 font-normal text-[var(--color-brand-text)]">
        {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Wand2 />}
        <span className="truncate">{t('roomWork.autoRoute', { count })}</span>
      </Button>}
      {message && <p role="status" data-testid="right-rail-route-toast" className="break-words px-2 pb-1 text-badge text-[var(--color-foreground-muted)]">{message}</p>}
    </>
  )
}

/** "92 / 95": where the goal stands against what it is after. */
export function useGoalScore() {
  const { formatNumber } = useLocale()
  return (campaign: Campaign): string | null => {
    const best = campaign.final ?? campaign.best
    const value = best ? best.trusted_score ?? best.dev_score : null
    const target = campaign.mode === 'target' ? campaign.metric.target : null
    const format = (n: number) => formatNumber(n, { maximumFractionDigits: 4 })
    if (value == null) return target == null ? null : `— / ${format(target)}`
    return target == null ? format(value) : `${format(value)} / ${format(target)}`
  }
}

function GoalRow({ group: { campaign }, onOpen }: { group: GoalGroup; onOpen: (item: WorkItem) => void }) {
  const { t } = useLocale()
  const score = useGoalScore()(campaign)
  const running = campaign.status === 'active'
  const ended = !['active', 'paused', 'blocked', 'plateau', 'awaiting_confirmation'].includes(campaign.status)
  return (
    <WorkRow
      item={{ kind: 'goal', id: campaign.id }}
      icon={<Target role="img" aria-label={t('roomWork.goal')} className="text-[var(--color-foreground-muted)]" />}
      title={campaign.title}
      // A goal that runs shows its score; one that stopped says why.
      meta={<span className={running || ended ? META : 'shrink-0 text-badge font-medium text-[var(--color-warning)]'}>
        {running && score ? score : t(`campaigns.status.${campaign.status}` as MessageKey)}
      </span>}
      muted={ended}
      onOpen={onOpen}
      testId={`room-work-goal-${campaign.id}`}
    />
  )
}

function RoutineListRow({ row: { routine, lastRun }, agent, now, onOpen }: { row: RoutineRow; agent?: Participant; now: number; onOpen: (item: WorkItem) => void }) {
  const { t, formatDate } = useLocale()
  const running = lastRun?.status === 'in_progress'
  // Quiet successes are not in the room's list, so only the counter knows
  // whether the newest run failed.
  const failed = !running && routine.consecutive_failures > 0
  const paused = routine.status !== 'active'
  const Running = STATUS_ICON.in_progress
  const overdue = Boolean(!paused && routine.next_run_at && Date.parse(routine.next_run_at) < now)
  const next = !paused && !overdue && routine.next_run_at ? formatNext(formatDate, routine.next_run_at, now) : null
  return (
    <WorkRow
      item={{ kind: 'routine', id: routine.id }}
      icon={<Repeat role="img" aria-label={t('roomWork.routine')} className="text-[var(--color-foreground-muted)]" />}
      title={routine.title}
      meta={<>
        {running && <Running role="img" aria-label={t('roomWork.running')} className={`size-4 shrink-0 ${statusIconColor('in_progress')}`} />}
        {failed && <XCircle role="img" aria-label={t('roomWork.lastRunFailed')} className="size-4 shrink-0 text-[var(--color-danger)]" />}
        {paused && <Pause role="img" aria-label={t('goals.statusPaused')} className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" />}
        {overdue && <span className={META}>{t('goals.overdue')}</span>}
        {next && <span className={META}><span aria-hidden="true">{next}</span><span className="sr-only">{t('roomWork.nextRun', { time: next })}</span></span>}
      </>}
      mark={<AssigneeMark participant={agent} name={agent ? undefined : routine.assignee_agent_id.slice(0, 6)} />}
      muted={paused}
      onOpen={onOpen}
      testId={`right-rail-goal-row-${routine.id}`}
    />
  )
}
