// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { PairingRequest, PairingSettings } from '@/hooks/useMachinePairing'

const state = vi.hoisted(() => ({
  settings: { enabled: true, advertising: true, addresses: ['192.168.0.10'], port: 8000, server_name: 'home' } as PairingSettings,
  pending: [] as PairingRequest[],
  calls: [] as { url: string; method: string; body?: string }[],
}))

vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    state.calls.push({ url, method, body: init?.body as string | undefined })
    if (url.endsWith('/settings') && method === 'PUT') {
      state.settings = { ...state.settings, ...JSON.parse(String(init?.body)) }
      return { ok: true, status: 200, json: async () => state.settings }
    }
    if (url.endsWith('/settings')) return { ok: true, status: 200, json: async () => state.settings }
    if (url.endsWith('/approve')) {
      state.pending = state.pending.map(p => ({ ...p, approved: true }))
      return { ok: true, status: 200, json: async () => state.pending[0] }
    }
    if (url.endsWith('/reject')) {
      state.pending = []
      return { ok: true, status: 204, json: async () => null }
    }
    return { ok: true, status: 200, json: async () => state.pending }
  }),
}))

import MachinePairingSection from './MachinePairingSection'
import SidebarAdminMenu from './SidebarAdminMenu'

const waiting: PairingRequest = {
  id: 'req-1',
  name: 'gpu-box',
  hostname: 'gpu-box.local',
  client_ip: '192.168.0.42',
  code: '482913',
  machine_confirmed: false,
  approved: false,
  expires_in: 245,
}

afterEach(() => {
  cleanup()
  state.settings = { enabled: true, advertising: true, addresses: ['192.168.0.10'], port: 8000, server_name: 'home' }
  state.pending = []
  state.calls = []
})

describe('MachinePairingSection', () => {
  it('[NODE-22] shows a waiting machine with its code, confirmation state and time left', async () => {
    state.pending = [waiting]
    render(<MachinePairingSection />)
    expect(await screen.findByText('482 913')).toBeInTheDocument()
    expect(screen.getByText('gpu-box')).toBeInTheDocument()
    expect(screen.getByText('gpu-box.local · 192.168.0.42')).toBeInTheDocument()
    expect(screen.getByText('Waiting for the machine to confirm')).toBeInTheDocument()
    expect(screen.getByText('Expires in 4:05')).toBeInTheDocument()
    expect(screen.getByText('Visible on this network at 192.168.0.10:8000')).toBeInTheDocument()
  })

  it('[NODE-22] approves, then says the machine still has to confirm', async () => {
    state.pending = [waiting]
    render(<MachinePairingSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('Approved. It connects once the machine confirms the code.')).toBeInTheDocument()
    expect(state.calls.some(c => c.url.endsWith('/pending/req-1/approve') && c.method === 'POST')).toBe(true)
  })

  it('[NODE-22] rejects a request', async () => {
    state.pending = [waiting]
    render(<MachinePairingSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(screen.queryByText('482 913')).toBeNull())
    expect(state.calls.some(c => c.url.endsWith('/pending/req-1/reject'))).toBe(true)
  })

  it('turns pairing on with the switch', async () => {
    state.settings = { ...state.settings, enabled: false }
    render(<MachinePairingSection />)
    const toggle = await screen.findByRole('switch', { name: 'Machines on this network' })
    await waitFor(() => expect(toggle).not.toBeDisabled())
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    expect(state.calls.some(c => c.method === 'PUT' && c.body === JSON.stringify({ enabled: true }))).toBe(true)
  })

  it('explains why a loopback server is not advertised', async () => {
    state.settings = { ...state.settings, advertising: false, addresses: [] }
    render(<MachinePairingSection />)
    expect(await screen.findByRole('status')).toHaveTextContent('--host 0.0.0.0')
  })
})

describe('SidebarAdminMenu', () => {
  it('[NODE-22] counts waiting machines on the gear and the Machines link', () => {
    render(<SidebarAdminMenu pathname="/" updateAvailable={false} pairingWaiting={2} onGo={() => {}} />)
    const gear = screen.getByRole('button', { name: 'Admin settings, machines waiting to connect' })
    fireEvent.click(gear)
    expect(screen.getByText('Machines waiting to connect: 2')).toBeInTheDocument()
  })
})
