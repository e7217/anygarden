import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import MarkdownContent from '@/components/MarkdownContent'
import { DispositionNotice } from '@/components/ExecutionState'
import { type useExecutionRequests, type ExecutionRequest } from '@/hooks/useExecutionRequests'
import { useLocale } from '@/i18n/LocaleProvider'

export function isAsking(request: ExecutionRequest) {
  return request.status === 'pending' && request.is_current !== false
}

export function RequestCard({ request, answer, panel, onNavigate, taskHref, compact = false, expanded = false }: { request: ExecutionRequest; panel?: { draft: string; onChange: (value: string) => void; busy: boolean }; answer: (id: string, value: string) => Promise<ExecutionRequest | null>; onNavigate?: () => void; taskHref?: string; compact?: boolean; expanded?: boolean }) {
  const { t, formatDate } = useLocale()
  const [value, setLocalValue] = useState(panel?.draft ?? '')
  function setValue(next: string) {
    setLocalValue(next)
    panel?.onChange(next)
  }
  const [sending, setSending] = useState(false)
  const pending = isAsking(request)
  const content = <>
    {!panel && <>
    <Link to={taskHref ?? `/rooms/${request.task_room_id}`} onClick={onNavigate} className="flex min-h-[var(--control-sm-height)] items-center break-words text-badge text-[var(--color-brand-text)] underline">{request.task_title}</Link>
    {request.assignee_display_name && <p className="mb-2 text-badge text-[var(--color-foreground-muted)]">{request.assignee_display_name}</p>}
    </>}
    <MarkdownContent content={request.question} />
    {request.execution_source_message_id && <Link to={`/rooms/${request.operating_room_id}?message=${encodeURIComponent(request.execution_source_message_id)}`} onClick={onNavigate} className="mt-1 flex min-h-[var(--control-sm-height)] items-center text-badge text-[var(--color-brand-text)] underline">{t('tasks.openOriginalRequest')}</Link>}
    {pending && request.can_answer ? <form className="mt-2 space-y-2" onSubmit={async event => {
      event.preventDefault()
      if (!value.trim() || sending || panel?.busy) return
      setSending(true)
      try { if (await answer(request.id, value.trim())) setValue('') } finally { setSending(false) }
    }}>
      <label htmlFor={`execution-answer-${request.id}`} className="block text-caption font-medium">{t('executionRequests.answer')}</label>
      <Textarea id={`execution-answer-${request.id}`} data-testid={`execution-request-answer-${request.id}`} value={value} onChange={event => setValue(event.target.value)} disabled={sending || panel?.busy} rows={3} maxLength={100000} className="min-h-0" />
      <Button type="submit" size={panel ? "default" : "sm"} className={panel ? "w-full" : undefined} disabled={!value.trim() || sending || panel?.busy} data-testid={`execution-request-submit-${request.id}`}>{sending ? t('common.loading') : t('executionRequests.sendAnswer')}</Button>
    </form> : request.answer?.trim() && <div className="mt-3 border-t border-[var(--color-border)] pt-2">
      <p className="mb-1 text-badge font-semibold">{t('executionRequests.answered')}</p>
      <MarkdownContent content={request.answer} />
      {request.answered_at && <time dateTime={request.answered_at} className="mt-1 block text-badge text-[var(--color-foreground-muted)]">{formatDate(new Date(request.answered_at), { dateStyle: 'medium', timeStyle: 'short' })}</time>}
    </div>}
  </>
  if (panel) return <section data-testid={`execution-request-${request.id}`} className="space-y-3">
    <DispositionNotice disposition={request.disposition} inputRevision={request.input_revision} operationAction={request.execution_operation_action} />
    <h3 className="text-caption font-semibold">{t('inbox.question')}</h3>
    {content}
  </section>
  return <article data-testid={`execution-request-${request.id}`} className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-caption [overflow-wrap:anywhere]">
    <DispositionNotice disposition={request.disposition} inputRevision={request.input_revision} operationAction={request.execution_operation_action} />
    {pending ? <><p className="mb-1 text-badge font-semibold text-[var(--color-warning)]">{t('executionRequests.waiting')}</p>{compact ? <details className="group/summary">
      <summary className="flex min-h-[var(--control-height)] cursor-pointer list-none items-start gap-2 py-2 text-caption font-medium [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 group-open/summary:rotate-90" /><span className="min-w-0 flex-1"><span className="line-clamp-2">{request.task_title}</span></span></summary>
      <div className="pt-2">{content}</div>
    </details> : content}</> : <details open={expanded || undefined}><summary className="min-h-[var(--control-sm-height)] cursor-pointer content-center text-badge font-medium">{request.status === 'answered' ? t('executionRequests.answered') : t('executionRequests.closed')}: {request.task_title}</summary>{content}</details>}
  </article>
}

type Data = Pick<ReturnType<typeof useExecutionRequests>, 'requests' | 'error' | 'answer'>

/** What waits for a person here. Settled ones sit in the list's history. */
export default function ExecutionRequestsSection({ data, onNavigate }: { data: Data; onNavigate?: () => void }) {
  const { t } = useLocale()
  const { requests, error, answer } = data
  const pending = requests.filter(isAsking)
  if (pending.length === 0 && !error) return null
  return <section data-testid="execution-requests-section" className="min-w-0 space-y-2 px-3 py-2">
    <h3 className="text-caption font-semibold">{t('executionRequests.title')} · {pending.length}</h3>
    {error && <p role="alert" className="text-caption text-[var(--color-danger)]">{t('tasks.requestFailed', { status: error.match(/HTTP (\d+)/)?.[1] ?? '500' })}</p>}
    {pending.map(request => <RequestCard key={request.id} compact request={request} answer={answer} onNavigate={onNavigate} />)}
  </section>
}

export function ExecutionRequestsHistory({ data, onNavigate }: { data: Data; onNavigate?: () => void }) {
  const { t } = useLocale()
  const settled = data.requests.filter(request => !isAsking(request))
  if (settled.length === 0) return null
  return <details data-testid="execution-requests-history" className="min-w-0">
    <summary className="min-h-[var(--control-sm-height)] cursor-pointer content-center px-2 text-caption text-[var(--color-foreground-muted)]">{t('contextRail.requestHistory')} ({settled.length})</summary>
    <div className="space-y-2 px-2">{settled.map(request => <RequestCard key={request.id} request={request} answer={data.answer} onNavigate={onNavigate} />)}</div>
  </details>
}
