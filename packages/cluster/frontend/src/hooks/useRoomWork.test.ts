// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { campaignFixture } from '@/lib/campaignFixtures'
import { useRoomWork } from './useRoomWork'

const data = vi.hoisted(() => ({ requests: [] as object[], approvals: [] as object[], campaigns: [] as object[], user: { id: 'user-1', is_admin: false } }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: data.user }) }))
vi.mock('@/hooks/useRoomTasks', () => ({ useRoomTasks: () => ({ tasks: [] }) }))
vi.mock('@/hooks/useRoomGoals', () => ({ useRoomGoals: () => ({ goals: [] }) }))
vi.mock('@/hooks/useRoomCampaigns', () => ({ useRoomCampaigns: () => ({ campaigns: data.campaigns }) }))
vi.mock('@/hooks/useExecutionRequests', () => ({ useExecutionRequests: () => ({ requests: data.requests }) }))
vi.mock('@/hooks/useExecutionApprovals', () => ({ useExecutionApprovals: () => ({ approvals: data.approvals }) }))
afterEach(cleanup)

it('[ROOM-19] counts only what this viewer can settle now', () => {
  const live = { status: 'pending', is_current: true }
  data.requests = [{ ...live, can_answer: true }, { ...live, can_answer: false }, { ...live, status: 'answered', can_answer: true }]
  data.approvals = [{ ...live, can_decide: true }, { ...live, can_decide: true, revoked: true }]
  data.campaigns = [
    campaignFixture({ id: 'mine', status: 'awaiting_confirmation', owner_id: 'user-1' }),
    campaignFixture({ id: 'theirs', status: 'awaiting_confirmation', owner_id: 'user-2' }),
  ]
  expect(renderHook(() => useRoomWork('room-1')).result.current.waiting).toBe(3)
})
