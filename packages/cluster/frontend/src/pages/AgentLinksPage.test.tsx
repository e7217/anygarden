// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { apiFetch } from '@/lib/api'
import { AGENT_ACTION_EVENT, type AgentActionDetail } from '@/lib/agentActions'

vi.mock('@/components/EngineGlyph', () => ({ EngineGlyph: () => null }))
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }))
const authMock = vi.hoisted(() => ({ user: { id: 'u', is_admin: true } }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: authMock.user }) }))
// The create-agent flow is the sidebar's own dialog; here it only has to open.
vi.mock('@/components/SidebarCreateAgentDialog', () => ({
  default: ({ open, onCreated }: { open: boolean; onCreated: (agent: unknown, outcome: unknown) => void }) => open
    ? <div role="dialog" aria-label="create agent"><button type="button" onClick={() => onCreated({ id: 'new', dm_room_id: 'dm-new' }, { roomIds: [], keyFailed: false })}>created</button></div>
    : null,
}))
const roomsMock = vi.hoisted(() => ({ rooms: {} as Record<string, { id: string; name: string; has_updates?: boolean }[]> }))
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ fetchAgentDMs: vi.fn(), createAgentDM: vi.fn(), rooms: roomsMock.rooms, agentDMs: [] }) }))
// The page frame and the xyflow canvas need a real layout engine; the
// stand-ins expose the canvas callbacks as plain buttons.
vi.mock('@/components/PageShell', () => ({
  default: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('@/components/agent-links/AgentLinksCanvas', () => ({
  default: ({ agents, onSelect, onConnect, onOpenSettings, activity, activeEdges, alerts, focusAgent, leadingActions, summary, notices }: {
    agents: { id: string; name: string }[]
    onOpenSettings?: (agentId: string) => void
    leadingActions?: ReactNode
    summary?: ReactNode
    notices?: ReactNode
    onSelect: (selection: { kind: 'agent'; id: string } | null) => void
    onConnect: (from: string, to: string) => void
    activity?: Map<string, { state: string; roomIds: string[] }>
    activeEdges?: { from_agent_id: string; to_agent_id: string }[]
    alerts?: Map<string, { queued_tasks: number }>
    focusAgent?: { id: string; seq: number } | null
  }) => (
    <div data-testid="canvas">
      {summary}
      {leadingActions}
      {notices}
      {agents.map(agent => (
        <button key={agent.id} type="button" onClick={() => onSelect({ kind: 'agent', id: agent.id })}>
          select {agent.name}
        </button>
      ))}
      {onOpenSettings && agents.map(agent => (
        <button key={agent.id} type="button" onClick={() => onOpenSettings(agent.id)}>settings {agent.name}</button>
      ))}
      <p data-testid="canvas-activity">
        {agents.map(agent => `${agent.id}:${activity?.get(agent.id)?.state ?? '-'}`).join(' ')}
      </p>
      <p data-testid="canvas-alerts">{[...(alerts ?? new Map()).entries()].map(([id, a]) => `${id}:${a.queued_tasks}`).join(' ')}</p>
      <p data-testid="canvas-focus">{focusAgent?.id ?? ''}</p>
      <p data-testid="canvas-edges">{(activeEdges ?? []).map(e => `${e.from_agent_id}>${e.to_agent_id}`).join(' ')}</p>
      <button type="button" onClick={() => onConnect('qa', 'coder')}>connect QA to Coder</button>
    </div>
  ),
}))

import AgentLinksPage from './AgentLinksPage'

const fetchMock = vi.mocked(apiFetch)
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const agents = [
  { id: 'coder', name: 'Coder', description: 'Writes code', actual_state: 'running' },
  { id: 'sec', name: 'Security', description: null, actual_state: 'running' },
  { id: 'qa', name: 'QA', description: null, actual_state: 'idle' },
  { id: 'docs', name: 'Docs', description: null, actual_state: 'idle' },
]
function link(id: string, from: string, to: string) {
  return { id, from_agent_id: from, to_agent_id: to, created_at: '', updated_at: '' }
}

function renderPage() {
  return render(<MemoryRouter><AgentLinksPage /></MemoryRouter>)
}

afterEach(() => { cleanup(); vi.resetAllMocks(); roomsMock.rooms = {}; authMock.user = { id: 'u', is_admin: true }; localStorage.clear() })

/** Answers each endpoint the overview reads with a fresh response. */
function serve({ graph, turns = [], edges = [], inbox = [], alerts = [] }: {
  graph: unknown
  turns?: { room_id: string; agent_ids: string[] }[]
  edges?: { chain_id: string; room_id: string; from_agent_id: string; to_agent_id: string }[]
  inbox?: unknown[]
  alerts?: unknown[]
}) {
  fetchMock.mockImplementation(async path => {
    const url = String(path)
    if (url.startsWith('/api/v1/turns/active')) return json(turns)
    if (url.startsWith('/api/v1/peer-chains/active')) return json({ edges })
    if (url.startsWith('/api/v1/inbox')) return json({ items: inbox, projects: [] })
    if (url.startsWith('/api/v1/agent-links/alerts')) return json({ agents: alerts })
    if (url.startsWith('/api/v1/agent-links')) return json(graph)
    return json({}, 404)
  })
}

describe('AgentLinksPage', () => {
  it('offers an admin the create-agent flow when there are no agents', async () => {
    serve({ graph: { agents: [], links: [] } })
    renderPage()
    expect(await screen.findByText('Add your first agent to get started.', { exact: false })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add agent' }))
    const dialog = screen.getByRole('dialog', { name: 'create agent' })
    const graphReads = () => fetchMock.mock.calls.filter(([path]) => String(path) === '/api/v1/agent-links').length
    const before = graphReads()
    fireEvent.click(within(dialog).getByRole('button', { name: 'created' }))
    await waitFor(() => expect(graphReads()).toBeGreaterThan(before))
  })

  it('tells someone who cannot add agents who can', async () => {
    authMock.user = { id: 'u', is_admin: false }
    serve({ graph: { agents: [], links: [] } })
    renderPage()
    expect(await screen.findByText('Once an administrator adds agents', { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add agent' })).not.toBeInTheDocument()
  })

  it('explains links when there are none', async () => {
    fetchMock.mockResolvedValue(json({ agents, links: [] }))
    renderPage()
    expect(await screen.findByTestId('agent-links-empty')).toHaveTextContent('Drag from one agent to another')
    expect(screen.queryByTestId('agent-links-cycles')).not.toBeInTheDocument()
  })

  it('warns about a loop without blocking the map', async () => {
    fetchMock.mockResolvedValue(json({
      agents,
      links: [link('l1', 'coder', 'sec'), link('l2', 'sec', 'qa'), link('l3', 'qa', 'coder'), link('l4', 'coder', 'docs')],
    }))
    renderPage()
    const warning = await screen.findByTestId('agent-links-cycles')
    expect(warning).toHaveTextContent('Coder → Security → QA → Coder')
    expect(screen.getByTestId('canvas')).toBeInTheDocument()
  })

  it('[COL-14] sums up who a selected agent can pull in, without a separate list', async () => {
    fetchMock.mockResolvedValue(json({
      agents,
      links: [link('l1', 'coder', 'sec'), link('l2', 'sec', 'qa'), link('l3', 'docs', 'coder')],
    }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'select Coder' }))
    const details = screen.getByTestId('agent-reach-details')
    expect(details).toHaveTextContent('Following links can involve up to 2 agents · highlighted on the map')
    expect(screen.queryByTestId('agent-reach-list')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'select QA' }))
    expect(screen.getByText('QA has no links, so it answers on its own.')).toBeInTheDocument()
  })

  it('[COL-14] a linked agent\'s name opens that agent and moves the map to it', async () => {
    fetchMock.mockResolvedValue(json({ agents, links: [link('l1', 'coder', 'sec'), link('l3', 'docs', 'coder')] }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'select Coder' }))
    expect(screen.getByTestId('canvas-focus')).toHaveTextContent('')
    fireEvent.click(within(screen.getByTestId('agent-reach-details')).getByRole('button', { name: 'Security' }))

    const details = screen.getByTestId('agent-reach-details')
    expect(within(details).getByRole('heading', { level: 2 })).toHaveTextContent('Security')
    expect(screen.queryByTestId('agent-link-details')).not.toBeInTheDocument()
    expect(screen.getByTestId('canvas-focus')).toHaveTextContent('sec')
  })

  it('[COL-14] deletes a link from its row after confirming', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    fetchMock.mockImplementation(async (_path, init) => init?.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : json({ agents, links: [link('l1', 'coder', 'sec'), link('l3', 'docs', 'coder')] }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'select Coder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete link from Docs' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([path, init]) => init?.method === 'DELETE' && String(path).endsWith('/l3'))).toBe(true))
    expect(confirm).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Delete link to Security' })).toBeInTheDocument()
  })

  it('[COL-14] saves a dragged link immediately without a condition dialog', async () => {
    const created = link('l9', 'qa', 'coder')
    fetchMock.mockImplementation(async (_path, init) => init?.method === 'POST' ? json(created, 201) : json({ agents, links: [] }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'connect QA to Coder' }))
    expect(await screen.findByTestId('agent-link-details')).toHaveTextContent('QA → Coder')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(String(post[1]!.body))).toEqual({ from_agent_id: 'qa', to_agent_id: 'coder' })
  })

  it('keeps failed drops out of the graph and reports the error', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    fetchMock.mockImplementation(async (_path, init) => init?.method === 'POST' ? json({}, 503) : json({ agents, links: [] }))
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'connect QA to Coder' }))
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Could not save the link (503).'))
    expect(screen.queryByTestId('agent-link-details')).not.toBeInTheDocument()
    expect(screen.getByTestId('agent-links-empty')).toBeInTheDocument()
  })

  it('shows a failed load with retry', async () => {
    fetchMock.mockResolvedValue(json({}, 500))
    renderPage()
    expect(await screen.findByText('Could not load agent links (500).')).toBeInTheDocument()
    fetchMock.mockResolvedValue(json({ agents, links: [] }))
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByTestId('canvas')).toBeInTheDocument()
  })

  it('[COL-20] hands each agent\'s alerts to the map', async () => {
    serve({
      graph: { agents, links: [] },
      alerts: [{ agent_id: 'coder', failed_rooms: [], waiting: [], waiting_count: 0, unread_rooms: [], queued_tasks: 2 }],
    })
    renderPage()
    await waitFor(() => expect(screen.getByTestId('canvas-alerts')).toHaveTextContent('coder:2'))
  })

  it('[COL-23] an admin opens an agent\'s settings from the map through the sidebar', async () => {
    serve({ graph: { agents, links: [] } })
    const seen: AgentActionDetail[] = []
    const onAction = (e: Event) => seen.push((e as CustomEvent<AgentActionDetail>).detail)
    window.addEventListener(AGENT_ACTION_EVENT, onAction)
    try {
      renderPage()
      fireEvent.click(await screen.findByRole('button', { name: 'settings Coder' }))
      expect(seen).toEqual([{ agentId: 'coder', action: 'settings' }])
    } finally {
      window.removeEventListener(AGENT_ACTION_EVENT, onAction)
    }
  })

  it('[COL-23] offers no settings to someone who is not an admin', async () => {
    authMock.user = { id: 'u', is_admin: false }
    serve({ graph: { agents, links: [] } })
    renderPage()
    expect(await screen.findByRole('button', { name: 'select Coder' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'settings Coder' })).not.toBeInTheDocument()
  })

  it('[COL-19] marks who is answering and who cannot, and the running questions', async () => {
    roomsMock.rooms = { p: [{ id: 'r1', name: 'release' }, { id: 'r2', name: 'design', has_updates: true }] }
    serve({
      graph: { agents: [...agents.slice(0, 3), { ...agents[3], actual_state: 'running', unavailable_code: 'crashed' }], links: [] },
      turns: [{ room_id: 'r1', agent_ids: ['coder', 'sec'] }],
      edges: [{ chain_id: 'c', room_id: 'r1', from_agent_id: 'coder', to_agent_id: 'sec' }],
    })
    renderPage()
    await waitFor(() => expect(screen.getByTestId('canvas-activity')).toHaveTextContent('coder:busy sec:busy qa:unavailable docs:unavailable'))
    expect(screen.getByTestId('canvas-edges')).toHaveTextContent('coder>sec')

    // #1067 — the summary is a row of counts on the map; each opens its list.
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Running 1' }))
    const runningList = within(screen.getByRole('region', { name: 'Running now' }))
    expect(runningList.getByRole('link', { name: /#release/ })).toHaveAttribute('href', '/rooms/r1')
    expect(runningList.getByText('Coder → Security')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'News 1' }))
    expect(screen.queryByRole('region', { name: 'Running now' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Rooms with news' })).getByRole('link', { name: '#design' })).toHaveAttribute('href', '/rooms/r2')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Rooms with news' })).not.toBeInTheDocument()
  })

  it('[COL-19] puts what needs the person first and links to the inbox', async () => {
    serve({
      graph: { agents, links: [] },
      inbox: [
        { id: 'question:i1', type: 'question', execution_id: 'e1', needs_action: true, current_action: 'answer', task_title: 'Approve the release', task_room_name: 'release', task_href: '/rooms/r1?task=t1', question: { status: 'pending', can_answer: true } },
        { id: 'approval:w1', type: 'approval', execution_id: null, needs_action: true, current_action: 'decide', task_title: 'Morning report', task_room_name: 'ops', task_href: null, action_request: { action: 'create_routine', subject: 'Morning report' } },
        // Waiting on somebody else: the sidebar does not count it either.
        { id: 'approval:w2', type: 'approval', execution_id: null, needs_action: true, current_action: 'read', task_title: 'Scout', task_room_name: 'ops', task_href: null, action_request: { action: 'hire_agent', subject: 'Scout' } },
      ],
    })
    renderPage()
    const chip = await screen.findByRole('button', { name: 'Needs you 2' })
    expect(screen.getByTestId('agent-overview-chips').firstElementChild).toBe(chip)
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    const list = within(screen.getByRole('region', { name: 'Needs you' }))
    expect(list.getByRole('link', { name: /Approve the release/ })).toHaveAttribute('href', '/rooms/r1?task=t1')
    expect(list.getByRole('link', { name: /Create routine: Morning report/ })).toHaveAttribute('href', '/inbox?item=approval%3Aw1')
    expect(list.getByRole('link', { name: 'Open inbox' })).toHaveAttribute('href', '/inbox')
    fireEvent.mouseDown(document.body)
    expect(chip).toHaveAttribute('aria-expanded', 'false')
  })

  it('[COL-19] shows no side panel and no counts when nothing is happening, and details once an agent is picked', async () => {
    serve({ graph: { agents, links: [] } })
    renderPage()
    await screen.findByTestId('canvas')
    expect(screen.queryByTestId('agent-overview-chips')).not.toBeInTheDocument()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hide side panel' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'select Coder' }))
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument()
    expect(screen.getByTestId('agent-reach-details')).toBeInTheDocument()
  })

  it('[COL-21] folds the details panel from the toolbar and opens it again when another agent is picked', async () => {
    serve({ graph: { agents, links: [] } })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'select Coder' }))
    const panel = screen.getByRole('complementary', { name: 'Details' })
    const toggle = screen.getByRole('button', { name: 'Hide side panel' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAttribute('aria-controls', panel.id)

    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Show side panel' })).toHaveAttribute('aria-expanded', 'false')
    expect(panel).toHaveAttribute('data-collapsed')
    expect(localStorage.getItem('anygarden_overview_panel_collapsed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'select Security' }))
    expect(screen.getByRole('complementary', { name: 'Details' })).not.toHaveAttribute('data-collapsed')
    expect(screen.getByRole('button', { name: 'Hide side panel' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('[COL-21] resizes the side panel from the keyboard and keeps the width', async () => {
    serve({ graph: { agents, links: [] } })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'select Coder' }))
    const handle = screen.getByRole('separator', { name: 'Resize side panel' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(localStorage.getItem('anygarden_overview_panel_width')).toBe('336')
    expect(screen.getByRole('complementary', { name: 'Details' }).style.getPropertyValue('--overview-panel-w')).toBe('336px')
  })
})

describe('Shared rail connection controls', () => {
  async function selectSource(postStatus = 201) {
    const outgoing = link('l1', 'coder', 'sec')
    fetchMock.mockImplementation(async (path, init) => {
      if (init?.method === 'POST') return json(postStatus === 201 ? link('l3', 'coder', 'qa') : { detail: 'duplicate' }, postStatus)
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return path === '/api/v1/agent-links' ? json({ agents, links: [outgoing, link('l2', 'qa', 'coder')] }) : json({}, 404)
    })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'select Coder' }))
  }

  it('[COL-14] adds links with only a target picker and prevents self and duplicate choices', async () => {
    await selectSource()
    await screen.findByRole('button', { name: 'Security' })
    expect(screen.queryByTestId('agent-settings-tab-links')).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('agent-reach-details')).getByRole('button', { name: 'Add link' }))
    const dialog = within(await screen.findByRole('dialog'))
    const target = dialog.getByLabelText('Agent it can ask')
    expect(within(target).getByRole('option', { name: 'Security' })).toBeDisabled()
    expect(within(target).getByRole('option', { name: 'Coder' })).toBeDisabled()
    fireEvent.change(target, { target: { value: 'qa' } })
    expect(dialog.queryByRole('textbox')).not.toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Add link' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(String(post[1]!.body))).toEqual({ from_agent_id: 'coder', to_agent_id: 'qa' })
  })
  it('keeps a failed creation open with an actionable duplicate message', async () => {
    await selectSource(409)
    await screen.findByRole('button', { name: 'Security' })
    fireEvent.click(within(screen.getByTestId('agent-reach-details')).getByRole('button', { name: 'Add link' }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.change(dialog.getByLabelText('Agent it can ask'), { target: { value: 'qa' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add link' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('already linked')
  })
  it('[COL-14] deletes the outgoing link after confirmation', async () => {
    await selectSource()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete link to Security' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete link to Security' })).not.toBeInTheDocument())
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/agent-links/l1', { method: 'DELETE' })
  })
})
