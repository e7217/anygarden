import { ArrowDown, ArrowUp, Hash, ListChecks, MessageCircleQuestion, ShieldCheck, UserRound } from 'lucide-react'
import { DataTable } from '@/components/ui/data-table'
import { TableHeader, TableRow, TableHead, TableBody, TableCell } from '@/components/ui/table'
import { useLocale } from '@/i18n/LocaleProvider'
import type { InboxRow } from '@/lib/inbox'
import type { InboxItem } from '@/hooks/useProjectInbox'

const icons = { task: ListChecks, approval: ShieldCheck, question: MessageCircleQuestion }

export function InboxKind({ type }: { type: InboxItem['type'] }) {
  const { t } = useLocale()
  const Icon = icons[type]
  return (
    <span className="inbox-kind">
      <span className={`inbox-icon ${type}`}>
        <Icon aria-hidden size={15} />
      </span>
      <span>{t(`inbox.type.${type}`)}</span>
    </span>
  )
}

export function InboxStatus({ row }: { row: InboxRow }) {
  const { t } = useLocale()
  const {
    presentation: { label, status },
    group,
    action,
    item,
  } = row
  const base = label ? t(label) : status
  let text = base
  if (row.inactive) text = t('executionApprovals.inactive')
  else if (group === 'waiting') {
    if (item.type === 'task') text = `${base} · ${t('inbox.needsAttention')}`
    else if (action === 'answer') text = t('inbox.answer')
    else if (action === 'decide') text = t('inbox.decide')
    else text = t('inbox.awaitingMember')
  }

  let tone = 'foreground-muted'
  if (action || status === 'unknown') tone = 'warning'
  else if (status === 'failed') tone = 'danger'
  else if (['done', 'succeeded', 'answered', 'executed'].includes(status)) tone = 'success'
  else if (['in_progress', 'executing', 'approved'].includes(status)) tone = 'brand-text'
  return (
    <span className="inbox-status text-badge" style={{ color: `var(--color-${tone})` }}>
      <span>{text}</span>
    </span>
  )
}

interface Props {
  rows: InboxRow[]
  tasks: boolean
  selectedId?: string
  ascending: boolean
  onSort: () => void
  onSelect: (id: string) => void
}

export function InboxTable({ rows, tasks, selectedId, ascending, onSort, onSelect }: Props) {
  const { t, formatDate } = useLocale()
  const SortIcon = ascending ? ArrowUp : ArrowDown
  const today = new Date().toDateString()
  return (
    <DataTable label={t('inbox.title')} className="inbox-table">
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className={tasks ? 'assignee' : 'kind'}>
            {t(tasks ? 'inbox.assignee' : 'inbox.shortType')}
          </TableHead>
          <TableHead scope="col">{t('inbox.subject')}</TableHead>
          <TableHead scope="col" className="project">
            {t('inbox.project')}
          </TableHead>
          <TableHead scope="col" className="room">
            {t('inbox.room')}
          </TableHead>
          <TableHead scope="col" className="state">
            {t('inbox.state')}
          </TableHead>
          <TableHead scope="col" className="time" aria-sort={ascending ? 'ascending' : 'descending'}>
            <button
              className="ml-auto flex min-h-[var(--control-sm-height)] items-center gap-1"
              onClick={onSort}
              title={t('inbox.order')}
            >
              {t('inbox.updated')}
              <SortIcon size={13} aria-hidden />
            </button>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const { item, action, title, updated, assignee } = row
          const selected = selectedId === item.id
          const timestamp = (
            <time
              className="text-badge tabular-nums"
              dateTime={item.updated_at}
              title={formatDate(updated, { dateStyle: 'medium', timeStyle: 'short' })}
            >
              {formatDate(
                updated,
                updated.toDateString() === today
                  ? { hour: '2-digit', minute: '2-digit', hour12: false }
                  : { month: 'short', day: 'numeric' },
              )}
            </time>
          )
          return (
            <TableRow
              key={item.id}
              id={`inbox-${item.id}`}
              data-testid={`inbox-item-${item.id}`}
              data-state={selected ? 'selected' : undefined}
              data-inbox-type={item.type}
              data-project-id={item.project_id ?? undefined}
              className="relative text-[var(--color-foreground-muted)]"
            >
              <TableCell className={tasks ? 'assignee' : 'kind'}>
                {tasks ? (
                  <span className="inbox-kind">
                    <span className="inbox-icon assignee-icon">
                      <UserRound size={15} aria-hidden />
                    </span>
                    <span className="truncate" title={assignee ?? undefined}>
                      {assignee || '—'}
                    </span>
                  </span>
                ) : (
                  <InboxKind type={item.type} />
                )}
              </TableCell>
              <TableCell>
                <button
                  type="button"
                  aria-label={t(`inbox.type.${item.type}`) + ' · ' + title}
                  aria-expanded={selected}
                  aria-controls={selected ? 'inbox-details' : undefined}
                  className="block w-full text-left text-[var(--color-foreground)] outline-none after:absolute after:inset-0"
                  onClick={() => onSelect(item.id)}
                  title={title}
                >
                  <span className={`block truncate ${action ? 'font-semibold' : 'font-medium'}`}>{title}</span>
                  <span className="inbox-subtitle truncate text-badge text-[var(--color-foreground-muted)]">
                    {[item.project_name, item.task_room_name].filter(Boolean).join(' · ')}
                    {tasks && assignee && <span className="mobile-assignee"> · {assignee}</span>}
                  </span>
                </button>
              </TableCell>
              <TableCell className="project truncate" title={item.project_name ?? undefined}>
                {item.project_name ?? '—'}
              </TableCell>
              <TableCell className="room" title={item.task_room_name}>
                <div className="flex items-center gap-1">
                  <Hash size={13} aria-hidden className="shrink-0" />
                  <span className="truncate">{item.task_room_name}</span>
                </div>
              </TableCell>
              <TableCell className="state">
                <InboxStatus row={row} />
                {timestamp}
              </TableCell>
              <TableCell className="time text-right">{timestamp}</TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </DataTable>
  )
}
