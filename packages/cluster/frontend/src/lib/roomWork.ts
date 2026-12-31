/**
 * The room's work as one list: goals with their tasks, other tasks, and
 * routines. Pure grouping, so the header count and the list cannot disagree.
 *
 * Names on the server differ from the ones people see: a routine is a
 * ``Goal`` (``Task.goal_id``) and a goal is a ``Campaign``
 * (``Task.campaign_id``).
 */
import { OPEN_CAMPAIGN_STATUSES, type Campaign } from '@/lib/campaigns'
import type { Goal } from '@/lib/goals'
import { taskPresentation } from '@/lib/taskPresentation'
import type { Task } from '@/hooks/useRoomTasks'
import { isLinkParticipant, type Participant } from '@/lib/participants'

/** Finished tasks shown before the rest folds into the history. */
export const RECENT_DONE = 3

const STATUS_ORDER = ['in_progress', 'cancelling', 'blocked', 'failed', 'todo']

const rank = (task: Task) => {
  const index = STATUS_ORDER.indexOf(taskPresentation(task).status)
  return index < 0 ? STATUS_ORDER.length : index
}
const byStatus = (a: Task, b: Task) => rank(a) - rank(b)
const newestFirst = (a: Task, b: Task) => b.created_at.localeCompare(a.created_at)

export interface GoalGroup {
  campaign: Campaign
  tasks: Task[]
}

export interface RoutineRow {
  routine: Goal
  /** The newest run the room can see; ``null`` before the first one. */
  lastRun: Task | null
}

export interface RoomWork {
  goals: GoalGroup[]
  /** Unfinished tasks that belong to no goal. */
  tasks: Task[]
  routines: RoutineRow[]
  recentDone: Task[]
  history: Task[]
  endedGoals: Campaign[]
  /** Unfinished tasks a person counts as work; routine runs are left out. */
  openCount: number
}

export function groupRoomWork(tasks: Task[], campaigns: Campaign[], routines: Goal[]): RoomWork {
  const routineIds = new Set(routines.map(routine => routine.id))
  const openGoals = campaigns.filter(campaign => OPEN_CAMPAIGN_STATUSES.has(campaign.status))
  const goalIds = new Set(openGoals.map(campaign => campaign.id))

  const runs: Record<string, Task[]> = {}
  const nested: Record<string, Task[]> = {}
  const open: Task[] = []
  const finished: Task[] = []
  for (const task of tasks) {
    if (task.goal_id && routineIds.has(task.goal_id)) {
      (runs[task.goal_id] ??= []).push(task)
      // A run that waits for a person must not hide behind its routine.
      if (task.status !== 'blocked') continue
    }
    if (taskPresentation(task).history) finished.push(task)
    else if (task.campaign_id && goalIds.has(task.campaign_id)) (nested[task.campaign_id] ??= []).push(task)
    else open.push(task)
  }
  finished.sort(newestFirst)
  const recentDone = finished.filter(task => taskPresentation(task).status === 'done').slice(0, RECENT_DONE)
  const goals = openGoals.map(campaign => ({ campaign, tasks: (nested[campaign.id] ?? []).sort(byStatus) }))

  return {
    goals,
    tasks: open.sort(byStatus),
    routines: routines.map(routine => ({ routine, lastRun: (runs[routine.id] ?? []).sort(newestFirst)[0] ?? null })),
    recentDone,
    history: finished.filter(task => !recentDone.includes(task)),
    endedGoals: campaigns.filter(campaign => !goalIds.has(campaign.id)),
    openCount: open.length + goals.reduce((sum, goal) => sum + goal.tasks.length, 0),
  }
}

/** One entry of the list that can be opened in the panel. */
export interface WorkItem {
  kind: 'task' | 'goal' | 'routine'
  id: string
}

/** Work run by a project, or shown here from another room, is only viewed here. */
export function isTaskReadOnly(task: Task, roomId: string): boolean {
  return Boolean(task.execution_id) || task.room_id !== roomId || (taskPresentation(task).history && task.status !== 'done')
}

/** Agents a task can go to; agents that only answer through a link cannot take one (#1006). */
export function taskAgents(participants: Record<string, Participant>): Participant[] {
  return Object.values(participants)
    .filter(p => p.kind === 'agent' && !isLinkParticipant(p))
    .sort((a, b) => a.display_name.localeCompare(b.display_name))
}
