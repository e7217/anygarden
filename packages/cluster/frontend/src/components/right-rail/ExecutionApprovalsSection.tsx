import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import AuthenticatedArtifactLink from '@/components/AuthenticatedArtifactLink'
import { DispositionNotice, TransmissionNotice } from '@/components/ExecutionState'
import { type useExecutionApprovals, type ApprovalDecision, type ExecutionApproval } from '@/hooks/useExecutionApprovals'
import { useLocale } from '@/i18n/LocaleProvider'

type Decide = ReturnType<typeof useExecutionApprovals>['decide']

export function isPending(approval: ExecutionApproval) {
  return approval.status === 'pending' && approval.is_current === true
    && !approval.revoked && !approval.permit_revoked
    && (!approval.disposition || approval.disposition === 'current')
}

export function ApprovalCard({ approval, decide, panel = false, busy = false, onNavigate, taskHref, sourceTaskHref, compact = false, expanded = false }: { approval: ExecutionApproval; panel?: boolean; busy?: boolean; decide: Decide; onNavigate?: () => void; taskHref?: string; sourceTaskHref?: string; compact?: boolean; expanded?: boolean }) {
  const { t, formatDate } = useLocale()
  const [sending, setSending] = useState<ApprovalDecision | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pending = isPending(approval)
  const status = approval.status === 'pending' && !pending ? t('executionApprovals.inactive') : t(`executionApprovals.status.${approval.status}`)
  const action = approval.action_kind === 'submission' ? t('executionApprovals.submitArtifact') : approval.action_kind === 'deployment' ? t('executionApprovals.deployArtifact') : approval.action_kind
  const timestamp = approval.finished_at ?? approval.executed_at ?? approval.decided_at ?? approval.created_at
  async function submit(decision: ApprovalDecision) {
    if (sending || busy || !approval.can_decide || !pending) return
    setSending(decision)
    setError(null)
    try { const result = await decide(approval.id, decision); setError(result.error) } finally { setSending(null) }
  }
  const content = <>
    {!panel && <>
    <Link to={taskHref ?? `/rooms/${approval.task_room_id}`} onClick={onNavigate} className="flex min-h-[var(--control-height)] items-center text-caption text-[var(--color-brand-text)] underline">{approval.task_title}</Link>
    {(approval.task_room_name || approval.assignee_display_name) && <p className="mb-2 text-caption text-[var(--color-foreground-muted)]">{[approval.task_room_name, approval.assignee_display_name].filter(Boolean).join(' · ')}</p>}
    </>}
    <dl className="space-y-2 text-caption">
      <div><dt className="font-semibold">{t('executionApprovals.target')}</dt><dd>{approval.target_label} ({approval.target_alias})</dd><dd className="break-all">{approval.target_url}</dd></div>
      <div><dt className="font-semibold">{t('executionApprovals.action')}</dt><dd>{action}</dd></div>
      <div><dt className="font-semibold">{t('executionApprovals.effect')}</dt><dd className="whitespace-pre-wrap">{approval.summary}</dd></div>
      <div><dt className="font-semibold">{t('executionApprovals.file')}</dt><dd>{approval.artifact_accessible === false ? <>{approval.artifact_filename}<p className="text-[var(--color-foreground-muted)]">{t('inbox.fileUnavailable')}</p></> : <AuthenticatedArtifactLink href={approval.artifact_url} className={panel ? 'flex min-h-[var(--control-height)] items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-border)] px-3 py-2 text-[var(--color-brand-text)] hover:underline' : 'inline-flex min-h-[var(--control-height)] items-center text-[var(--color-brand-text)] underline'}>{panel && <FileText size={16} aria-hidden className="shrink-0"/>}{approval.artifact_filename}</AuthenticatedArtifactLink>}</dd></div>
      <div><dt className="font-semibold">{t('executionApprovals.version')}</dt><dd>{t('executionApprovals.versionValue', { input: approval.input_revision, result: approval.source_result_version })}</dd>{approval.source_task_title && approval.source_task_room_id && <dd><Link to={sourceTaskHref ?? `/rooms/${approval.source_task_room_id}`} onClick={onNavigate} className="flex min-h-[var(--control-height)] items-center text-[var(--color-brand-text)] underline">{approval.source_task_title}{approval.source_task_room_name && ` · ${approval.source_task_room_name}`}</Link></dd>}</div>
    </dl>
    <details className="mt-2 text-badge text-[var(--color-foreground-muted)]"><summary className="min-h-[var(--control-height)] cursor-pointer content-center">{t('executionApprovals.hashes')}</summary><p className="break-all">{t('executionApprovals.fileHash')}: {approval.artifact_sha256}</p><p className="break-all">{t('executionApprovals.resultHash')}: {approval.source_result_sha256}</p></details>
    {approval.source_message_id && <Link to={`/rooms/${approval.operating_room_id}?message=${encodeURIComponent(approval.source_message_id)}`} onClick={onNavigate} className="flex min-h-[var(--control-height)] items-center text-caption text-[var(--color-brand-text)] underline">{t('tasks.openOriginalRequest')}</Link>}
    {approval.decision && <p className="mt-2 text-caption">{t('executionApprovals.decision')}: {approval.decision === 'approve' ? t('executionApprovals.approve') : t('executionApprovals.reject')}{approval.decided_at && <> · <time dateTime={approval.decided_at}>{formatDate(new Date(approval.decided_at), { dateStyle: 'medium', timeStyle: 'short' })}</time></>}</p>}
    {approval.receipt?.http_status != null && <p className="mt-2 text-caption">{t('executionApprovals.response', { status: approval.receipt.http_status })}</p>}
    {pending && approval.can_decide ? <div className="mt-2 flex flex-wrap gap-2">
      {((panel ? ['reject', 'approve'] : ['approve', 'reject']) as ApprovalDecision[]).map(decision => (
        <Button key={decision} type="button" variant={decision === 'approve' ? 'default' : 'outline'} className="flex-1" disabled={!!sending || busy}
          onClick={() => { void submit(decision) }} data-testid={`execution-approval-${decision}-${approval.id}`}>
          {sending === decision ? t('common.loading') : t(`executionApprovals.${decision}`)}
        </Button>
      ))}
    </div> : pending && <p className="mt-2 text-caption text-[var(--color-foreground-muted)]">{t('executionApprovals.readOnly')}</p>}
    {approval.status === 'pending' && !pending && <p className="mt-2 text-caption text-[var(--color-warning)]">{t('executionApprovals.stale')}</p>}
    {(error || approval.error) && <p role="alert" className="mt-2 whitespace-pre-wrap text-caption text-[var(--color-danger)]">{error || approval.error}</p>}
    {!panel && <time dateTime={timestamp} className="mt-2 block text-badge text-[var(--color-foreground-muted)]">{formatDate(new Date(timestamp), { dateStyle: 'medium', timeStyle: 'short' })}</time>}
  </>
  if (panel) return <section data-testid={`execution-approval-${approval.id}`} className="inbox-approval space-y-3">
    <DispositionNotice disposition={approval.disposition} inputRevision={approval.input_revision} operationAction={approval.execution_operation_action} />
    <TransmissionNotice approval={approval} />
    {content}
  </section>
  return <article data-testid={`execution-approval-${approval.id}`} className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-caption [overflow-wrap:anywhere]">
    <DispositionNotice disposition={approval.disposition} inputRevision={approval.input_revision} operationAction={approval.execution_operation_action} />
    <TransmissionNotice approval={approval} />
    {pending ? <><p className="mb-1 font-semibold text-[var(--color-warning)]">{status}</p>{compact ? <details className="group/summary">
      <summary className="flex min-h-[var(--control-height)] cursor-pointer list-none items-start gap-2 py-2 text-caption font-medium [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 group-open/summary:rotate-90" /><span className="min-w-0 flex-1"><span className="line-clamp-2">{approval.task_title}</span><span className="block text-caption font-normal text-[var(--color-foreground-muted)]">{approval.target_label || approval.target_alias} · {approval.artifact_filename}</span></span></summary>
      <div className="pt-2">{content}</div>
    </details> : content}</> : <details open={expanded || undefined}><summary className="min-h-[var(--control-height)] cursor-pointer content-center font-medium">{status}: {approval.artifact_filename}</summary>{content}</details>}
  </article>
}

type Data = Pick<ReturnType<typeof useExecutionApprovals>, 'approvals' | 'error' | 'decide'>

/** What waits for a person here. Settled ones sit in the list's history. */
export default function ExecutionApprovalsSection({ data, onNavigate }: { data: Data; onNavigate?: () => void }) {
  const { t } = useLocale()
  const { approvals, error, decide } = data
  const pending = approvals.filter(isPending)
  if (pending.length === 0 && !error) return null
  return <section data-testid="execution-approvals-section" className="min-w-0 space-y-2 px-3 py-2">
    <h3 className="text-caption font-semibold">{t('executionApprovals.title')} · {pending.length}</h3>
    {error && <p role="alert" className="text-caption text-[var(--color-danger)]">{error}</p>}
    {pending.map(approval => <ApprovalCard key={approval.id} compact approval={approval} decide={decide} onNavigate={onNavigate} />)}
  </section>
}

export function ExecutionApprovalsHistory({ data, onNavigate }: { data: Data; onNavigate?: () => void }) {
  const { t } = useLocale()
  const settled = data.approvals.filter(approval => !isPending(approval))
  if (settled.length === 0) return null
  return <details data-testid="execution-approvals-history" className="min-w-0">
    <summary className="min-h-[var(--control-sm-height)] cursor-pointer content-center px-2 text-caption text-[var(--color-foreground-muted)]">{t('contextRail.approvalHistory')} ({settled.length})</summary>
    <div className="space-y-2 px-2">{settled.map(approval => <ApprovalCard key={approval.id} approval={approval} decide={data.decide} onNavigate={onNavigate} />)}</div>
  </details>
}
