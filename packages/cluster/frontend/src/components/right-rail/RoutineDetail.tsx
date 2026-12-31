import { useState } from 'react'
import { Pause, Play, Repeat, Trash2, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import MarkdownContent from '@/components/MarkdownContent'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import type { UseRoomTasksValue } from '@/hooks/useRoomTasks'
import type { RoomWorkValue } from '@/hooks/useRoomWork'
import { useLocale } from '@/i18n/LocaleProvider'
import { useNow } from '@/lib/elapsed'
import type { Goal } from '@/lib/goals'
import type { Participant } from '@/lib/participants'
import { taskAgents, type RoutineRow, type WorkItem } from '@/lib/roomWork'
import { cronText } from '@/lib/schedule'
import { formatStamp } from '@/lib/taskTime'
import WorkPanelHeader from './WorkPanelHeader'
import WorkRow, { AssigneeMark, TaskStatusIcon } from './WorkRow'

interface RoutineDetailProps {
  row: RoutineRow
  /** This routine's runs, with the quiet ones the room's list leaves out. */
  runs: Pick<UseRoomTasksValue, 'tasks' | 'loading' | 'error'>
  participants: Record<string, Participant>
  api: RoomWorkValue['routines']
  onOpen: (item: WorkItem) => void
  onBack: () => void
  onClose: () => void
}

/** One routine: when it runs, who runs it, and how its runs went. */
export default function RoutineDetail({ row: { routine }, runs, participants, api, onOpen, onBack, onClose }: RoutineDetailProps) {
  const { t, formatDate } = useLocale()
  const { confirm, notify } = useFeedback()
  const [busy, setBusy] = useState(false)
  useNow(60_000)
  const now = Date.now()
  const agent = taskAgents(participants).find(p => p.agent_id === routine.assignee_agent_id)
  // An agent that has left the room is still named, by the start of its id.
  const agentName = agent?.display_name ?? `${t('goals.agent')} ${routine.assignee_agent_id.slice(0, 6)}`
  const active = routine.status === 'active'
  const overdue = routine.next_run_at ? Date.parse(routine.next_run_at) < now : false

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await action() }
    catch (error) { notify({ message: error instanceof Error ? error.message : t('common.error'), tone: 'error' }) }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (await confirm({ title: t('goals.deleteTitle'), description: t('goals.deleteConfirm', { name: routine.title }), confirmLabel: t('goals.deleteTitle'), destructive: true })) await api.remove(routine.id)
  }

  return (
    <>
      <WorkPanelHeader
        onBack={onBack}
        onClose={onClose}
        actions={<>
          <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run(() => api.runNow(routine.id))} aria-label={t('goals.runNow', { name: routine.title })} title={t('goals.runNow', { name: routine.title })} className="text-[var(--color-brand-text)]"><Zap /></Button>
          {active
            ? <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run(() => api.pause(routine.id))} aria-label={t('goals.pause', { name: routine.title })} title={t('goals.pause', { name: routine.title })} className="text-[var(--color-foreground-muted)]"><Pause /></Button>
            : <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run(() => api.resume(routine.id))} aria-label={t('goals.resume', { name: routine.title })} title={t('goals.resume', { name: routine.title })} className="text-[var(--color-brand-text)]"><Play /></Button>}
          <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run(remove)} aria-label={t('goals.delete', { name: routine.title })} title={t('goals.delete', { name: routine.title })} className="text-[var(--color-foreground-muted)] hover:text-[var(--color-danger)]"><Trash2 /></Button>
        </>}
      >
        <Repeat aria-hidden="true" className="size-4 shrink-0 text-[var(--color-foreground-muted)]" />
        <span className="truncate">{t('roomWork.routine')}</span>
        {!active && <span data-testid="room-work-routine-status" className="truncate font-normal text-[var(--color-foreground-muted)]">· {statusLabel(t, routine.status)}</span>}
      </WorkPanelHeader>
      <div data-testid={`room-work-routine-${routine.id}`} className="grid min-w-0 gap-4 p-3 text-caption">
        <div className="grid min-w-0 gap-1 px-2">
          <p className="font-semibold [overflow-wrap:anywhere]">{routine.title}</p>
          <p className="text-[var(--color-foreground-muted)] [overflow-wrap:anywhere]">
            {routine.trigger_type === 'cron' ? cronText(t, routine.trigger_config) : t(routine.trigger_type === 'interval' ? 'goals.interval' : 'goals.manual')}
            {active && routine.next_run_at && <> · {overdue ? t('goals.overdue') : t('goals.next', { time: formatStamp(formatDate, routine.next_run_at, now) })}</>}
          </p>
          <p className="flex min-w-0 items-center gap-2" data-testid={`right-rail-goal-assignee-${routine.id}`}>
            <AssigneeMark participant={agent} name={agentName} /><span className="truncate">{agentName}</span>
          </p>
          {routine.consecutive_failures > 0 && <p className="text-[var(--color-danger)]">{t('goals.failCount', { count: routine.consecutive_failures })}</p>}
        </div>
        {routine.spec.trim() && (
          <section className="min-w-0 px-2 [overflow-wrap:anywhere]"><h3 className="mb-1 text-caption font-semibold">{t('goals.instructions')}</h3><MarkdownContent content={routine.spec} /></section>
        )}
        <section className="min-w-0">
          <h3 className="px-2 pb-1 text-caption font-semibold">{t('roomWork.runs')}</h3>
          {runs.error && <p role="alert" className="px-2 text-[var(--color-danger)]">{runs.error}</p>}
          {runs.tasks.length === 0
            ? !runs.error && <p className="px-2 text-[var(--color-foreground-muted)]">{t(runs.loading ? 'common.loading' : 'roomWork.noRuns')}</p>
            : [...runs.tasks].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(task => (
              <WorkRow
                key={task.id}
                item={{ kind: 'task', id: task.id }}
                icon={<TaskStatusIcon task={task} />}
                title={formatStamp(formatDate, task.started_at ?? task.created_at, now)}
                onOpen={onOpen}
                testId={`right-rail-task-open-${task.id}`}
              />
            ))}
        </section>
      </div>
    </>
  )
}

function statusLabel(t: ReturnType<typeof useLocale>['t'], status: Goal['status']): string {
  switch (status) {
    case 'active': return t('goals.statusActive')
    case 'paused': return t('goals.statusPaused')
    case 'completed': return t('goals.statusCompleted')
    case 'failed': return t('goals.statusFailed')
    case 'abandoned': return t('goals.statusAbandoned')
  }
}
