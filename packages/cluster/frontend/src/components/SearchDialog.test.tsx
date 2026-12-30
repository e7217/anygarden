// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import '@testing-library/jest-dom/vitest'
import SearchDialog from './SearchDialog'
import { apiFetch } from '@/lib/api'

vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, json: async () => [] })),
}))

afterEach(cleanup)

function renderDialog(open = true, onClose = vi.fn()) {
  render(
    <MemoryRouter>
      <SearchDialog open={open} onClose={onClose} />
    </MemoryRouter>,
  )
  return onClose
}

describe('SearchDialog', () => {
  it('renders as a modal dialog with a named, focused search input', () => {
    renderDialog()
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleName()
    const input = screen.getByRole('textbox')
    expect(input).toHaveAccessibleName()
    expect(input).toHaveFocus()
  })

  it('closes on Escape', () => {
    const onClose = renderDialog()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('renders nothing when closed', () => {
    renderDialog(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('[MSG-13] opens the found message and names its room and author', async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, json: async () => [{
      message_id: 'msg-1', room_id: 'room-1', participant_id: 'p', content: 'found it',
      created_at: '2026-12-22T09:00:00+00:00', snippet: 'found it', room_name: 'release-room', author_name: 'reviewer',
    }] } as Response)
    const onClose = vi.fn()
    const Where = () => { const { pathname, search } = useLocation(); return <output>{pathname + search}</output> }
    render(<MemoryRouter><SearchDialog open onClose={onClose} /><Where /></MemoryRouter>)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'found' } })
    const result = await screen.findByRole('button', { name: /found it/ })
    expect(result).toHaveTextContent('release-room · reviewer · ')
    fireEvent.click(result)
    expect(screen.getByText('/rooms/room-1?message=msg-1')).toBeInTheDocument()
    expect(onClose).toHaveBeenCalled()
  })
})
