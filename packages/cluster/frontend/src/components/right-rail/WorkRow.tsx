import type { ReactNode } from 'react'
import { UserRound } from 'lucide-react'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import type { Task } from '@/hooks/useRoomTasks'
import type { WorkItem } from '@/lib/roomWork'
import type { Participant } from '@/lib/participants'
import { taskPresentation } from '@/lib/taskPresentation'
import { formatAgo, formatRunning, msSince } from '@/lib/taskTime'
import { useLocale } from '@/i18n/LocaleProvider'
import { STATUS_ICON, statusIconColor } from './taskStatusIcon'

interface WorkRowProps {
  item: WorkItem
  icon: ReactNode
  title: string
  /** Short state text; the icon alone never carries the meaning. */
  meta?: ReactNode
  /** Mark at the end of the row, usually who does the work. */
  mark?: ReactNode
  nested?: boolean
  muted?: boolean
  onOpen: (item: WorkItem) => void
  testId?: string
}

export const workRowKey = (item: WorkItem) => `${item.kind}:${item.id}`

/** One line of the work list. The whole line opens the detail. */
export default function WorkRow({ item, icon, title, meta, mark, nested, muted, onOpen, testId }: WorkRowProps) {
  return (
    <button
      type="button"
      data-work-row={workRowKey(item)}
      data-testid={testId}
      onClick={() => onOpen(item)}
      title={title}
      className={`flex min-h-[var(--control-sm-height)] w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] pr-2 text-left text-caption font-normal transition-colors duration-[var(--feedback-duration)] hover:bg-[var(--color-surface-hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-brand-focus)] [&>svg]:size-4 [&>svg]:shrink-0 ${nested ? 'pl-8' : 'pl-2'} ${muted ? 'text-[var(--color-foreground-muted)]' : 'text-[var(--color-foreground)]'}`}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {meta}
      {mark}
    </button>
  )
}

/** Who does the work: their avatar, or a dashed outline when nobody does. */
export function AssigneeMark({ participant, name }: { participant?: Participant; name?: string | null }) {
  const { t } = useLocale()
  const label = participant?.display_name ?? name
  if (!label) {
    return (
      <span role="img" aria-label={t('tasks.unassigned')} title={t('tasks.unassigned')} className="grid size-5 shrink-0 place-items-center rounded-full border border-dashed border-[var(--color-border-strong)] text-[var(--color-foreground-subtle)]">
        <UserRound aria-hidden="true" className="size-3" />
      </span>
    )
  }
  return (
    <span role="img" aria-label={label} title={label} className="shrink-0">
      <EntityAvatar
        id={participant?.id ?? label}
        name={label}
        kind="agent"
        size="xs"
        avatarKind={(participant?.avatar_kind as AvatarKind | null | undefined) ?? null}
        avatarValue={participant?.avatar_value ?? null}
      />
    </span>
  )
}

export function TaskStatusIcon({ task }: { task: Task }) {
  const { t } = useLocale()
  const { status, label } = taskPresentation(task)
  const Icon = STATUS_ICON[status] ?? STATUS_ICON.todo
  return <Icon role="img" aria-label={label ? t(label) : status} className={statusIconColor(status)} />
}

/** How long running work has gone on, or when finished work ended. */
export function TaskTime({ task, now }: { task: Task; now: number }) {
  const { t, locale, formatDate } = useLocale()
  const running = task.status === 'in_progress' ? msSince(task.started_at, now) : null
  const text = running !== null
    ? formatRunning(t, running)
    : (task.status === 'done' || task.status === 'failed') && task.finished_at
      ? formatAgo(t, locale, formatDate, task.finished_at, now) : null
  return text ? <span className="shrink-0 text-badge font-normal tabular-nums text-[var(--color-foreground-muted)]">{text}</span> : null
}

export function TaskRow({ task, participants, now, nested, onOpen, mark }: {
  task: Task
  participants: Record<string, Participant>
  now: number
  nested?: boolean
  onOpen: (item: WorkItem) => void
  /** ``null`` leaves the end of the row to the caller. */
  mark?: null
}) {
  const assignee = task.assignee_participant_id ? participants[task.assignee_participant_id] : undefined
  return (
    <WorkRow
      item={{ kind: 'task', id: task.id }}
      icon={<TaskStatusIcon task={task} />}
      title={task.title}
      meta={<TaskTime task={task} now={now} />}
      mark={mark === null ? undefined : <AssigneeMark participant={assignee} name={task.assignee_display_name} />}
      nested={nested}
      muted={taskPresentation(task).history}
      onOpen={onOpen}
      testId={`right-rail-task-open-${task.id}`}
    />
  )
}
