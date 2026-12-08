// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import JoinServerDialog from './JoinServerDialog'
import type { JoinJob, NearbyServer } from '@/hooks/useMachineLinks'

const home: NearbyServer = { name: 'home-server', address: '192.168.0.10', port: 8000, base_url: 'http://192.168.0.10:8000' }

function job(patch: Partial<JoinJob>): JoinJob {
  return { id: 'j1', base_url: home.base_url, status: 'waiting', code: '482913', server_name: 'home-server', error: null, link: null, ...patch }
}

function setup({ servers = [home], next = [job({ status: 'approved' })] }: { servers?: NearbyServer[]; next?: JoinJob[] } = {}) {
  const ops = {
    findNearby: vi.fn(async () => servers),
    startJoin: vi.fn(async () => job({})),
    readJoin: vi.fn(async () => next.shift() ?? job({ status: 'approved' })),
    cancelJoin: vi.fn(async () => {}),
  }
  const onOpenChange = vi.fn()
  render(<JoinServerDialog open onOpenChange={onOpenChange} {...ops} />)
  return { ops, onOpenChange }
}

afterEach(() => { cleanup(); vi.useRealTimers() })

describe('JoinServerDialog', () => {
  it('[NODE-26] joins a nearby server and reports when it is approved', async () => {
    const { ops } = setup()
    fireEvent.click(await screen.findByRole('button', { name: /home-server/ }))
    expect(ops.startJoin).toHaveBeenCalledWith('http://192.168.0.10:8000')
    expect(await screen.findByText('482 913')).toBeInTheDocument()
    expect(screen.getByText(/Waiting for an admin of home-server/)).toBeInTheDocument()
    expect(await screen.findByText(/Joined home-server/, {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('offers an address when nothing is found', async () => {
    const { ops } = setup({ servers: [] })
    expect(await screen.findByText(/No server found on this network/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Server address'), { target: { value: 'http://10.8.0.2:8000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(ops.startJoin).toHaveBeenCalledWith('http://10.8.0.2:8000'))
  })

  it('cancels a waiting request when closed', async () => {
    const { ops, onOpenChange } = setup({ next: [job({}), job({}), job({})] })
    fireEvent.click(await screen.findByRole('button', { name: /home-server/ }))
    await screen.findByText('482 913')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(ops.cancelJoin).toHaveBeenCalledWith('j1')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows why a join failed', async () => {
    setup({ next: [job({ status: 'failed', error: 'This server does not accept pairing requests.' })] })
    fireEvent.click(await screen.findByRole('button', { name: /home-server/ }))
    expect(await screen.findByText('This server does not accept pairing requests.', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})
