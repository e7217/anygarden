import { Link } from 'react-router-dom'
import MarkdownContent from '@/components/MarkdownContent'
import AuthenticatedArtifactLink from '@/components/AuthenticatedArtifactLink'
import { DispositionNotice } from '@/components/ExecutionState'
import TaskRecoveryState, { hasTaskRecovery } from '@/components/TaskRecoveryState'
import { RequestCard } from '@/components/right-rail/ExecutionRequestsSection'
import WorkspaceActionCard from '@/components/WorkspaceActionCard'
import { Button } from '@/components/ui/button'
import { ApprovalCard } from '@/components/right-rail/ExecutionApprovalsSection'
import type { useProjectInbox, InboxItem } from '@/hooks/useProjectInbox'
import { useLocale } from '@/i18n/LocaleProvider'
import { DetailPanel } from '@/components/ui/detail-panel'
import { InboxKind, InboxStatus } from './InboxTable'
import type { InboxRow } from '@/lib/inbox'

function TaskRecord({ item }: { item: InboxItem }) {
  const { t } = useLocale()
  const task = item.task!
  return (
    <div data-testid={`inbox-task-details-${task.id}`} className="min-w-0 [overflow-wrap:anywhere]">
      <div className="space-y-3 pt-2 text-caption">
        <DispositionNotice
          disposition={task.disposition ?? item.disposition}
          inputRevision={task.input_revision ?? item.input_revision}
          operationAction={item.execution_operation_action}
        />
        {task.input_revision != null && <p>{t('executions.inputVersion', { version: task.input_revision })}</p>}
        {task.error && !(hasTaskRecovery(task.recovery) && task.recovery?.reason_code) && (
          <p className="whitespace-pre-wrap text-[var(--color-warning)]">
            {t('tasks.reason')}: {task.error}
          </p>
        )}
        {task.result_markdown && (
          <div>
            <p className="mb-2 font-semibold">
              {/* Only project work keeps versions of a result. */}
              {task.result_version ? t('tasks.resultVersion', { version: task.result_version }) : t('tasks.result')}
            </p>
            <MarkdownContent content={task.result_markdown} />
          </div>
        )}
        {task.artifacts.length > 0 && (
          <div className="space-y-2">
            <p className="font-semibold">{t('inbox.artifacts')}</p>
            {task.artifacts.map((file) => (
              <div key={file.id}>
                <AuthenticatedArtifactLink
                  href={file.url}
                  className="inline-flex min-h-[var(--control-height)] items-center text-[var(--color-brand-text)] underline"
                >
                  {file.filename}
                </AuthenticatedArtifactLink>
                <p className="break-all text-badge text-[var(--color-foreground-muted)]">SHA-256: {file.sha256}</p>
              </div>
            ))}
          </div>
        )}
        {item.execution_id && item.source_href && (
          <Link
            to={item.source_href}
            className="inline-flex min-h-[var(--control-height)] items-center text-[var(--color-brand-text)] underline"
          >
            {t('tasks.openOriginalRequest')}
          </Link>
        )}
        {item.execution_id && (
          <>
            <Link
              to={`/rooms/${item.operating_room_id}`}
              className="ml-3 inline-flex min-h-[var(--control-height)] items-center text-[var(--color-brand-text)] underline"
            >
              {t('inbox.openOperatingRoom')}
            </Link>
            <p className="break-all text-badge text-[var(--color-foreground-muted)]">
              {t('tasks.sourceTask')}: {task.id}
            </p>
          </>
        )}
      </div>
    </div>
  )
}

interface Props {
  row: InboxRow
  inbox: ReturnType<typeof useProjectInbox>
  draft: string
  onDraft: (value: string) => void
  onClose: () => void
}

export function InboxDetail({ row, inbox, draft, onDraft, onClose }: Props) {
  const { item, title, assignee, updated, action } = row
  const { t, formatDate } = useLocale()
  const busy = inbox.submitting.has(item.id)
  return (
    <DetailPanel
      id="inbox-details"
      label={t('inbox.details')}
      closeLabel={t('inbox.close')}
      onClose={onClose}
      className="inbox-details text-caption"
    >
      <div data-testid={`inbox-content-${item.id}`}>
        <div className="flex min-h-[var(--control-icon-size)] flex-wrap items-center justify-between gap-2">
          <InboxKind type={item.type} />
          <InboxStatus row={row} />
        </div>
        <h2 className="mt-3 text-lead">{title}</h2>
        <section className="my-4 space-y-3 border-y border-[var(--color-border)] py-4">
          <h3 className="text-caption font-semibold">{t('inbox.info')}</h3>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-2.5 [&>dt]:text-[var(--color-foreground-muted)]">
            {item.project_name && (
              <>
                <dt>{t('inbox.project')}</dt>
                <dd>{item.project_name}</dd>
              </>
            )}
            <dt>{t('inbox.room')}</dt>
            <dd># {item.task_room_name}</dd>
            {assignee && (
              <>
                <dt>{t('inbox.assignee')}</dt>
                <dd>{assignee}</dd>
              </>
            )}
            <dt>{t('inbox.updated')}</dt>
            <dd>
              <time dateTime={item.updated_at}>{formatDate(updated, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            </dd>
          </dl>
        </section>
        {item.type === 'task' && item.task && (
          <>
            <TaskRecoveryState
              recovery={item.task.recovery && { ...item.task.recovery, can_retry: action === 'retry' }}
              taskId={item.task.id}
              inputRevision={item.task.input_revision ?? item.input_revision}
            />
            <TaskRecord item={item} />
          </>
        )}
        {item.type === 'question' && item.question && (
          <RequestCard
            request={{ ...item.question, can_answer: action === 'answer' }}
            answer={inbox.answer}
            panel={{ draft, onChange: onDraft, busy }}
          />
        )}
        {item.type === 'approval' && item.approval && (
          <ApprovalCard
            panel
            busy={busy}
            approval={{ ...item.approval, can_decide: action === 'decide' }}
            decide={inbox.decide}
            sourceTaskHref={`/inbox?item=${encodeURIComponent(`task:${item.approval.source_task_id}`)}`}
          />
        )}
        {item.room_question && (
          <div className="space-y-3">
            <MarkdownContent content={item.room_question.question} />
            {item.room_question.answer && (
              <div>
                <h3 className="mb-1 text-caption font-semibold">{t('inbox.answered')}</h3>
                <MarkdownContent content={item.room_question.answer} />
              </div>
            )}
          </div>
        )}
        {item.action_request && (
          <WorkspaceActionCard
            panel
            meta={{ request_id: item.action_request.id, action: item.action_request.action }}
            fallbackText={title}
            onDecided={() => void inbox.refresh()}
          />
        )}
        {!item.execution_id && item.source_href && (
          <Button asChild size="sm" variant={action === 'answer' ? 'default' : 'outline'} className="mt-3">
            <Link to={item.source_href}>{t(action === 'answer' ? 'inbox.replyInRoom' : 'inbox.openInRoom')}</Link>
          </Button>
        )}
        {item.type !== 'task' && item.task_href && (
          <Link
            to={item.task_href}
            className="mt-3 flex min-h-[var(--control-height)] items-center font-medium text-[var(--color-brand-text)] hover:underline"
          >
            {t('inbox.openTask')}
          </Link>
        )}
      </div>
    </DetailPanel>
  )
}
