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

function renderPanel(agent = { id: 'a', workspace_tools: false, permission_level: null as string | null }) {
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
  it('applies the recommended tool settings before designating', async () => {
    fetchMasterChat.mockResolvedValue({ agent: OTHER, room_id: null, can_designate: true })
    designateMaster.mockResolvedValue({ agent: SELF, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    const button = await screen.findByTestId('overview-master-set')
    expect(button).toHaveTextContent('Other')
    fireEvent.click(button)

    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith('a'))
    expect(updateAgent).toHaveBeenCalledWith('a', {
      workspace_tools: true, workspace_tools_set: true,
      permission_level: 'trusted', permission_level_set: true,
    })
    expect(updateAgent.mock.invocationCallOrder[0]).toBeLessThan(designateMaster.mock.invocationCallOrder[0])
    expect(await screen.findByTestId('overview-master-clear')).toBeInTheDocument()
  })

  it('leaves the tools alone when the box is cleared', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    designateMaster.mockResolvedValue({ agent: SELF, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    fireEvent.click(await screen.findByTestId('overview-master-recommended'))
    fireEvent.click(screen.getByTestId('overview-master-set'))
    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith('a'))
    expect(updateAgent).not.toHaveBeenCalled()
  })

  it('does not designate when the tool settings fail', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    const updateAgent = renderPanel()
    updateAgent.mockRejectedValueOnce(new Error('403'))
    fireEvent.click(await screen.findByTestId('overview-master-set'))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(designateMaster).not.toHaveBeenCalled()
  })

  it('explains a partial failure when permission changes were already applied', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    designateMaster.mockRejectedValueOnce(new Error('offline'))
    renderPanel()
    const toggle = await screen.findByTestId('overview-master-recommended')
    expect(screen.getByText(/will not undo/)).toBeVisible()
    fireEvent.click(toggle)
    expect(screen.queryByText(/will not undo/)).not.toBeInTheDocument()
    fireEvent.click(toggle)
    fireEvent.click(screen.getByTestId('overview-master-set'))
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
    renderPanel({ id: 'a', workspace_tools: true, permission_level: 'trusted' })
    fireEvent.click(await screen.findByTestId('overview-master-clear'))
    await waitFor(() => expect(designateMaster).toHaveBeenCalledWith(null))
    expect(await screen.findByTestId('overview-master-set')).toBeInTheDocument()
  })
})
