import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Play, RotateCcw, RotateCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import MarkdownContent from '@/components/MarkdownContent'
import { DispositionNotice } from '@/components/ExecutionState'
import TaskRecoveryState, { FAILED_ATTEMPT_OUTCOMES, attemptOutcomeKey, hasTaskRecovery } from '@/components/TaskRecoveryState'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import type { Task } from '@/hooks/useRoomTasks'
import type { RoomWorkValue } from '@/hooks/useRoomWork'
import { isTaskReadOnly, taskAgents } from '@/lib/roomWork'
import { taskPresentation } from '@/lib/taskPresentation'
import { formatElapsed, useNow } from '@/lib/elapsed'
import { formatRunning, formatStamp, msSince } from '@/lib/taskTime'
import type { Participant } from '@/lib/participants'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MessageKey } from '@/i18n/messages'
import { AssigneeMark } from './WorkRow'
import WorkPanelHeader from './WorkPanelHeader'
import { STATUS_ICON, statusIconColor } from './taskStatusIcon'

type Translate = ReturnType<typeof useLocale>['t']

interface TaskDetailProps {
  task: Task
  roomId: string
  participants: Record<string, Participant>
  api: RoomWorkValue['tasks']
  /** Off for a routine's runs: its history keeps them all. */
  canDelete?: boolean
  onBack: () => void
  onClose: () => void
  onNavigate?: () => void
}

/**
 * One task in the room's right-hand slot: its state, the fields people can
 * change, and how it went. Changes save as they are made, so there is no
 * save step to forget.
 */
export default function TaskDetail({ task, roomId, participants, api, canDelete = true, onBack, onClose, onNavigate }: TaskDetailProps) {
  const { t } = useLocale()
  const { confirm } = useFeedback()
  const [busy, setBusy] = useState(false)
  useNow(60_000)
  const now = Date.now()
  const readOnly = isTaskReadOnly(task, roomId)
  const agents = taskAgents(participants)
  const presentation = taskPresentation(task)
  const statusText = presentation.label ? t(presentation.label) : presentation.status
  const Icon = STATUS_ICON[presentation.status] ?? STATUS_ICON.todo
  const assignee = task.assignee_participant_id ? participants[task.assignee_participant_id] : undefined
  const assigneeName = assignee?.display_name ?? task.assignee_display_name
  const running = task.status === 'in_progress' ? msSince(task.started_at, now) : null
  const took = task.status === 'done' && task.started_at && task.finished_at
    ? Date.parse(task.finished_at) - Date.parse(task.started_at) : NaN
  const duration = running !== null
    ? formatRunning(t, running)
    : Number.isFinite(took) && took >= 0 ? t('tasks.took', { time: formatElapsed(t, took) }) : null

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await action() } finally { setBusy(false) }
  }
  const requeue = (reason: string, participantId: string | null) => api.requeue(task.id, { reason, assignee_participant_id: participantId })
  const reassign = (participantId: string | null) => task.status === 'todo'
    ? api.update(task.id, { assignee_participant_id: participantId })
    : requeue(t('tasks.reassignedReason'), participantId)
  const remove = async () => {
    if (await confirm({ title: t('tasks.deleteTitle'), description: t('tasks.deleteConfirm', { name: task.title }), confirmLabel: t('tasks.deleteTitle'), destructive: true })) await api.remove(task.id)
  }

  // Requeueing hands the task to its agent again, so for work that stopped
  // it is a retry; finished work goes back to being open.
  const stopped = task.status === 'blocked' || task.status === 'failed'
  const step = task.status === 'todo'
    ? { label: t('tasks.start'), icon: <Play />, action: () => api.claim(task.id) }
    : task.status === 'in_progress'
      ? { label: t('tasks.markDone'), icon: <Check />, action: () => api.update(task.id, { status: 'done' }) }
      : { label: stopped && task.assignee_participant_id ? t('common.retry') : t('tasks.backToTodo'), icon: stopped ? <RotateCw /> : <RotateCcw />, action: () => requeue(t('tasks.requeuedReason'), task.assignee_participant_id) }

  return (
    <>
      <WorkPanelHeader
        onBack={onBack}
        onClose={onClose}
        actions={!readOnly && <>
          <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run(step.action)} aria-label={step.label} title={step.label} data-testid="room-work-task-step" className="text-[var(--color-brand-text)]">{step.icon}</Button>
          {!task.source_message_id && canDelete && (
            <Button variant="ghost" size="icon" disabled={busy} onClick={() => void run(remove)} aria-label={t('tasks.deleteTitle')} title={t('tasks.deleteTitle')} data-testid="room-work-task-delete" className="text-[var(--color-foreground-muted)] hover:text-[var(--color-danger)]"><Trash2 /></Button>
          )}
        </>}
      >
        <Icon aria-hidden="true" className={`size-4 shrink-0 ${statusIconColor(presentation.status)}`} />
        <span data-testid={`right-rail-task-status-${task.id}`} className="truncate">{statusText}</span>
        {duration && <span className="truncate font-normal text-[var(--color-foreground-muted)]">· {duration}</span>}
      </WorkPanelHeader>
      <div data-testid={`right-rail-task-detail-${task.id}`} className="grid min-w-0 gap-4 p-3">
        <div className="grid min-w-0 gap-1">
          {readOnly
            ? <p className="px-2 py-1 text-caption font-semibold [overflow-wrap:anywhere]">{task.title}</p>
            : <TitleField key={task.id} title={task.title} onSave={title => api.update(task.id, { title })} t={t} />}
          <div className="flex min-w-0 items-center gap-2 pl-2">
            <AssigneeMark participant={assignee} name={task.assignee_display_name} />
            {readOnly
              ? <span className="min-w-0 truncate text-caption text-[var(--color-foreground-muted)]">{assigneeName ?? t('tasks.unassigned')}</span>
              : (
                <Select
                  value={task.assignee_participant_id ?? ''}
                  disabled={busy}
                  onChange={event => void run(() => reassign(event.target.value || null))}
                  aria-label={t('tasks.assignee')}
                  data-testid="room-work-task-assignee"
                  className="h-[var(--control-sm-height)] min-w-0 flex-1 truncate px-2"
                >
                  <option value="">{t('tasks.unassigned')}</option>
                  {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
                </Select>
              )}
          </div>
        </div>
        {api.error && <p role="alert" className="px-2 text-caption text-[var(--color-danger)]">{t('tasks.requestFailed', { status: api.error.match(/HTTP (\d+)/)?.[1] ?? '500' })}</p>}
        <div className="min-w-0 px-2">
          <TaskStateDetails task={task} participants={participants} now={now} onNavigate={onNavigate} t={t} />
        </div>
      </div>
    </>
  )
}

/** The title reads as text and turns into a field when used. */
function TitleField({ title, onSave, t }: { title: string; onSave: (title: string) => Promise<void>; t: Translate }) {
  const [draft, setDraft] = useState(title)
  const [editing, setEditing] = useState(false)
  // Someone else's rename shows up unless this one is being typed.
  useEffect(() => { if (!editing) setDraft(title) }, [title, editing])
  const commit = () => {
    setEditing(false)
    const next = draft.replace(/\s+/g, ' ').trim()
    if (next && next !== title) void onSave(next)
    else setDraft(title)
  }
  return (
    <textarea
      value={draft}
      rows={Math.min(5, Math.max(1, Math.ceil(draft.length / 28)))}
      maxLength={500}
      aria-label={t('tasks.title')}
      data-testid="room-work-task-title"
      onFocus={() => setEditing(true)}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
        // The first Escape undoes the typing; the next one leaves the detail.
        if (event.key === 'Escape' && draft !== title) { event.stopPropagation(); setDraft(title) }
      }}
      className="w-full min-w-0 resize-none rounded-[var(--radius-sm)] border border-transparent bg-transparent px-2 py-1 text-caption font-semibold text-[var(--color-foreground)] [field-sizing:content] hover:border-[var(--color-border)] focus:border-[var(--color-brand)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
    />
  )
}

/** Codes the server stores as a task's error; anything else is the agent's own words. */
const ERROR_KEYS: Record<string, MessageKey> = {
  APPROVAL_REJECTED: 'taskRecovery.reason.APPROVAL_REJECTED',
  pickup_timeout: 'tasks.reasonNotStarted',
  execution_timeout: 'tasks.reasonNotFinished',
}

/** Run state, recovery, blockers and the task's evidence, read-only. */
function TaskStateDetails({ task, participants, now, onNavigate, t }: { task: Task; participants: Record<string, Participant>; now: number; onNavigate?: () => void; t: Translate }) {
  const { formatDate } = useLocale()
  const dependencies = task.dependency_results ?? []
  const schedule = task.schedule_context
  const originalRequest = task.execution_operating_room_id && task.execution_source_message_id
    ? `/rooms/${task.execution_operating_room_id}?message=${encodeURIComponent(task.execution_source_message_id)}` : null
  const showReason = (task.status === 'blocked' || task.status === 'failed') && task.error?.trim() && (
    (task.error === 'APPROVAL_REJECTED' && task.recovery?.reason_code !== 'APPROVAL_REJECTED') ||
    !(hasTaskRecovery(task.recovery) && task.recovery?.reason_code)
  )
  const statusLabel = (status: string) => {
    switch (status) {
      case 'todo': return t('tasks.todo')
      case 'in_progress': return t('tasks.inProgress')
      case 'done': return t('tasks.done')
      case 'blocked': return t('tasks.blocked')
      case 'failed': return t('tasks.failed')
      default: return status
    }
  }

  // Running work leads with its progress; finished work leads with what
  // it produced, then how it got there.
  const timeline = <TaskTimeline task={task} participants={participants} now={now} t={t} />
  const finished = task.status === 'done'

  return (
    <div data-testid={`right-rail-task-details-${task.id}`} className="grid min-w-0 gap-4 text-caption [overflow-wrap:anywhere]">
      {task.execution_id && (
        <div className="grid gap-2">
          <Link data-testid={`right-rail-task-room-${task.id}`} to={`/rooms/${task.room_id}`} onClick={onNavigate} className="inline-flex min-h-8 items-center text-[var(--color-brand-text)] underline">
            {task.room_name ?? t('tasks.openTaskRoom')}
          </Link>
          <DispositionNotice disposition={task.disposition} inputRevision={task.input_revision} operationAction={task.execution_operation_action} />
        </div>
      )}
      {showReason && (
        <p data-testid={`right-rail-task-reason-${task.id}`} className={task.status === 'failed' ? 'text-[var(--color-danger)]' : 'text-[var(--color-foreground-muted)]'}>
          <span className="font-medium">{t('tasks.reason')}: </span>
          {task.error && ERROR_KEYS[task.error] ? t(ERROR_KEYS[task.error]) : task.error}
        </p>
      )}
      {!finished && timeline}
      {hasTaskRecovery(task.recovery) && (
        <section className="grid gap-1">
          <h3 className="text-caption font-semibold">{t('contextRail.processingDetails')}</h3>
          <TaskRecoveryState recovery={task.recovery} taskId={task.id} inputRevision={task.input_revision} hideHistory />
        </section>
      )}
      {task.status === 'blocked' && (task.blocked_by?.length ?? 0) > 0 && (
        <section data-testid={`right-rail-task-blockers-${task.id}`} className="grid gap-1 text-[var(--color-foreground-muted)]">
          <h3 className="text-caption font-semibold text-[var(--color-foreground)]">{t('tasks.waitingForWork')}</h3>
          {task.blocked_by!.map(blocker => (
            <p key={blocker.task_id}>
              <Link to={`/rooms/${blocker.room_id}`} onClick={onNavigate} className="inline-flex min-h-8 items-center text-[var(--color-brand-text)] underline">{blocker.title}</Link> · {statusLabel(blocker.status)}
            </p>
          ))}
        </section>
      )}
      {task.execution_objective?.trim() && (
        <section><h3 className="mb-1 text-caption font-semibold">{t('tasks.originalRequest')}</h3><MarkdownContent content={task.execution_objective} /></section>
      )}
      {originalRequest && <Link data-testid={`right-rail-task-source-${task.id}`} to={originalRequest} onClick={onNavigate} className="inline-flex min-h-8 items-center text-[var(--color-brand-text)] underline">{t('tasks.openOriginalRequest')}</Link>}
      {task.parent_task_title && <p className="text-[var(--color-foreground-muted)]">{t('tasks.parentTask')}: {task.parent_task_title}</p>}
      {task.spec?.trim() && (
        <section><h3 className="mb-1 text-caption font-semibold">{t('tasks.instructions')}</h3><MarkdownContent content={task.spec} /></section>
      )}
      {task.result_markdown?.trim() && (
        <section>
          <h3 className="mb-1 text-caption font-semibold">{t('tasks.result')}</h3>
          {task.result_version != null && task.result_version > 0 && <p className="mb-1 text-badge text-[var(--color-foreground-muted)]">{t('tasks.resultVersion', { version: task.result_version })}</p>}
          <MarkdownContent content={task.result_markdown} />
        </section>
      )}
      {finished && timeline}
      {dependencies.length > 0 && (
        <section>
          <h3 className="mb-1 text-caption font-semibold">{t('tasks.sourceResults')}</h3>
          <div className="space-y-2">
            {dependencies.map(source => (
              <div key={source.task_id} className="min-w-0 border-l-2 border-[var(--color-border)] pl-2">
                <p className="font-medium">{source.title}</p>
                <p className="break-all text-badge text-[var(--color-foreground-muted)]">{t('tasks.sourceTask')}: <code>{source.task_id}</code></p>
                {source.room_id && <p className="break-all text-badge text-[var(--color-foreground-muted)]">{t('tasks.sourceRoom')}: <code>{source.room_id}</code></p>}
                {source.result_version != null && <p className="text-badge text-[var(--color-foreground-muted)]">{t('tasks.resultVersion', { version: source.result_version })}</p>}
                {source.result_sha256 && <p className="truncate font-mono text-badge text-[var(--color-foreground-muted)]" title={source.result_sha256}>SHA-256: {source.result_sha256.slice(0, 12)}…</p>}
                {source.result_markdown?.trim() && <div className="mt-1"><MarkdownContent content={source.result_markdown} /></div>}
              </div>
            ))}
          </div>
        </section>
      )}
      {schedule && (
        <section className="space-y-1 text-badge text-[var(--color-foreground-muted)]">
          <h3 className="text-caption font-semibold text-[var(--color-foreground)]">{t('tasks.schedule')}</h3>
          <p className="break-all">{t('tasks.goalSource')}: <code>{schedule.goal_id}</code></p>
          {schedule.scheduled_for && <p>{t('tasks.scheduledFor')}: <time dateTime={schedule.scheduled_for}>{formatDate(new Date(schedule.scheduled_for), { dateStyle: 'medium', timeStyle: 'short', timeZone: schedule.timezone })}</time></p>}
          <p>{t('tasks.timezone')}: <span>{schedule.timezone}</span></p>
          {schedule.overlap_policy === 'wait' && <p>{t('tasks.overlapWait')}</p>}
          {schedule.trigger_source === 'scheduler' && <p>{t('tasks.scheduledTrigger')}</p>}
          {schedule.trigger_source === 'manual' && <p>{t('tasks.manualTrigger')}</p>}
        </section>
      )}
    </div>
  )
}

type TimelineTone = 'neutral' | 'success' | 'warning' | 'danger'

interface TimelineEvent {
  key: string
  at: string | null
  label: string
  detail?: string
  tone: TimelineTone
  /** The task's present state, drawn as the open end of the line. */
  current?: boolean
}

const TONE_TEXT: Record<TimelineTone, string> = {
  neutral: 'text-[var(--color-foreground)]',
  success: 'text-[var(--color-success)]',
  warning: 'text-[var(--color-warning)]',
  danger: 'text-[var(--color-danger)]',
}

const validStamp = (iso: string | null | undefined): iso is string => Boolean(iso) && !Number.isNaN(Date.parse(iso!))

/**
 * Created → assigned → started (or each run attempt) → finished, from the
 * stamps the server keeps. A requeue clears start and finish, so the line
 * shows the latest pass through the task, not every pass.
 */
function TaskTimeline({ task, participants, now, t }: { task: Task; participants: Record<string, Participant>; now: number; t: Translate }) {
  const { formatDate } = useLocale()
  const creator = task.created_by
    ? Object.values(participants).find(p => p.user_id === task.created_by)?.display_name
    : undefined
  const assignee = task.assignee_participant_id ? participants[task.assignee_participant_id] : undefined
  const assigneeName = assignee?.display_name ?? task.assignee_display_name
  const attempts = task.recovery?.attempts ?? []

  const events: TimelineEvent[] = [{ key: 'created', at: task.created_at, label: t('tasks.event.created'), detail: creator, tone: 'neutral' }]
  if (validStamp(task.assigned_at) && assigneeName) {
    events.push({ key: 'assigned', at: task.assigned_at, label: t('tasks.event.assigned', { name: assigneeName }), tone: 'neutral' })
  }
  if (attempts.length > 0) {
    for (const attempt of attempts) {
      if (validStamp(attempt.started_at)) {
        events.push({ key: `attempt-${attempt.ordinal}-start`, at: attempt.started_at, label: t('tasks.event.attemptStarted', { count: attempt.ordinal }), tone: 'neutral' })
      }
      const outcome = attempt.outcome ?? attempt.state
      if (validStamp(attempt.finished_at)) {
        events.push({
          key: `attempt-${attempt.ordinal}-end`,
          at: attempt.finished_at,
          label: t('tasks.event.attemptEnded', { count: attempt.ordinal, outcome: t(attemptOutcomeKey(outcome)) }),
          tone: FAILED_ATTEMPT_OUTCOMES.includes(outcome) || attempt.reason_code ? 'danger' : 'neutral',
        })
      }
    }
  } else if (validStamp(task.started_at)) {
    events.push({ key: 'started', at: task.started_at, label: t('tasks.event.started'), tone: 'neutral' })
  }
  if (validStamp(task.finished_at) && (task.status === 'done' || task.status === 'failed')) {
    events.push({
      key: 'finished',
      at: task.finished_at,
      label: t(task.status === 'done' ? 'tasks.event.done' : 'tasks.event.failed'),
      detail: task.status === 'done' && task.result_version ? t('tasks.resultVersion', { version: task.result_version }) : undefined,
      tone: task.status === 'done' ? 'success' : 'danger',
    })
  }
  events.sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''))

  const presentation = taskPresentation(task)
  if (!presentation.history && task.status !== 'done' && task.status !== 'failed') {
    const running = task.status === 'in_progress' ? msSince(task.started_at, now) : null
    const label = running !== null
      ? `${t('tasks.inProgress')} · ${formatRunning(t, running)}`
      : task.status === 'todo' ? t('tasks.event.waiting') : presentation.label ? t(presentation.label) : task.status
    const tone: TimelineTone = task.status === 'in_progress' ? 'success' : task.status === 'blocked' || presentation.status === 'cancelling' ? 'warning' : 'neutral'
    events.push({ key: 'now', at: null, label, tone, current: true })
  }

  return (
    <section data-testid={`right-rail-task-timeline-${task.id}`} className="grid gap-2">
      <h3 className="text-caption font-semibold">{t('tasks.timeline')}</h3>
      <ol className="grid">
        {events.map((event, index) => {
          const last = index === events.length - 1
          return (
            <li key={event.key} className="relative grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-start gap-x-2.5 pb-3 last:pb-0">
              {!last && <span aria-hidden="true" className="absolute bottom-0 left-[0.625rem] top-3.5 w-px -translate-x-1/2 bg-[var(--color-border)]" />}
              <span aria-hidden="true" className="relative flex justify-center pt-1.5">
                {event.current
                  ? <span className={`size-3 -mt-0.5 rounded-full border-2 bg-[var(--color-surface-elevated)] ${event.tone === 'success' ? 'border-[var(--color-success)]' : event.tone === 'warning' ? 'border-[var(--color-warning)]' : 'border-[var(--color-border-strong)]'}`} />
                  : <span className={`size-2 rounded-full ${event.tone === 'success' ? 'bg-[var(--color-success)]' : event.tone === 'danger' ? 'bg-[var(--color-danger)]' : 'bg-[var(--color-border-strong)]'}`} />}
              </span>
              <span className={`min-w-0 ${event.current || event.tone !== 'neutral' ? 'font-medium' : ''} ${TONE_TEXT[event.tone]}`}>
                {event.label}
                {event.detail && <span className="font-normal text-[var(--color-foreground-muted)]"> · {event.detail}</span>}
              </span>
              {event.at
                ? <time dateTime={event.at} className="pt-0.5 text-badge tabular-nums text-[var(--color-foreground-muted)]">{formatStamp(formatDate, event.at, now)}</time>
                : <span className="pt-0.5 text-badge text-[var(--color-foreground-muted)]">{t('tasks.event.now')}</span>}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
