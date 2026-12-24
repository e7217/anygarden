// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router-dom'
import { AgentSettings } from './AgentSettingsPage'
import type { Agent, useAgents } from '@/hooks/useAgents'
import { readDraft, setDraftOwner } from '@/lib/agentDrafts'

const confirm = vi.hoisted(() => vi.fn())
const current = vi.hoisted(() => ({ agents_md: 'Initial' }))
vi.mock('@/components/feedback/FeedbackProvider', () => ({ useFeedback: () => ({ confirm }) }))
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ fetchAgentDMs: vi.fn() }) }))
vi.mock('@/components/EngineGlyph', () => ({ EngineGlyph: () => null }))
vi.mock('@/lib/api', () => ({
  apiFetch: async (path: string) => ({
    ok: true,
    json: async () => {
      if (path.endsWith('/master-chat')) return { agent: null, can_designate: true }
      if (path.includes('/workspace?')) return { status: 'not_ready', snapshot: null }
      if (path.endsWith('/a1/rooms')) return [{ room_id: 'room-1', room_name: 'Build' }]
      if (path.endsWith('/room-1/memory')) return { room_name: 'Build', memory_md: 'Initial notes', room_id: 'room-1' }
      return path.endsWith('/a1') ? current : []
    },
  }),
}))

afterEach(() => {
  cleanup()
  setDraftOwner(null)
  current.agents_md = 'Initial'
  vi.clearAllMocks()
})
const agent: Agent = {
  id: 'a1',
  name: 'Developer',
  engine: 'claude-code',
  desired_state: 'running',
  actual_state: 'running',
  restart_policy: 'always',
  agents_md: 'Initial',
}
function setup() {
  setDraftOwner({ id: 'admin', is_admin: true })
  const updateAgent = vi.fn().mockResolvedValue(agent)
  const deleteAgent = vi.fn().mockResolvedValue(undefined)
  const onDeleted = vi.fn()
  const fetchAgentFiles = vi.fn().mockResolvedValue([])
  const store = {
    availableEngines: [],
    updateAgent,
    deleteAgent,
    fetchAgentFiles,
    fetchEngineCatalog: vi.fn().mockResolvedValue(null),
  } as unknown as ReturnType<typeof useAgents>
  const page = (value: Agent) => (
    <MemoryRouter>
      <AgentSettings key={value.id} store={store} agent={value} onDeleted={onDeleted} />
    </MemoryRouter>
  )
  const { rerender } = render(page(agent))
  return { updateAgent, deleteAgent, fetchAgentFiles, onDeleted, change: (next: Agent) => rerender(page(next)) }
}
const open = (id: string) => fireEvent.click(screen.getByTestId('agent-settings-tab-' + id))
const content = () => screen.findByTestId('agent-edit-file-content')

describe('individual agent settings', () => {
  it('opens basic information first and reads identity from the live record', () => {
    const { change, fetchAgentFiles } = setup()
    expect(screen.getByTestId('overview-name-input')).toHaveValue('Developer')
    expect(screen.getAllByTestId(/^agent-settings-tab-/)).toHaveLength(7)
    expect(screen.queryByTestId('agent-settings-tab-model-connection')).toBeNull()
    expect(screen.getByTestId('overview-machine')).not.toBeVisible()
    expect(fetchAgentFiles).not.toHaveBeenCalled()
    change({ ...agent, name: 'Updated', machine_online: false })
    expect(screen.getByTestId('overview-name-input')).toHaveValue('Updated')
    open("runtime")
    expect(screen.getByText('unreachable')).toBeVisible()
  })
  it('separates permission controls from identity and saves the context option', () => {
    const { updateAgent } = setup()
    expect(screen.getByTestId('overview-permission-select')).not.toBeVisible()
    open('permissions')
    expect(screen.getByTestId('overview-permission-select')).toBeVisible()
    expect(screen.getByTestId('overview-name-input')).not.toBeVisible()
    fireEvent.click(screen.getByTestId('agent-settings-context-window-opt-out'))
    expect(updateAgent).toHaveBeenCalledWith('a1', { context_window_opt_out: true, context_window_opt_out_set: true })
  })
  it('retains unsaved room notes while visiting another settings section', async () => {
    setup()
    open('memory')
    const item = await screen.findByRole('option', { name: /Build/ })
    fireEvent.change(item.parentElement!, { target: { value: 'room-1' } })
    const notes = await screen.findByDisplayValue('Initial notes')
    fireEvent.change(notes, { target: { value: 'not yet saved' } })
    open('permissions')
    open('memory')
    expect(notes).toBeVisible()
    expect(notes).toHaveValue('not yet saved')
  })
  it('keeps visited panels mounted, isolates drafts by ID and clears a saved draft', async () => {
    const { change, updateAgent } = setup()
    open('workspace')
    const editor = await content()
    fireEvent.change(editor, { target: { value: 'Dev draft' } })
    open('permissions')
    expect(editor).not.toBeVisible()
    open('workspace')
    expect(await content()).toHaveValue('Dev draft')
    change({ ...agent, id: 'a2', agents_md: 'Review' })
    open('workspace')
    expect(await content()).toHaveValue('Review')
    fireEvent.change(await content(), { target: { value: 'Reviewer draft' } })
    change(agent)
    open('workspace')
    expect(await content()).toHaveValue('Dev draft')
    fireEvent.click(screen.getByTestId('agent-edit-save'))
    await waitFor(() => expect(updateAgent).toHaveBeenCalledWith('a1', { agents_md: 'Dev draft', agents_md_set: true }))
    await waitFor(() => expect(readDraft('a1')).toBeUndefined())
    expect(readDraft('a2')?.edits[0].content).toBe('Reviewer draft')
  })
  it('keeps a conflicting draft available for copying and prevents a stale save', async () => {
    const { updateAgent } = setup()
    open('workspace')
    fireEvent.change(await content(), { target: { value: 'mine' } })
    current.agents_md = 'another edit'
    fireEvent.click(screen.getByTestId('agent-edit-save'))
    expect(await screen.findByRole('alert')).toHaveTextContent('AGENTS.md')
    expect(await content()).toHaveValue('mine')
    expect(screen.getByTestId('agent-edit-save')).toBeDisabled()
    expect(updateAgent).not.toHaveBeenCalled()
    confirm.mockResolvedValueOnce(true)
    fireEvent.click(screen.getByText('Discard changes'))
    await waitFor(() => expect(screen.getByTestId('agent-edit-file-content')).toHaveValue('another edit'))
    expect(readDraft('a1')).toBeUndefined()
  })
  it('prevents writes while the machine is offline and allows a retry after a failed save', async () => {
    const { change, updateAgent } = setup()
    open('workspace')
    fireEvent.change(await content(), { target: { value: 'draft' } })
    change({ ...agent, instructions_mode: 'disk_offline' })
    const save = screen.getByTestId('agent-edit-save')
    expect(save).toBeDisabled()
    expect(await content()).toHaveAttribute('readonly')
    change(agent)
    updateAgent.mockRejectedValueOnce(new Error('unavailable'))
    fireEvent.click(save)
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable')
    expect(await content()).toHaveValue('draft')
    fireEvent.click(save)
    await waitFor(() => expect(readDraft('a1')).toBeUndefined())
    expect(updateAgent).toHaveBeenCalledTimes(2)
  })
  it('retries a failed name edit with the requested name', async () => {
    const { updateAgent } = setup()
    updateAgent.mockRejectedValueOnce(new Error('offline'))
    const input = screen.getByTestId('overview-name-input')
    fireEvent.change(input, { target: { value: 'Builder' } })
    fireEvent.blur(input)
    fireEvent.click(await screen.findByText('Try again'))
    expect(updateAgent).toHaveBeenNthCalledWith(2, 'a1', { name: 'Builder' })
  })
  it('only deletes from management after confirmation and stays open on failure', async () => {
    const { deleteAgent, onDeleted } = setup()
    expect(screen.queryByTestId('agent-settings-delete')).toBeNull()
    open('manage')
    const del = screen.getByTestId('agent-settings-delete')
    confirm.mockResolvedValueOnce(false).mockResolvedValue(true)
    fireEvent.click(del)
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(deleteAgent).not.toHaveBeenCalled()
    deleteAgent.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(del)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be deleted')
    expect(onDeleted).not.toHaveBeenCalled()
    fireEvent.click(del)
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
  })
})
