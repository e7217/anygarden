// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { apiFetch } from '@/lib/api'
import { useRoomWorkspaces } from './useRoomWorkspaces'

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }))
const fetchMock = vi.mocked(apiFetch)
afterEach(() => { cleanup(); fetchMock.mockReset() })

const row = (state: string, ms = 60_000) => ({ state, expires_at: new Date(Date.now() + ms).toISOString() })

it.each([
  ['a folder is requested', () => Response.json([row('requested')]), true],
  ['a folder is connected', () => Response.json([row('revoked'), row('active')]), true],
  ['the check fails', () => new Response(null, { status: 500 }), true],
])('[ROOM-22] offers workspace access when %s', async (_name, response, present) => {
  fetchMock.mockResolvedValue(response())
  const { result } = renderHook(() => useRoomWorkspaces('room-1', true))
  await waitFor(() => expect(result.current.present).toBe(present))
})

it('[ROOM-22] hides it without a live folder, and never asks when not allowed', async () => {
  fetchMock.mockResolvedValue(Response.json([row('active', -1), row('revoked')]))
  const { result, rerender } = renderHook(({ enabled }) => useRoomWorkspaces('room-1', enabled), { initialProps: { enabled: false } })
  expect(fetchMock).not.toHaveBeenCalled()
  rerender({ enabled: true })
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
  await Promise.resolve()
  expect(result.current.present).toBe(false)
})
