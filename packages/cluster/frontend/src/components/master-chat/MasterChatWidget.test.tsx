// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import type { MasterChatInfo } from '@/lib/masterChat'

const fetchMasterChat = vi.fn<() => Promise<MasterChatInfo | null>>()
const openMasterRoom = vi.fn<() => Promise<string>>()
vi.mock('@/lib/masterChat', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/masterChat')>()),
  fetchMasterChat: () => fetchMasterChat(),
  openMasterRoom: () => openMasterRoom(),
}))
vi.mock('@/components/EngineGlyph', () => ({ EngineGlyph: () => null }))
vi.mock('@/lib/authStorage', () => ({ getAuthToken: () => 'token' }))
vi.mock('./MasterChatConversation', () => ({
  default: ({ roomId }: { roomId: string }) => <div data-testid="conversation">{roomId}</div>,
}))

import MasterChatWidget from './MasterChatWidget'

const AGENT = { id: 'a1', name: 'Guide', engine: 'codex', avatar_kind: null, avatar_value: null }
let goTo: (path: string) => void = () => {}

function Navigator() {
  const navigate = useNavigate()
  goTo = navigate
  return null
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Navigator />
      <Routes><Route path="*" element={null} /></Routes>
      <MasterChatWidget />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  fetchMasterChat.mockReset()
  openMasterRoom.mockReset()
})
afterEach(() => cleanup())

describe('[ROOM-17] MasterChatWidget', () => {
  it('shows nothing to a member while no master is set', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: false })
    renderAt('/inbox')
    await waitFor(() => expect(fetchMasterChat).toHaveBeenCalled())
    expect(screen.queryByTestId('master-chat-launcher')).toBeNull()
  })

  it('points an admin at the setting while no master is set', async () => {
    fetchMasterChat.mockResolvedValue({ agent: null, room_id: null, can_designate: true })
    renderAt('/inbox')
    fireEvent.click(await screen.findByTestId('master-chat-launcher'))
    expect(screen.getByTestId('master-chat-panel')).toHaveTextContent(/master/i)
    expect(openMasterRoom).not.toHaveBeenCalled()
  })

  it('opens the DM once and keeps it across pages', async () => {
    fetchMasterChat.mockResolvedValue({ agent: AGENT, room_id: null, can_designate: false })
    openMasterRoom.mockResolvedValue('dm-1')
    renderAt('/inbox')
    const launcher = await screen.findByTestId('master-chat-launcher')
    expect(launcher).toHaveAccessibleName(/Guide/)
    fireEvent.click(launcher)

    expect(await screen.findByTestId('conversation')).toHaveTextContent('dm-1')
    expect(openMasterRoom).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('anygarden_master_chat_open')).toBe('1')

    act(() => goTo('/agents/links'))
    expect(screen.getByTestId('conversation')).toHaveTextContent('dm-1')
    expect(openMasterRoom).toHaveBeenCalledTimes(1)
  })

  it('stays quiet while the same DM is open as the page', async () => {
    fetchMasterChat.mockResolvedValue({ agent: AGENT, room_id: 'dm-1', can_designate: false })
    localStorage.setItem('anygarden_master_chat_open', '1')
    renderAt('/rooms/dm-1')
    expect(await screen.findByTestId('master-chat-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('conversation')).toBeNull()
    expect(screen.queryByTestId('master-chat-open-full')).toBeNull()

    act(() => goTo('/rooms/other'))
    expect(await screen.findByTestId('conversation')).toHaveTextContent('dm-1')
  })

  it('closes on Escape and returns focus to the launcher', async () => {
    fetchMasterChat.mockResolvedValue({ agent: AGENT, room_id: 'dm-1', can_designate: false })
    renderAt('/inbox')
    fireEvent.click(await screen.findByTestId('master-chat-launcher'))
    fireEvent.keyDown(await screen.findByTestId('master-chat-panel'), { key: 'Escape' })
    expect(screen.queryByTestId('master-chat-panel')).toBeNull()
    expect(screen.getByTestId('master-chat-launcher')).toHaveFocus()
    expect(localStorage.getItem('anygarden_master_chat_open')).toBe('0')
  })

  it('offers a retry when the room cannot be opened', async () => {
    fetchMasterChat.mockResolvedValue({ agent: AGENT, room_id: null, can_designate: false })
    openMasterRoom.mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce('dm-2')
    renderAt('/inbox')
    fireEvent.click(await screen.findByTestId('master-chat-launcher'))
    const alert = await screen.findByRole('alert')
    fireEvent.click(alert.querySelector('button')!)
    expect(await screen.findByTestId('conversation')).toHaveTextContent('dm-2')
    expect(openMasterRoom).toHaveBeenCalledTimes(2)
  })

  it('[ROOM-18] gives the open panel width and height handles from the desktop breakpoint', async () => {
    fetchMasterChat.mockResolvedValue({ agent: AGENT, room_id: 'dm-1', can_designate: false })
    localStorage.setItem('anygarden_master_chat_width', '600')
    renderAt('/inbox')
    fireEvent.click(await screen.findByTestId('master-chat-launcher'))
    const width = screen.getByRole('separator', { name: 'Resize chat width' })
    const height = screen.getByRole('separator', { name: 'Resize chat height' })
    expect(width).toHaveAttribute('aria-valuenow', '600')
    expect(height).toHaveAttribute('aria-orientation', 'horizontal')
    for (const handle of [width, height, screen.getByTestId('master-chat-resize-corner')]) {
      expect(handle.className).toMatch(/\bhidden\b/)
      expect(handle.className).toMatch(/md:block/)
    }
    expect(screen.getByTestId('master-chat-panel').style.getPropertyValue('--master-chat-w')).toBe('600px')
  })
})

