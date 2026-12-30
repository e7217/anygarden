// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { MasterChatInfo } from '@/lib/masterChat'

const fetchMasterChat = vi.fn<() => Promise<MasterChatInfo | null>>()
const designateMaster = vi.fn<(id: string | null) => Promise<MasterChatInfo>>()
vi.mock('@/lib/masterChat', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/masterChat')>()),
  fetchMasterChat: () => fetchMasterChat(),
  designateMaster: (id: string | null) => designateMaster(id),
}))

import MasterDesignation from './MasterDesignation'

const OTHER = { id: 'b', name: 'Other', engine: 'codex', avatar_kind: null, avatar_value: null }
const SELF = { ...OTHER, id: 'a', name: 'Guide' }

function renderPanel(agent: { id: string; name: string; workspace_tools: boolean; permission_level: string | null } = { id: 'a', name: 'Guide', workspace_tools: false, permission_level: null }) {
  const updateAgent = vi.fn().mockResolvedValue({})
  render(<dl><MasterDesignation agent={agent} updateAgent={updateAgent} /></dl>)
  return updateAgent
}

beforeEach(() => {
  fetchMasterChat.mockReset()
  designateMaster.mockReset()
})
afterEach(() => cleanup())

describe('[AGT-13] MasterDesignation', () => {
  const open = async () => fireEvent.click(await screen.findByTestId('overview-master-set'))

  it('changes nothing until it is confirmed, with the focus on Cancel', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    await open()
    const dialog = await screen.findByRole('dialog', { name: 'Make Guide the master?' })
    expect(dialog).toHaveTextContent('Every signed-in user')
    expect(dialog).toHaveTextContent('every file and command')
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    await waitFor(() => expect(cancel).toHaveFocus())
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('overview-master-set')).toHaveFocus()
    expect(updateAgent).not.toHaveBeenCalled()
    expect(designateMaster).not.toHaveBeenCalled()
  })

  it('raises the permissions before designating', async () => {
    fetchMasterChat.mockResolvedValue({ agent: OTHER, room_id: null, can_designate: true })
    designateMaster.mockResolvedValue({ agent: SELF, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    expect(await screen.findByTestId('overview-master-set')).toHaveTextContent('Other')
    await open()
    fireEvent.click(await screen.findByTestId('overview-master-raise'))

    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith('a'))
    expect(updateAgent).toHaveBeenCalledWith('a', {
      workspace_tools: true, workspace_tools_set: true,
      permission_level: 'trusted', permission_level_set: true,
    })
    expect(updateAgent.mock.invocationCallOrder[0]).toBeLessThan(designateMaster.mock.invocationCallOrder[0])
    const clear = await screen.findByTestId('overview-master-clear')
    await waitFor(() => expect(clear).toHaveFocus())
  })

  it('leaves the permissions alone when asked to', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    designateMaster.mockResolvedValue({ agent: SELF, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    await open()
    fireEvent.click(await screen.findByTestId('overview-master-keep'))
    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith('a'))
    expect(updateAgent).not.toHaveBeenCalled()
  })

  it('still confirms for an agent that already has both permissions', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    designateMaster.mockResolvedValue({ agent: SELF, room_id: null, can_designate: true })
    const updateAgent = renderPanel({ id: 'a', name: 'Guide', workspace_tools: true, permission_level: 'trusted' })
    await open()
    expect(await screen.findByRole('dialog')).toHaveTextContent('can already use every file')
    expect(screen.queryByTestId('overview-master-raise')).not.toBeInTheDocument()
    expect(designateMaster).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Set' }))
    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith('a'))
    expect(updateAgent).not.toHaveBeenCalled()
  })

  it('names only the tools when the computer access is already there', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    renderPanel({ id: 'a', name: 'Guide', workspace_tools: false, permission_level: 'trusted' })
    await open()
    expect(await screen.findByTestId('overview-master-raise')).toHaveTextContent('Turn on tools and set')
    expect(screen.getByRole('dialog')).toHaveTextContent('Workspace tools let it change rooms')
  })

  it('does not designate when the permissions fail', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    updateAgent.mockRejectedValueOnce(new Error('403'))
    await open()
    fireEvent.click(await screen.findByTestId('overview-master-raise'))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(designateMaster).not.toHaveBeenCalled()
  })

  it('explains a partial failure when permission changes were already applied', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    designateMaster.mockRejectedValueOnce(new Error('offline'))
    renderPanel()
    await open()
    fireEvent.click(await screen.findByTestId('overview-master-raise'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Permissions changed')
  })

  it('does not treat an unavailable master as unassigned and recovers on retry', async () => {
    fetchMasterChat.mockResolvedValueOnce(null).mockResolvedValue({ agent: OTHER, room_id: null, can_designate: true })
    renderPanel()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check')
    expect(screen.queryByTestId('overview-master-set')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('overview-master-set')).toHaveTextContent('Other')
  })

  it('clears the master', async () => {
    fetchMasterChat.mockResolvedValue({ agent: SELF, room_id: null, can_designate: true })
    designateMaster.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    renderPanel({ id: 'a', name: 'Guide', workspace_tools: true, permission_level: 'trusted' })
    fireEvent.click(await screen.findByTestId('overview-master-clear'))
    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith(null))
    expect(await screen.findByTestId('overview-master-set')).toBeInTheDocument()
  })
})
