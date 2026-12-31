import { describe, expect, it } from 'vitest'
import { groupRoomWork } from './roomWork'
import type { Campaign } from './campaigns'
import type { Goal } from './goals'
import type { Task } from '@/hooks/useRoomTasks'

let clock = 0
const task = (id: string, status: string, extra: Partial<Task> = {}): Task => ({
  id, room_id: 'r', title: id, status, assignee_participant_id: null,
  created_at: `2026-12-31T00:00:${String(clock++).padStart(2, '0')}Z`, ...extra,
})
const goal = (id: string, status: Campaign['status'] = 'active') => ({ id, status, title: id }) as Campaign
const routine = (id: string) => ({ id, title: id, status: 'active' }) as Goal
const ids = (tasks: Task[]) => tasks.map(item => item.id)

describe('groupRoomWork', () => {
  it('[ROOM-19] nests a goal’s tasks under it and orders work by status', () => {
    const work = groupRoomWork([
      task('waiting', 'todo'), task('failed', 'failed'), task('cycle', 'in_progress', { campaign_id: 'g' }),
      task('stuck', 'blocked'), task('running', 'in_progress'),
    ], [goal('g')], [])
    expect(work.goals.map(group => [group.campaign.id, ids(group.tasks)])).toEqual([['g', ['cycle']]])
    expect(ids(work.tasks)).toEqual(['running', 'stuck', 'failed', 'waiting'])
    expect(work.openCount).toBe(5)
  })

  it('[ROOM-19] folds routine runs into the routine and leaves them out of the count', () => {
    const work = groupRoomWork([
      task('old-run', 'done', { goal_id: 'weekly' }), task('new-run', 'failed', { goal_id: 'weekly' }), task('mine', 'todo'),
    ], [], [routine('weekly')])
    expect(work.routines[0].lastRun?.id).toBe('new-run')
    expect(ids(work.tasks)).toEqual(['mine'])
    expect(work.recentDone).toEqual([])
    expect(work.openCount).toBe(1)
  })

  it('[ROOM-19] keeps a routine run that waits for a person in the list', () => {
    const work = groupRoomWork([task('ask', 'blocked', { goal_id: 'weekly' })], [], [routine('weekly')])
    expect(ids(work.tasks)).toEqual(['ask'])
    expect(work.openCount).toBe(1)
  })

  it('keeps work whose routine or goal is gone or ended', () => {
    const work = groupRoomWork([
      task('orphan', 'todo', { goal_id: 'deleted' }), task('late', 'todo', { campaign_id: 'ended' }),
    ], [goal('ended', 'achieved')], [])
    expect(ids(work.tasks)).toEqual(['orphan', 'late'])
    expect(work.goals).toEqual([])
    expect(work.endedGoals.map(item => item.id)).toEqual(['ended'])
  })

  it('shows three recent results and folds the rest', () => {
    const done = ['a', 'b', 'c', 'd'].map(id => task(id, 'done'))
    const work = groupRoomWork([...done, task('replaced', 'in_progress', { disposition: 'superseded' })], [], [])
    expect(ids(work.recentDone)).toEqual(['d', 'c', 'b'])
    expect(ids(work.history)).toEqual(['replaced', 'a'])
    expect(work.openCount).toBe(0)
  })
})
