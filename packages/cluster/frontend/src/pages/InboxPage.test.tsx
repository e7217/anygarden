// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import InboxPage from './InboxPage'
import type { InboxItem } from '@/hooks/useProjectInbox'

const mocks = vi.hoisted(() => ({
  submitting: new Set<string>(),
  items: [] as InboxItem[],
  loading: false,
  error: null as string | null,
  refresh: vi.fn(),
  answer: vi.fn(),
  decide: vi.fn(),
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'user' } }) }))
vi.mock('@/components/PageShell', () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}))
vi.mock('@/hooks/useProjectInbox', () => ({
  useProjectInbox: () => ({
    ...mocks,
    projects: [
      { id: 'a', name: 'Project A' },
      { id: 'b', name: 'Project B' },
    ],
  }),
}))

function question(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: 'question:q',
    type: 'question',
    project_id: 'a',
    project_name: 'Project A',
    execution_id: 'run',
    operating_room_id: 'room',
    operating_room_name: 'Operations',
    task_id: 'task',
    task_title: 'Choose display name',
    task_room_id: 'room',
    task_room_name: 'Research',
    source_message_id: null,
    task_href: '/rooms/room',
    source_href: null,
    status: 'pending',
    needs_action: true,
    current_action: 'answer',
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T01:00:00Z',
    question: {
      id: 'q',
      execution_id: 'run',
      operating_room_id: 'room',
      task_id: 'task',
      task_room_id: 'room',
      task_title: 'Choose display name',
      question: 'What name should appear in the document?',
      status: 'pending',
      can_answer: true,
      is_current: true,
      input_revision: 1,
      created_at: '2026-10-01T00:00:00Z',
    },
    ...overrides,
  }
}
function task(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    ...question(),
    id: 'task:t',
    type: 'task',
    task_id: 't',
    needs_action: false,
    current_action: 'none',
    status: 'in_progress',
    question: undefined,
    task: {
      id: 't',
      title: 'Review report',
      status: 'in_progress',
      error: null,
      result_version: 0,
      result_markdown: null,
      result_sha256: null,
      assignee_display_name: 'Researcher',
      artifacts: [],
    },
    ...overrides,
  }
}
function setup(path = '/inbox') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <InboxPage />
    </MemoryRouter>,
  )
}
function open(id: string) {
  fireEvent.click(within(screen.getByTestId('inbox-item-' + id)).getByRole('button'))
}
function state(value: string) {
  fireEvent.change(screen.getByLabelText('Status'), { target: { value } })
}
beforeEach(() => {
  mocks.items = [question(), task()]
  mocks.loading = false
  mocks.error = null
  mocks.answer.mockReset()
  mocks.refresh.mockReset()
  mocks.decide.mockReset()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(callback, 0))
  vi.stubGlobal('cancelAnimationFrame', window.clearTimeout)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('inbox table and details', () => {
  it('offers retry instead of declaring a failed inbox empty or the linked item missing', () => {
    mocks.items = []
    mocks.error = 'HTTP 503'
    setup('/inbox?item=question%3Aq')
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not load your inbox.')
    expect(screen.queryByText('No matching inbox items.')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(within(alert).getByRole('button'))
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  it('marks a cached list stale without discarding the records', () => {
    mocks.error = 'HTTP 503'
    setup()
    expect(screen.getByRole('alert')).toHaveTextContent('Showing the last available items.')
    expect(screen.getByTestId('inbox-item-question:q')).toBeVisible()
  })

  it('shows one table without mounting long bodies or actions', () => {
    setup()
    expect(screen.getByRole('table')).toBeVisible()
    expect(screen.queryByText('What name should appear in the document?')).toBeNull()
    expect(screen.queryByTestId('execution-request-answer-q')).toBeNull()
    expect(screen.getByTestId('inbox-item-question:q')).toHaveTextContent('Answer needed')
  })

  it('retains a draft when switching rows and refreshing, but never transfers it to another input version', () => {
    const view = setup()
    open('question:q')
    const input = () => screen.getByTestId('execution-request-answer-q')
    fireEvent.change(input(), { target: { value: 'Anygarden' } })
    open('task:t')
    expect(screen.queryByRole('textbox', { name: 'Answer' })).toBeNull()
    mocks.items = mocks.items.map((value) => ({ ...value }))
    view.rerender(
      <MemoryRouter>
        <InboxPage />
      </MemoryRouter>,
    )
    open('question:q')
    expect(input()).toHaveValue('Anygarden')
    mocks.items = [question({ question: { ...question().question!, input_revision: 2 } })]
    view.rerender(
      <MemoryRouter>
        <InboxPage />
      </MemoryRouter>,
    )
    expect(input()).toHaveValue('')
    expect(mocks.answer).not.toHaveBeenCalled()
  })

  it('keeps a deep link reachable outside a filter until closed', () => {
    setup('/inbox?item=question%3Aq')
    expect(screen.getByTestId('execution-request-answer-q')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'b' } })
    expect(screen.getByTestId('inbox-item-question:q')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(screen.queryByTestId('inbox-item-question:q')).toBeNull()
  })

  it('keeps cancelled and failed work out of current progress and preserves results', () => {
    mocks.items = [
      task({
        disposition: 'cancelled',
        task: { ...task().task!, result_markdown: 'Saved result before cancellation' },
      }),
      task({ id: 'task:fail', status: 'failed', task: { ...task().task!, status: 'failed' } }),
    ]
    setup()
    state('progress')
    expect(screen.queryByRole('table')).toBeNull()
    state('past')
    expect(screen.getByTestId('inbox-item-task:t')).toHaveTextContent('Cancellation confirmed')
    expect(screen.getByTestId('inbox-item-task:fail')).toHaveTextContent('Failed')
    open('task:t')
    expect(screen.getByText('Saved result before cancellation')).toBeVisible()
  })

  it('excludes read-only and superseded items from my actions', () => {
    mocks.items = [
      question({ current_action: 'read', question: { ...question().question!, can_answer: false } }),
      question({ id: 'question:old', disposition: 'superseded' }),
      task({
        status: 'blocked',
        needs_action: true,
        current_action: 'read',
        task: { ...task().task!, status: 'blocked' },
      }),
    ]
    setup()
    expect(screen.getByTestId('inbox-item-task:t')).toHaveTextContent('Blocked · Needs attention')
    expect(screen.getByTestId('inbox-item-question:q')).toHaveTextContent('Awaiting member')
    open('question:q')
    expect(screen.queryByTestId('execution-request-submit-q')).toBeNull()
    open('question:old')
    expect(screen.queryByTestId('execution-request-submit-q')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /My actions/ }))
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows access loss for unavailable links', () => {
    mocks.items = []
    setup('/inbox?item=question%3Amissing')
    expect(screen.getByText('This item is unavailable or you no longer have access.')).toBeVisible()
  })

  it('shows a task once as it moves from progress to completion [INB-01]', () => {
    mocks.items = [task()]
    const view = setup()
    state('progress')
    expect(screen.getAllByTestId('inbox-item-task:t')).toHaveLength(1)
    mocks.items = [
      task({
        status: 'done',
        task: { ...task().task!, status: 'done', result_version: 1, result_markdown: 'Report reviewed' },
      }),
    ]
    view.rerender(
      <MemoryRouter>
        <InboxPage />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('table')).toBeNull()
    state('past')
    expect(screen.getAllByTestId('inbox-item-task:t')).toHaveLength(1)
    open('task:t')
    expect(screen.getByText('Report reviewed')).toBeVisible()
  })

  it('puts open questions above newer informational items [INB-02]', () => {
    mocks.items = [task({ updated_at: '2026-10-02T00:00:00Z' }), question()]
    setup()
    const first = screen.getByTestId('inbox-item-question:q')
    const info = screen.getByTestId('inbox-item-task:t')
    expect(first.compareDocumentPosition(info) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
