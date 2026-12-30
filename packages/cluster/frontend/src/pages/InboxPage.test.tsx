// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import InboxPage from './InboxPage'
import type { InboxItem } from '@/hooks/useProjectInbox'
import type { WorkspaceAction } from '@/lib/workspaceActions'

const api = vi.hoisted(() => ({ getWorkspaceAction: vi.fn(), decideWorkspaceAction: vi.fn() }))
vi.mock('@/lib/workspaceActions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspaceActions')>()),
  ...api,
}))
function action(): WorkspaceAction {
  return {
    id: 'w', room_id: 'room', agent_id: 'agent-1', action: 'create_routine', summary: 'Create a routine {"agent_id": "agent-1"}',
    params: {
      agent_id: 'agent-1', title: 'Morning report', spec: 'Summarise', trigger_type: 'cron',
      trigger_config: { cron: '0 9 * * *', timezone: 'Asia/Seoul' }, report_room_id: 'room-2',
    },
    status: 'pending', result: null, error: null, admin_only: false, can_decide: true, can_reject: true,
    subject: 'Morning report', names: { 'agent-1': 'Ops', 'room-2': 'Reports' }, expires_at: '2026-10-27T05:00:00Z',
  }
}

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
/** Work that lives in a room: no execution, and no project in a direct chat. */
function roomItem(overrides: Partial<InboxItem>): InboxItem {
  return {
    ...question(),
    project_id: null,
    project_name: null,
    execution_id: null,
    operating_room_id: null,
    operating_room_name: null,
    question: undefined,
    task_href: null,
    source_href: '/rooms/room?message=m1',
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

describe('work from rooms', () => {
  it('[INB-07] shows a room task without project-execution actions', () => {
    mocks.items = [roomItem({ ...task(), project_id: null, project_name: null, execution_id: null,
      operating_room_id: null, operating_room_name: null, source_href: '/rooms/room?message=m1' })]
    setup()
    expect(screen.getByTestId('inbox-item-task:t')).toHaveTextContent('Review report')
    fireEvent.change(screen.getByLabelText('Search title, project or room'), { target: { value: 'research' } })
    open('task:t')
    const details = screen.getByTestId('inbox-content-task:t')
    expect(within(details).getByRole('link', { name: 'Open in room' })).toHaveAttribute('href', '/rooms/room?message=m1')
    expect(details).not.toHaveTextContent('Open operating room')
    expect(details).not.toHaveTextContent('null')
    expect(screen.getByRole('button', { name: /My actions/ })).toHaveTextContent('0')
  })

  it('[INB-08] sends the person to the thread to answer a room question', () => {
    mocks.items = [roomItem({
      id: 'question:r', task_href: '/inbox?item=task%3At',
      room_question: { question: 'Which version?', answer: null, requester_agent_id: 'a', assignee_display_name: 'Writer' },
    })]
    setup()
    expect(screen.getByRole('button', { name: /My actions/ })).toHaveTextContent('1')
    expect(screen.getByTestId('inbox-item-question:r')).toHaveTextContent('Answer needed')
    open('question:r')
    const details = screen.getByTestId('inbox-content-question:r')
    expect(details).toHaveTextContent('Which version?')
    expect(details).toHaveTextContent('Writer')
    expect(within(details).getByRole('link', { name: 'Reply in room' })).toHaveAttribute('href', '/rooms/room?message=m1')
    expect(within(details).queryByRole('textbox')).toBeNull()
  })

  it('[INB-09] names an approval by what it does and decides it in place', async () => {
    api.getWorkspaceAction.mockResolvedValue(action())
    const { names: _names, subject: _subject, ...decided } = action()
    api.decideWorkspaceAction.mockResolvedValue({ ...decided, status: 'rejected', can_decide: false, can_reject: false })
    mocks.items = [roomItem({
      id: 'approval:w', type: 'approval', task_id: null, task_title: 'Morning report', current_action: 'decide',
      action_request: { id: 'w', action: 'create_routine', subject: 'Morning report', assignee_display_name: 'Ops' },
    })]
    setup()
    const row = screen.getByTestId('inbox-item-approval:w')
    expect(row).toHaveTextContent('Create routine: Morning report')
    expect(row).toHaveTextContent('Approval needed')
    open('approval:w')
    const details = screen.getByTestId('inbox-content-approval:w')
    await within(details).findByRole('button', { name: 'Reject' })
    const summary = within(details).getByTestId('draft-summary-routine')
    expect(summary).toHaveTextContent('Ops')
    expect(summary).toHaveTextContent('# Reports')
    expect(summary).not.toHaveTextContent('agent-1')
    expect(within(details).queryByRole('button', { name: 'Edit in form' })).toBeNull()

    fireEvent.click(within(details).getByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
    expect(api.decideWorkspaceAction).toHaveBeenCalledWith('w', 'reject')
    expect(within(details).queryByRole('button', { name: 'Reject' })).toBeNull()
    expect(summary).toHaveTextContent('Ops')
  })
})
