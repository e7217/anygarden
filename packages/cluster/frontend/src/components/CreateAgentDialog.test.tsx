// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { useMemo, useState } from 'react'
import CreateAgentDialog, { defaultEngine } from './CreateAgentDialog'
import type { Agent } from '@/hooks/useAgents'

const mocks = vi.hoisted(() => ({ discover: vi.fn(), apiFetch: vi.fn() }))
vi.mock('@/lib/api', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('@/lib/engineEndpoints', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/engineEndpoints')>(),
  discoverEndpointModels: mocks.discover,
}))

afterEach(cleanup)
beforeEach(() => {
  mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => [{ engine: 'codex-cli', auth_status: 'chatgpt' }] })
})

const createButton = () => screen.getByRole('button', { name: 'Create and chat' })
const openDetails = () => fireEvent.click(screen.getByRole('button', { name: 'Change' }))
const fillName = (value = 'Reviewer') => fireEvent.change(screen.getByLabelText('Name'), { target: { value } })
const summary = () => screen.getByTestId('create-agent-summary')

function setup(overrides: Partial<React.ComponentProps<typeof CreateAgentDialog>> = {}) {
  const agent = { id: 'new-agent', name: 'Reviewer', engine: 'codex-cli' } as Agent
  const props: React.ComponentProps<typeof CreateAgentDialog> = {
    open: true, onOpenChange: vi.fn(), machineId: 'chosen-machine', machineName: 'Studio',
    engines: [{ engine: 'codex-cli' }], availableEngines: [],
    projects: [{ id: 'project', name: 'Development' }],
    roomsByProject: { project: [
      { id: 'channel', name: 'Engineering', project_id: 'project', is_dm: false },
      { id: 'room', name: 'Review', project_id: 'project', parent_room_id: 'channel', is_dm: false },
      { id: 'dm', name: 'Private agent', project_id: null, is_dm: true },
    ] },
    createAgent: vi.fn().mockResolvedValue(agent),
    fetchEngineCatalog: vi.fn().mockResolvedValue(null), onCreated: vi.fn(),
    ...overrides,
  }
  render(<CreateAgentDialog {...props} />)
  return { props, agent }
}

it('sends role, permission, room membership, and the selected machine together', async () => {
  const { props, agent } = setup()
  fillName()
  openDetails()
  fireEvent.change(screen.getByLabelText('Agent description'), { target: { value: 'Reviews pull requests' } })
  fireEvent.change(screen.getByLabelText('Agent permission tier'), { target: { value: 'restricted' } })
  fireEvent.click(screen.getByLabelText('# Engineering'))
  fireEvent.click(screen.getByLabelText('↳ Review'))
  expect(screen.queryByLabelText('Private agent')).toBeNull()
  fireEvent.change(screen.getByLabelText('Instructions (AGENTS.md)'), { target: { value: 'Review before making edits.' } })
  fireEvent.click(createButton())
  await waitFor(() => expect(props.createAgent).toHaveBeenCalledWith({
    name: 'Reviewer', description: 'Reviews pull requests', engine: 'codex-cli',
    request_id: expect.any(String),
    machine_id: 'chosen-machine', permission_level: 'restricted',
    agents_md: 'Review before making edits.', rooms: ['channel', 'room'],
  }))
  expect(props.onCreated).toHaveBeenCalledWith(agent, { roomIds: ['channel', 'room'], keyFailed: false })
  expect(props.onOpenChange).toHaveBeenCalledWith(false)
})

it('does not report an empty room list while loading', () => {
  setup({ projects: [], roomsByProject: {}, roomsStatus: 'loading' })
  openDetails()
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
})

it('offers a retry when shared rooms cannot be loaded', () => {
  const onRetryRooms = vi.fn().mockResolvedValue(undefined)
  setup({ projects: [], roomsByProject: {}, roomsStatus: 'error', onRetryRooms })
  openDetails()
  expect(screen.getByRole('alert')).toHaveTextContent('Rooms could not be loaded')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(onRetryRooms).toHaveBeenCalledOnce()
})

it('retains the completed form on a rejected creation so it can be corrected', async () => {
  const createAgent = vi.fn().mockRejectedValue(new Error('Selected machine must be online and connected'))
  const { props } = setup({ createAgent })
  fillName()
  openDetails()
  fireEvent.change(screen.getByLabelText('Agent description'), { target: { value: 'Reviews changes' } })
  fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
  fireEvent.click(createButton())
  expect(await screen.findByRole('alert')).toHaveTextContent('Selected machine must be online and connected')
  expect(screen.getByLabelText('Agent description')).toHaveValue('Reviews changes')
  expect(createButton()).toBeEnabled()
  expect(props.onCreated).not.toHaveBeenCalled()
})

it('reuses the same request id after an uncertain create response, including edited retries', async () => {
  const createAgent = vi.fn().mockRejectedValue(new Error('Network error'))
  setup({ createAgent })
  fillName()
  fireEvent.click(createButton())
  await screen.findByRole('alert')
  const key = createAgent.mock.calls[0][0].request_id
  expect(key).toMatch(/^[0-9a-f-]{36}$/)
  fireEvent.change(screen.getByLabelText('Agent description'), { target: { value: 'Changed after timeout' } })
  fireEvent.click(createButton())
  await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(2))
  expect(createAgent.mock.calls[1][0].request_id).toBe(key)
})

const catalog = {
  engine: 'codex-cli', default_model: 'gpt-6-sol', reasoning_levels: ['high', 'ultra'],
  models: [
    { id: 'gpt-6-sol', label: 'Sol', reasoning_levels: ['high', 'ultra'] },
    { id: 'gpt-6-luna', label: 'Luna', reasoning_levels: ['high'] },
  ],
}

it.each(['ultra', 'high'])('keeps only reasoning supported after switching models: %s', async effort => {
  const { props } = setup({ fetchEngineCatalog: vi.fn().mockResolvedValue(catalog) })
  fillName()
  openDetails()
  fireEvent.change(await screen.findByLabelText('Reasoning Effort'), { target: { value: effort } })
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-6-luna' } })
  expect(screen.getByLabelText('Reasoning Effort')).toHaveValue(effort === 'high' ? 'high' : '')
  fireEvent.click(createButton())
  await waitFor(() => expect(props.createAgent).toHaveBeenCalledOnce())
  expect(vi.mocked(props.createAgent).mock.calls[0][0].reasoning_effort).toBe(effort === 'high' ? 'high' : undefined)
})

it('ignores a direct model lookup that finishes after switching back to native Pi', async () => {
  let resolve!: (value: { models: { id: string }[]; reachable_from: string }) => void
  mocks.discover.mockReturnValue(new Promise(done => { resolve = done }))
  setup({ engines: [{ engine: 'pi-cli' }] })
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'direct' } })
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://localhost:8000/v1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Load models' }))
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'native' } })
  await act(async () => { resolve({ models: [{ id: 'stale-model' }], reachable_from: 'server' }) })
  expect(screen.getByLabelText('Model (required)')).toHaveValue('')
})

it('ignores an old endpoint lookup after its URL changes', async () => {
  let resolve!: (value: { models: { id: string }[]; reachable_from: string }) => void
  mocks.discover.mockReturnValue(new Promise(done => { resolve = done }))
  setup({ engines: [{ engine: 'pi-cli' }] })
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'direct' } })
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://old-server/v1' } })
  fireEvent.click(screen.getByRole('button', { name: 'Load models' }))
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://new-server/v1' } })
  await act(async () => { resolve({ models: [{ id: 'old-server-model' }], reachable_from: 'server' }) })
  expect(screen.getByLabelText('Model (required)')).toHaveValue('')
  expect(screen.getByRole('button', { name: 'Load models' })).toBeEnabled()
  expect(screen.queryByRole('status')).toBeNull()
})

it('asks only for a name and creates on Enter [AGT-14]', async () => {
  const { props, agent } = setup({ thisComputer: true })
  // One field, one summary, one way to change it: no standing help text.
  expect(screen.getAllByRole('textbox')).toHaveLength(1)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(summary()).toHaveTextContent('Codex · Default model · This computer · Standard permissions')
  expect(screen.getByRole('dialog').querySelectorAll('p')).toHaveLength(1)
  expect(createButton()).toBeDisabled()
  fillName()
  // Enter that only commits a Korean syllable must not submit.
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter', isComposing: true })
  expect(props.createAgent).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' })
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith(agent, { roomIds: [], keyFailed: false }))
  expect(props.createAgent).toHaveBeenCalledOnce()
})

it('keeps hidden choices and shows them in the summary', () => {
  setup()
  openDetails()
  fireEvent.change(screen.getByLabelText('Agent permission tier'), { target: { value: 'trusted' } })
  const warning = 'Can access host information and commands. Use with care.'
  fireEvent.click(screen.getByLabelText('# Engineering'))
  fireEvent.click(screen.getByLabelText('↳ Review'))
  fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
  expect(summary()).toHaveTextContent('Codex · Default model · Studio · Trusted permissions · Joins 2 rooms')
  // The risk stays on screen after the choice is folded away.
  expect(screen.getByText(warning)).toBeInTheDocument()
  openDetails()
  expect(screen.getByLabelText('Agent permission tier')).toHaveValue('trusted')
})

it('asks for a Pi provider and model without opening the details', () => {
  setup({ engines: [{ engine: 'pi-cli' }] })
  fillName()
  expect(createButton()).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Provider ID'), { target: { value: 'zai' } })
  fireEvent.change(screen.getByLabelText('Model (required)'), { target: { value: 'glm-5.3-flash' } })
  expect(createButton()).toBeEnabled()
  expect(summary()).toHaveTextContent('Pi · glm-5.3-flash · Studio')
})

it.each([
  ['none', 'Run codex login on Studio to get answers.'],
  ['unknown', 'Codex sign-in on Studio is not confirmed.'],
])('says what to do when Codex sign-in is %s, without blocking [AGT-14]', async (auth_status, text) => {
  mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => [{ engine: 'codex-cli', auth_status }] })
  setup()
  fillName()
  expect(await screen.findByTestId('codex-login-status')).toHaveTextContent(text)
  expect(mocks.apiFetch).toHaveBeenCalledWith('/api/v1/machines/chosen-machine/engines')
  expect(createButton()).toBeEnabled()
})

it('says nothing about a Codex that is signed in', async () => {
  setup()
  await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled())
  await act(async () => {})
  expect(screen.queryByTestId('codex-login-status')).toBeNull()
})

it('starts on an engine that can answer: signed in, then Codex, never a deprecated one', () => {
  const none = new Set<string>()
  expect(defaultEngine([{ engine: 'pi-cli' }, { engine: 'codex-cli', auth_status: 'chatgpt' }], none)).toBe('codex-cli')
  expect(defaultEngine([{ engine: 'pi-cli' }, { engine: 'codex-cli', auth_status: 'none' }], none)).toBe('codex-cli')
  expect(defaultEngine([{ engine: 'codex-cli', auth_status: 'chatgpt' }, { engine: 'pi-cli' }], new Set(['codex-cli']))).toBe('pi-cli')
  expect(defaultEngine([], none)).toBe('')
})

it('shows how to install an engine instead of a summary when there is none', () => {
  setup({ engines: [] })
  expect(screen.getByTestId('engine-setup-hint')).toBeInTheDocument()
  expect(screen.queryByTestId('create-agent-summary')).toBeNull()
  fillName()
  expect(createButton()).toBeDisabled()
})

it('opens the details when the room it was opened from cannot be loaded', () => {
  setup({ projects: [], roomsByProject: {}, roomsStatus: 'error', onRetryRooms: vi.fn(), initialRoomIds: ['room'] })
  expect(screen.getByRole('alert')).toHaveTextContent('Rooms could not be loaded')
})

it.each(['button', 'close', 'escape'])('leads to settings, not to a second agent, when the key was not stored: %s [AGT-14]', async way => {
  mocks.discover.mockResolvedValue({ models: [], reachable_from: 'server' })
  const { props, agent } = setup({ engines: [{ engine: 'pi-cli' }] })
  mocks.apiFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({ detail: 'vault down' }) })
  fillName()
  fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'direct' } })
  fireEvent.change(screen.getByLabelText('Provider ID'), { target: { value: 'local' } })
  fireEvent.change(screen.getByLabelText('Model (required)'), { target: { value: 'm' } })
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://localhost:8000/v1' } })
  fireEvent.change(screen.getByLabelText('Authentication'), { target: { value: 'key' } })
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-1' } })
  fireEvent.click(createButton())
  expect(await screen.findByRole('alert')).toHaveTextContent('vault down')
  expect(screen.queryByRole('button', { name: 'Create and chat' })).toBeNull()
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' })
  if (way === 'escape') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  else fireEvent.click(screen.getByRole('button', { name: way === 'button' ? 'Open agent settings' : 'Close' }))
  expect(props.createAgent).toHaveBeenCalledOnce()
  expect(props.onCreated).toHaveBeenCalledWith(agent, { roomIds: [], keyFailed: true })
})

it('keeps the draft when the admin switches machines in the picker', async () => {
  function Harness() {
    const [machineId, setMachineId] = useState('m1')
    const engines = useMemo(() => machineId === 'm1' ? [{ engine: 'codex-cli' }] : [{ engine: 'claude-code' }], [machineId])
    return <CreateAgentDialog open onOpenChange={vi.fn()} machineId={machineId} machineName={machineId === 'm1' ? 'Studio' : 'Laptop'}
      machineOptions={[{ id: 'm1', name: 'Studio' }, { id: 'm2', name: 'Laptop' }]} onMachineChange={setMachineId}
      engines={engines} availableEngines={[]} projects={[]} roomsByProject={{}}
      createAgent={createAgent} fetchEngineCatalog={vi.fn().mockResolvedValue(null)} onCreated={vi.fn()} />
  }
  const createAgent = vi.fn().mockResolvedValue({ id: 'a', name: 'Reviewer' } as Agent)
  render(<Harness />)
  expect(screen.getByRole('heading', { name: 'Create Agent' })).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Reviewer' } })
  fireEvent.change(screen.getByLabelText('Machine'), { target: { value: 'm2' } })
  expect(screen.getByLabelText('Name')).toHaveValue('Reviewer')
  openDetails()
  expect(screen.getByLabelText('Engine')).toHaveValue('claude-code')
  fireEvent.click(createButton())
  await waitFor(() => expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({ machine_id: 'm2', engine: 'claude-code' })))
})

it('hides the machine picker when only one machine is offered', () => {
  setup({ machineOptions: [{ id: 'chosen-machine', name: 'Studio' }] })
  expect(screen.queryByLabelText('Machine')).toBeNull()
})

it('starts with the room it was opened from as a membership (#902)', async () => {
  const { props } = setup({ initialRoomIds: ['room'] })
  fillName()
  expect(summary()).toHaveTextContent('Joins #Review')
  openDetails()
  expect(screen.getByLabelText('↳ Review')).toBeChecked()
  expect(screen.getByLabelText('# Engineering')).not.toBeChecked()
  fireEvent.click(createButton())
  await waitFor(() => expect(props.createAgent).toHaveBeenCalledWith(expect.objectContaining({ rooms: ['room'] })))
})

it('does not join a DM it was opened from (#902)', async () => {
  const { props } = setup({ initialRoomIds: ['dm'] })
  fillName()
  fireEvent.click(createButton())
  await waitFor(() => expect(props.createAgent).toHaveBeenCalledWith(expect.objectContaining({ rooms: [] })))
})

it('keeps a Pi setup while another machine\'s engines load, and waits for them [AGT-14]', async () => {
  const engines = [{ engine: 'codex-cli' }, { engine: 'pi-cli' }]
  const base = {
    open: true, onOpenChange: vi.fn(), machineName: 'Studio', availableEngines: [], projects: [], roomsByProject: {},
    createAgent: vi.fn(), fetchEngineCatalog: vi.fn().mockResolvedValue(null), onCreated: vi.fn(),
  }
  const { rerender } = render(<CreateAgentDialog {...base} machineId="m1" engines={engines} />)
  fillName()
  openDetails()
  fireEvent.change(screen.getByLabelText('Engine'), { target: { value: 'pi-cli' } })
  fireEvent.change(screen.getByLabelText('Provider ID'), { target: { value: 'local' } })
  fireEvent.change(screen.getByLabelText('Model (required)'), { target: { value: 'm' } })
  expect(createButton()).toBeEnabled()
  rerender(<CreateAgentDialog {...base} machineId="m2" engines={[]} enginesLoading />)
  expect(createButton()).toBeDisabled()
  rerender(<CreateAgentDialog {...base} machineId="m2" engines={[...engines]} />)
  expect(screen.getByLabelText('Engine')).toHaveValue('pi-cli')
  expect(screen.getByLabelText('Provider ID')).toHaveValue('local')
  expect(screen.getByLabelText('Model (required)')).toHaveValue('m')
  expect(createButton()).toBeEnabled()
})

it('offers a retry, not an install command, when the engines could not be read', () => {
  const onReloadEngines = vi.fn()
  setup({ engines: [], enginesFailed: true, onReloadEngines })
  expect(screen.getByRole('alert')).toHaveTextContent('Could not load')
  expect(screen.queryByTestId('engine-setup-hint')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(onReloadEngines).toHaveBeenCalledOnce()
})

it('waits for the room it was opened from instead of creating the agent outside it', () => {
  const { props } = setup({ projects: [], roomsByProject: {}, roomsStatus: 'loading', initialRoomIds: ['room'] })
  fillName()
  expect(screen.getByRole('status')).toHaveTextContent('Loading rooms')
  expect(createButton()).toBeDisabled()
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Enter' })
  expect(props.createAgent).not.toHaveBeenCalled()
})

it('names this computer mid-sentence in the sign-in line', async () => {
  mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => [{ engine: 'codex-cli', auth_status: 'none' }] })
  setup({ thisComputer: true })
  expect(await screen.findByText('Run codex login on this computer to get answers.')).toBeInTheDocument()
})
