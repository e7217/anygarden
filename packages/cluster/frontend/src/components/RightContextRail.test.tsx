// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import RightContextRail from './RightContextRail'
import { FeedbackProvider } from '@/components/feedback/FeedbackProvider'
import { RightSidebarLayoutProvider } from '@/hooks/useRightSidebarLayout'
import type { Task } from '@/hooks/useRoomTasks'
import type { RoomWorkValue } from '@/hooks/useRoomWork'
import { campaignFixture } from '@/lib/campaignFixtures'
import type { Campaign } from '@/lib/campaigns'
import type { Goal } from '@/lib/goals'
import type { Participant } from '@/lib/participants'
import { groupRoomWork } from '@/lib/roomWork'

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'user-1', is_admin: false } }) }))
vi.mock('@/components/right-rail/ProjectExecutionsSection', () => ({ default: () => null }))
vi.mock('@/components/EngineGlyph', () => ({ EngineGlyph: () => null }))
const apiFetch = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async original => ({ ...(await original() as object), apiFetch }))

const participants: Record<string, Participant> = {
  p1: { id: 'p1', display_name: 'Developer', kind: 'agent', agent_id: 'agent-1' },
  p2: { id: 'p2', display_name: 'Reviewer', kind: 'agent', agent_id: 'agent-2' },
}
const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1', room_id: 'room-1', title: 'Fix the login message', status: 'todo',
  assignee_participant_id: 'p1', created_at: '2026-04-30T00:00:00Z', ...overrides,
})
const routine = (overrides: Partial<Goal> = {}): Goal => ({
  id: 'routine-1', assignee_agent_id: 'agent-1', owner_id: 'user-1', report_room_id: 'room-1', title: 'Weekly summary',
  spec: 'Summarise the week.', status: 'active', trigger_type: 'cron', trigger_config: { cron: '0 17 * * 5', timezone: 'UTC' },
  materialize: 'full', consecutive_failures: 0, next_run_at: null, last_run_at: null, created_at: '', updated_at: '', ...overrides,
})
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

const tasksApi = { refresh: vi.fn(async () => {}), create: vi.fn(), claim: vi.fn(), requeue: vi.fn(), update: vi.fn(async () => {}), remove: vi.fn(async () => {}) }
const routinesApi = { runNow: vi.fn(async () => {}), pause: vi.fn(async () => {}), resume: vi.fn(async () => {}), remove: vi.fn(async () => {}) }

function work(tasks: Task[], goals: Campaign[] = [], routines: Goal[] = []): RoomWorkValue {
  const state = { loading: false, error: null }
  return {
    list: groupRoomWork(tasks, goals, routines), waiting: 0,
    tasks: { ...state, tasks, ...tasksApi },
    routines: { ...state, goals: routines, ...routinesApi },
    goals: { ...state, campaigns: goals, attempts: {}, act: vi.fn(), extend: vi.fn() },
    requests: { ...state, requests: [] },
    approvals: { ...state, approvals: [] },
  } as unknown as RoomWorkValue
}

const panel = (value: RoomWorkValue) => (
  <MemoryRouter><FeedbackProvider><RightSidebarLayoutProvider>
    <RightContextRail roomId="room-1" participants={participants} work={value} open onClose={vi.fn()} />
  </RightSidebarLayoutProvider></FeedbackProvider></MemoryRouter>
)
const open = (id = 'task-1') => {
  fireEvent.click(screen.getByTestId(`right-rail-task-open-${id}`))
  return screen.getByTestId(`right-rail-task-detail-${id}`)
}

beforeEach(() => {
  localStorage.setItem('anygarden_room_work_open', 'true')
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (media: string) => ({ matches: media.includes('min-width'), media, addEventListener: vi.fn(), removeEventListener: vi.fn() }) })
  for (const fn of [...Object.values(tasksApi), ...Object.values(routinesApi)]) fn.mockClear()
})
afterEach(() => { cleanup(); localStorage.clear() })

describe('work list', () => {
  it('[ROOM-20] nests a goal\'s tasks, keeps routines apart and folds their runs away', () => {
    render(panel(work([
      task({ id: 'todo' }),
      task({ id: 'doing', status: 'in_progress' }),
      task({ id: 'cycle', status: 'in_progress', campaign_id: 'camp-1' }),
      task({ id: 'run', status: 'done', goal_id: 'routine-1' }),
    ], [campaignFixture({ best: { attempt_id: 'a', cycle_no: 1, dev_score: 0.82, trusted_score: null, verified: false } })], [routine()])))
    const current = screen.getByTestId('room-work-open')
    expect(Array.from(current.querySelectorAll('[data-work-row]')).map(row => row.getAttribute('data-work-row')))
      .toEqual(['goal:camp-1', 'task:cycle', 'task:doing', 'task:todo'])
    expect(screen.getByTestId('room-work-goal-camp-1')).toHaveTextContent('0.82 / 0.9')
    expect(within(screen.getByTestId('room-work-routines')).getByText('Weekly summary')).toBeInTheDocument()
    expect(screen.queryByTestId('right-rail-task-row-run')).toBeNull()
  })

  it('shows how long running work has gone on and when finished work ended', () => {
    render(panel(work([
      task({ id: 'doing', status: 'in_progress', started_at: ago(23 * 60_000) }),
      task({ id: 'done', status: 'done', started_at: ago(4 * 3_600_000), finished_at: ago(2 * 3_600_000) }),
    ])))
    expect(screen.getByTestId('right-rail-task-open-doing')).toHaveTextContent('23m')
    expect(screen.getByTestId('right-rail-task-open-done')).toHaveTextContent('2 hours ago')
  })

  it('[ROOM-20] adds a task with one line and keeps the field for the next', async () => {
    tasksApi.create.mockResolvedValue(task())
    render(panel(work([task()])))
    expect(screen.queryByTestId('room-work-add')).toBeNull()
    fireEvent.click(screen.getByTestId('room-work-add-toggle'))
    const field = within(screen.getByTestId('room-work-add')).getByRole('textbox')
    fireEvent.change(field, { target: { value: ' Check the logs ' } })
    fireEvent.submit(screen.getByTestId('room-work-add'))
    // Two agents: nobody is picked for the person.
    await waitFor(() => expect(tasksApi.create).toHaveBeenCalledWith({ title: 'Check the logs', assignee_participant_id: null }))
    await waitFor(() => expect(field).toHaveValue(''))
  })

  it('hands an unassigned task to an agent from its row', () => {
    render(panel(work([task({ assignee_participant_id: null })])))
    fireEvent.change(screen.getByTestId('right-rail-task-assignee-task-1'), { target: { value: 'p2' } })
    expect(tasksApi.update).toHaveBeenCalledWith('task-1', { assignee_participant_id: 'p2' })
    // One task is quicker to assign directly.
    expect(screen.queryByTestId('right-rail-auto-route-button')).toBeNull()
  })

  it('keeps cancelled and superseded work in a closed history', () => {
    render(panel(work([
      task({ id: 'current', status: 'in_progress', execution_id: 'run', disposition: 'current' }),
      task({ id: 'cancelled', status: 'in_progress', execution_id: 'run', disposition: 'cancelled' }),
      task({ id: 'old', status: 'in_progress', execution_id: 'run', disposition: 'superseded' }),
    ])))
    const history = screen.getByTestId('right-rail-task-history')
    expect(history).not.toHaveAttribute('open')
    expect(history).toContainElement(screen.getByTestId('right-rail-task-row-cancelled'))
    expect(history).toContainElement(screen.getByTestId('right-rail-task-row-old'))
    expect(history).not.toContainElement(screen.getByTestId('right-rail-task-row-current'))
    open('cancelled')
    expect(screen.getByTestId('right-rail-task-status-cancelled')).toHaveTextContent('Cancellation confirmed')
  })

  it('shows three recent results and keeps the rest in the history', () => {
    render(panel(work(Array.from({ length: 5 }, (_, i) => task({ id: `done-${i}`, status: 'done', created_at: `2026-10-0${i + 1}T00:00:00Z` })))))
    expect(within(screen.getByTestId('right-rail-recent-results')).getAllByTestId(/^right-rail-task-row-/)).toHaveLength(3)
    expect(within(screen.getByTestId('right-rail-task-history')).getAllByTestId(/^right-rail-task-row-/)).toHaveLength(2)
  })
})

describe('task detail', () => {
  it('[ROOM-20] opens in place of the list, goes back, and leaves when the task is gone', async () => {
    const view = render(panel(work([task(), task({ id: 'other', title: 'Other' })])))
    open()
    fireEvent.click(screen.getByTestId('room-work-back'))
    expect(screen.queryByTestId('right-rail-task-detail-task-1')).toBeNull()
    open()
    view.rerender(panel(work([task({ id: 'other', title: 'Other' })])))
    await waitFor(() => expect(screen.queryByTestId('right-rail-task-detail-task-1')).toBeNull())
    expect(screen.getByTestId('right-rail-task-row-other')).toBeInTheDocument()
  })

  it('saves the title and the assignee as they change', async () => {
    render(panel(work([task()])))
    open()
    const title = screen.getByTestId('room-work-task-title')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: 'Renamed task' } })
    fireEvent.blur(title)
    expect(tasksApi.update).toHaveBeenCalledWith('task-1', { title: 'Renamed task' })
    fireEvent.change(screen.getByTestId('room-work-task-assignee'), { target: { value: 'p2' } })
    await waitFor(() => expect(tasksApi.update).toHaveBeenCalledWith('task-1', { assignee_participant_id: 'p2' }))
  })

  it('leaves the title alone when it is emptied', () => {
    render(panel(work([task()])))
    open()
    const title = screen.getByTestId('room-work-task-title')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '  ' } })
    fireEvent.blur(title)
    expect(tasksApi.update).not.toHaveBeenCalled()
    expect(title).toHaveValue('Fix the login message')
  })

  it.each(['blocked', 'failed'])('shows why a %s task stopped and retries it with its agent', status => {
    render(panel(work([task({ status, error: 'Waiting for the analysis' })])))
    expect(screen.queryByTestId('right-rail-task-reason-task-1')).toBeNull()
    open()
    expect(screen.getByTestId('right-rail-task-reason-task-1')).toHaveTextContent('Waiting for the analysis')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(tasksApi.requeue).toHaveBeenCalledWith('task-1', expect.objectContaining({ assignee_participant_id: 'p1' }))
  })

  it.each([['pickup_timeout', 'Not started in time'], ['execution_timeout', 'Not finished in time']])('says %s in words', (error, words) => {
    render(panel(work([task({ status: 'failed', error })])))
    open()
    expect(screen.getByTestId('right-rail-task-reason-task-1')).toHaveTextContent(words)
  })

  it('deletes only after a confirmation', async () => {
    render(panel(work([task()])))
    open()
    fireEvent.click(screen.getByTestId('room-work-task-delete'))
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'))
    expect(tasksApi.remove).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: /delete/i }))
    await waitFor(() => expect(tasksApi.remove).toHaveBeenCalledWith('task-1'))
  })

  it('renders instructions, results, source versions and schedule evidence', () => {
    render(panel(work([task({
      status: 'done', spec: 'Use only verified career facts.', result_markdown: '**Resume ready** — verified career facts',
      dependency_results: [{ task_id: 'analysis-1', room_id: 'analysis-room', title: 'Job analysis', result_markdown: 'Requires Python experience', result_sha256: 'a'.repeat(64), finished_at: '2026-09-30T08:00:00Z' }],
      schedule_context: { goal_id: 'goal-career', scheduled_for: '2026-09-30T09:00:00Z', timezone: 'Asia/Seoul', overlap_policy: 'wait', trigger_source: 'scheduler' },
    })])))
    const detail = open()
    expect(screen.getByText('Use only verified career facts.')).toBeInTheDocument()
    expect(screen.getByText('Resume ready').tagName).toBe('STRONG')
    expect(screen.getByText('Requires Python experience')).toBeInTheDocument()
    expect(screen.getByTitle('a'.repeat(64))).toHaveTextContent('SHA-256')
    expect(screen.getByText('Asia/Seoul')).toBeInTheDocument()
    expect(detail.querySelector('time[datetime="2026-09-30T09:00:00Z"]')).not.toBeNull()
    expect(screen.getByText('Wait until the previous run finishes')).toBeInTheDocument()
  })

  it('draws the progress timeline in order and ends running work at now', () => {
    render(panel(work([task({ status: 'in_progress', created_at: ago(30 * 60_000), assigned_at: ago(29 * 60_000), started_at: ago(23 * 60_000) })])))
    open()
    const items = Array.from(screen.getByTestId('right-rail-task-timeline-task-1').querySelectorAll('li')).map(li => li.textContent)
    expect(items).toHaveLength(4)
    expect(items[0]).toContain('Created')
    expect(items[1]).toContain('Assigned to Developer')
    expect(items[2]).toContain('Started')
    expect(items[3]).toContain('In progress · 23m')
    expect(items[3]).toContain('Now')
  })

  it('puts failed attempts on the timeline of finished work', () => {
    // The last attempt and the task finish at the same instant; one stamp keeps
    // the tie exact instead of drifting a millisecond between two ago() calls.
    const finishedAt = ago(5 * 60_000)
    render(panel(work([task({
      status: 'done', created_at: ago(70 * 60_000), started_at: ago(65 * 60_000), finished_at: finishedAt,
      recovery: { state: 'completed', attempts: [
        { ordinal: 1, state: 'failed', outcome: 'timeout', started_at: ago(65 * 60_000), finished_at: ago(40 * 60_000) },
        { ordinal: 2, state: 'completed', outcome: 'succeeded', started_at: ago(39 * 60_000), finished_at: finishedAt },
      ] },
    })])))
    open()
    const timeline = screen.getByTestId('right-rail-task-timeline-task-1')
    expect(timeline).toHaveTextContent('Attempt 1 started')
    expect(timeline).toHaveTextContent('Attempt 2 started')
    expect(Array.from(timeline.querySelectorAll('li')).at(-1)).toHaveTextContent('Done')
  })

  it('shows run-owned tasks read-only', () => {
    render(panel(work([task({ status: 'in_progress', execution_id: 'run', disposition: 'current' })])))
    open()
    for (const id of ['title', 'assignee', 'step', 'delete']) expect(screen.queryByTestId(`room-work-task-${id}`)).toBeNull()
  })
})

describe('routine detail', () => {
  it('[ROOM-20] pauses without asking, deletes after asking, and opens a run', async () => {
    const run = task({ id: 'run', status: 'done', goal_id: 'routine-1', result_markdown: 'Three things finished' })
    apiFetch.mockImplementation(async () => Response.json([run]))
    render(panel(work([run], [], [routine()])))
    fireEvent.click(screen.getByTestId('right-rail-goal-row-routine-1'))
    expect(screen.getByTestId('room-work-routine-routine-1')).toHaveTextContent('Summarise the week.')
    fireEvent.click(screen.getByRole('button', { name: /^Pause/ }))
    expect(routinesApi.pause).toHaveBeenCalledWith('routine-1')
    await waitFor(() => expect(screen.getByRole('button', { name: /^Delete/ })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /^Delete/ }))
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'))
    expect(routinesApi.remove).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }))
    fireEvent.click(await screen.findByTestId('right-rail-task-open-run'))
    expect(screen.queryByTestId('room-work-task-delete')).toBeNull()
    expect(screen.getByTestId('right-rail-task-detail-run')).toHaveTextContent('Three things finished')
    // Back returns to the routine, not to the list.
    fireEvent.click(screen.getByTestId('room-work-back'))
    expect(screen.getByTestId('room-work-routine-routine-1')).toBeInTheDocument()
  })
})
