import type { InboxItem } from '@/hooks/useProjectInbox'
import { taskPresentation } from '@/lib/taskPresentation'

function itemPresentation(item: InboxItem) {
  if (item.type === 'task')
    return taskPresentation({
      status: item.task?.status ?? item.status,
      disposition: item.task?.disposition ?? item.disposition,
      is_current: item.task?.is_current ?? item.is_current,
      execution_operation_action: item.execution_operation_action,
    })
  const disposition =
    item.type === 'question'
      ? (item.question?.disposition ?? item.disposition)
      : (item.approval?.disposition ?? item.disposition)
  const current =
    item.type === 'question'
      ? (item.question?.is_current ?? item.is_current)
      : (item.approval?.is_current ?? item.is_current)
  if (disposition === 'superseded' || (current === false && !['cancelled', 'cancelling'].includes(disposition ?? '')))
    return { status: 'superseded', label: 'executions.status.superseded' as const, history: true }
  if (disposition === 'cancelled' || disposition === 'cancelling')
    return taskPresentation({
      status: item.status,
      disposition,
      execution_operation_action: item.execution_operation_action,
    })
  if (item.type === 'approval' && item.approval)
    return {
      status: item.approval.status,
      label: `executionApprovals.status.${item.approval.status}` as const,
      history: !['pending', 'approved', 'executing', 'unknown'].includes(item.approval.status),
    }
  const status = item.question?.status ?? item.status
  return {
    status,
    label:
      status === 'pending'
        ? ('executionRequests.waiting' as const)
        : status === 'answered'
          ? ('executionRequests.answered' as const)
          : ('executionRequests.closed' as const),
    history: status !== 'pending',
  }
}

export const inboxTypes = ['all', 'task', 'question', 'approval'] as const
export type InboxType = (typeof inboxTypes)[number]

export function inboxAction(item: InboxItem) {
  if (!item.needs_action || item.is_current === false || (item.disposition && item.disposition !== 'current')) return
  const record = item.task ?? item.approval ?? item.question
  if (!record || record.is_current === false || (record.disposition && record.disposition !== 'current')) return
  if (item.type === 'task') {
    const recovery = item.task?.recovery
    if (
      item.current_action === 'retry' &&
      recovery?.can_retry &&
      ['failed', 'action_required'].includes(recovery.state) &&
      recovery.request_id &&
      recovery.active_attempt &&
      (item.task?.input_revision ?? item.input_revision) != null
    )
      return 'retry'
    return
  }
  if (record.status !== 'pending') return
  if (item.current_action === 'answer' && item.question?.can_answer) return 'answer'
  const approval = item.approval
  if (
    item.current_action === 'decide' &&
    approval?.can_decide &&
    approval.is_current &&
    !approval.revoked &&
    !approval.permit_revoked
  )
    return 'decide'
}

export function inboxRow(item: InboxItem) {
  const presentation = itemPresentation(item)
  const inactive = item.approval?.status === 'pending' && (item.approval.revoked || item.approval.permit_revoked)
  const action = inboxAction(item)
  const waiting =
    item.needs_action &&
    !inactive &&
    !presentation.history &&
    (item.type === 'task' ? presentation.status !== 'cancelling' : presentation.status === 'pending')
  const history = presentation.history || inactive || presentation.status === 'failed'
  const group = waiting ? 'waiting' : history ? 'past' : 'progress'
  return {
    item,
    action,
    group,
    presentation,
    inactive,
    title: item.task?.title ?? item.task_title,
    assignee:
      item.task?.assignee_display_name ?? item.approval?.assignee_display_name ?? item.question?.assignee_display_name,
    updated: new Date(item.updated_at),
  }
}
export type InboxRow = ReturnType<typeof inboxRow>
