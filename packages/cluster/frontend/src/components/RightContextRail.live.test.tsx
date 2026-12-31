// @vitest-environment jsdom
// The panel over its real hooks and a scripted server: what stays and what
// changes when requests fail, lists reload and runs finish.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import RightContextRail from './RightContextRail'
import { FeedbackProvider } from '@/components/feedback/FeedbackProvider'
import { RightSidebarLayoutProvider } from '@/hooks/useRightSidebarLayout'
import type { Task } from '@/hooks/useRoomTasks'
import { useRoomWork } from '@/hooks/useRoomWork'
import type { Goal } from '@/lib/goals'
import type { Participant } from '@/lib/participants'

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'user-1', is_admin: true } }) }))
vi.mock('@/components/right-rail/ProjectExecutionsSection', () => ({ default: () => null }))
vi.mock('@/components/EngineGlyph', () => ({ EngineGlyph: () => null }))
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), autoRouteUnassigned: vi.fn() }))
vi.mock('@/lib/api', async original => ({ ...(await original() as object), apiFetch: mocks.apiFetch }))
vi.mock('@/lib/routing', () => ({ autoRouteUnassigned: mocks.autoRouteUnassigned }))

const participants: Record<string, Participant> = {
  p1: { id: 'p1', display_name: 'Developer', kind: 'agent', agent_id: 'agent-1' },
  p2: { id: 'p2', display_name: 'Reviewer', kind: 'agent', agent_id: 'agent-2' },
}
const task = (overrides: Partial<Task>): Task => ({ id: 'task', room_id: 'room-1', title: 'Task', status: 'todo', assignee_participant_id: null, created_at: '2026-04-30T00:00:00Z', ...overrides })
const routine = (overrides: Partial<Goal>): Goal => ({
  id: 'routine-1', assignee_agent_id: 'agent-1', owner_id: 'user-1', report_room_id: 'room-1', title: 'Weekly summary', spec: '', status: 'active',
  trigger_type: 'cron', trigger_config: { cron: '0 17 * * 5', timezone: 'UTC' }, materialize: 'interesting_only', consecutive_failures: 0,
  next_run_at: null, last_run_at: null, created_at: '', updated_at: '', ...overrides,
})

let server: { tasks: Task[]; quiet: Task[]; routines: Goal[]; addFails: boolean; delay: number }

beforeEach(() => {
  server = { tasks: [], quiet: [], routines: [], addFails: false, delay: 0 }
  localStorage.setItem('anygarden_room_work_open', 'true')
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (media: string) => ({ matches: media.includes('min-width'), media, addEventListener: vi.fn(), removeEventListener: vi.fn() }) })
  mocks.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (server.delay) await new Promise(resolve => setTimeout(resolve, server.delay))
    if (init?.method === 'POST' && path.endsWith('/tasks')) {
      if (server.addFails) return new Response('{}', { status: 500 })
      const added = task({ id: `new-${server.tasks.length}`, title: JSON.parse(String(init.body)).title })
      server.tasks = [...server.tasks, added]
      return Response.json(added)
    }
    if (path.includes('/tasks')) return Response.json(path.includes('goal_id=') ? server.quiet : server.tasks)
    if (path.endsWith('/goals')) return Response.json(server.routines)
    return Response.json([])
  })
})
afterEach(() => { cleanup(); localStorage.clear() })

function Panel() {
  return <RightContextRail roomId="room-1" participants={participants} work={useRoomWork('room-1')} open onClose={() => {}} />
}
const mount = () => render(<MemoryRouter><FeedbackProvider><RightSidebarLayoutProvider><Panel /></RightSidebarLayoutProvider></FeedbackProvider></MemoryRouter>)
const settle = (ms = 40) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
const announce = (detail: object) => act(() => { window.dispatchEvent(new CustomEvent('anygarden:task:updated', { detail: { task: { room_id: 'room-1', ...detail } } })) })
/** Types the way a person does: the field has focus first. */
const type = async (value: string) => {
  const field = await screen.findByPlaceholderText('Add a task…')
  act(() => field.focus())
  fireEvent.change(field, { target: { value } })
}
const typed = () => (screen.queryByPlaceholderText('Add a task…') as HTMLInputElement | null)?.value

it('[ROOM-20] keeps the text of a first task when adding it fails', async () => {
  server.addFails = true
  mount()
  await type('Check the logs')
  fireEvent.submit(screen.getByTestId('room-work-add'))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(typed()).toBe('Check the logs')
})

it('[ROOM-20] keeps a half-typed first task while the list reloads', async () => {
  mount()
  await type('Check the l')
  server.delay = 20
  announce({})
  expect(typed()).toBe('Check the l')
  await settle(80)
  expect(typed()).toBe('Check the l')
})

it('[ROOM-20] keeps the field open for the next task after the first', async () => {
  mount()
  await type('One')
  fireEvent.submit(screen.getByTestId('room-work-add'))
  expect(await screen.findByTestId('right-rail-task-row-new-0')).toBeInTheDocument()
  await settle()
  expect(typed()).toBe('')
})

it('tells who got the tasks once none are left to assign', async () => {
  server.tasks = [task({ id: 'a' }), task({ id: 'b' })]
  mocks.autoRouteUnassigned.mockImplementation(async () => {
    server.tasks = server.tasks.map(entry => ({ ...entry, assignee_participant_id: 'p1' }))
    return { routed: [{ task_id: 'a', assignee_agent_id: 'agent-1' }, { task_id: 'b', assignee_agent_id: 'agent-1' }], skipped: [] }
  })
  mount()
  const button = await screen.findByTestId('right-rail-auto-route-button')
  expect(button).toHaveTextContent('Assign 2 unassigned tasks')
  fireEvent.click(button)
  await waitFor(() => expect(screen.queryByTestId('right-rail-auto-route-button')).toBeNull())
  expect(screen.getByTestId('right-rail-route-toast')).toHaveTextContent('Developer')
})

it('[ROOM-20] a routine row follows its runs, and a late one says so', async () => {
  server.routines = [routine({ consecutive_failures: 1, next_run_at: new Date(Date.now() - 60_000).toISOString() })]
  server.tasks = [task({ id: 'old', goal_id: 'routine-1', status: 'failed' })]
  mount()
  const row = () => screen.getByTestId('right-rail-goal-row-routine-1')
  await screen.findByTestId('right-rail-goal-row-routine-1')
  expect(screen.getByRole('img', { name: 'Last run failed' })).toBeInTheDocument()
  expect(row()).toHaveTextContent('overdue')
  // The next run succeeds quietly: it never joins the room's list.
  server.routines = [routine({ next_run_at: new Date(Date.now() + 86_400_000).toISOString() })]
  announce({ id: 'quiet', goal_id: 'routine-1', status: 'done' })
  await waitFor(() => expect(screen.queryByRole('img', { name: 'Last run failed' })).toBeNull())
  expect(row()).not.toHaveTextContent('overdue')
})

it('[ROOM-20] a routine shows and opens the runs that ended quietly', async () => {
  server.routines = [routine({})]
  server.quiet = [task({ id: 'quiet', goal_id: 'routine-1', status: 'done', is_silent: true, result_markdown: 'Nothing new' })]
  mount()
  fireEvent.click(await screen.findByTestId('right-rail-goal-row-routine-1'))
  fireEvent.click(await screen.findByTestId('right-rail-task-open-quiet'))
  expect(screen.getByTestId('right-rail-task-detail-quiet')).toHaveTextContent('Nothing new')
})
