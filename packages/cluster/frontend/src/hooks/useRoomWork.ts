import { useMemo } from 'react'
import { isPending } from '@/components/right-rail/ExecutionApprovalsSection'
import { isAsking } from '@/components/right-rail/ExecutionRequestsSection'
import { useAuth } from '@/hooks/useAuth'
import { useExecutionApprovals } from '@/hooks/useExecutionApprovals'
import { useExecutionRequests } from '@/hooks/useExecutionRequests'
import { useRoomCampaigns } from '@/hooks/useRoomCampaigns'
import { useRoomGoals } from '@/hooks/useRoomGoals'
import { useRoomTasks } from '@/hooks/useRoomTasks'
import type { Campaign } from '@/lib/campaigns'
import { groupRoomWork } from '@/lib/roomWork'

/** A goal is changed by its owner and by admins; others see its state. */
export function canManageGoal(goal: Campaign, user: { id: string; is_admin: boolean } | null | undefined): boolean {
  return Boolean(user && (user.is_admin || user.id === goal.owner_id))
}

/**
 * Everything the room's work list shows, loaded once per room. The header
 * count and the panel read the same value, so they cannot disagree and
 * opening the panel costs no request.
 */
export function useRoomWork(roomId: string | null) {
  const { user } = useAuth()
  const tasks = useRoomTasks(roomId)
  const routines = useRoomGoals(roomId)
  const goals = useRoomCampaigns(roomId)
  const requests = useExecutionRequests(roomId)
  const approvals = useExecutionApprovals(roomId)

  const list = useMemo(
    () => groupRoomWork(tasks.tasks, goals.campaigns, routines.goals),
    [tasks.tasks, goals.campaigns, routines.goals],
  )
  /** Questions and approvals this viewer can settle now. */
  const waiting = useMemo(
    () => requests.requests.filter(r => isAsking(r) && r.can_answer).length
      + approvals.approvals.filter(a => isPending(a) && a.can_decide).length
      + goals.campaigns.filter(c => c.status === 'awaiting_confirmation' && canManageGoal(c, user)).length,
    [requests.requests, approvals.approvals, goals.campaigns, user],
  )
  return { list, waiting, tasks, routines, goals, requests, approvals }
}

export type RoomWorkValue = ReturnType<typeof useRoomWork>
