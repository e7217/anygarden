// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from '@/lib/api'
import { runQuery, runsPath, useRunResource } from './useAgentRuns'

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }))
const fetchMock = vi.mocked(apiFetch)
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.useRealTimers()
  Reflect.deleteProperty(document, 'hidden')
})

it('[COL-24] encodes only public IDs in a shareable link and preserves exact cursor precision in the API', () => {
  expect(runsPath('a+b', 'r?')).toBe('/agents/runs?agent=a%2Bb&run=r%3F')
  expect(runsPath(undefined, undefined, 'room-1')).toBe('/agents/runs?room=room-1')
  expect(new URL(runQuery(26, undefined, '', undefined, undefined, 'room-1'), 'http://localhost').searchParams.get('room_id')).toBe('room-1')
  const created_at = '2026-12-18T00:00:00.123456+00:00'
  const url = runQuery(26, 'a+b', '  50%  ', 'pending', { request_id: 'r', created_at })
  expect(Object.fromEntries(new URL(url, 'http://localhost').searchParams)).toEqual({
    limit: '26',
    agent_id: 'a+b',
    state: 'pending',
    q: '50%',
    before_request_id: 'r',
    before_created_at: created_at,
  })
})

it('[COL-24] aborts late responses and clears displayed data on revoked access', async () => {
  let resolve!: (response: Response) => void
  fetchMock
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    .mockResolvedValueOnce(Response.json({ request_id: 'new' }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  const { result, rerender } = renderHook((url) => useRunResource(url), { initialProps: 'old' })
  rerender('new')
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await waitFor(() => expect(result.current.data).toEqual({ request_id: 'new' }))
  await act(async () => resolve(Response.json({ request_id: 'old' })))
  expect(result.current.data).toEqual({ request_id: 'new' })
  act(() => result.current.refresh())
  await waitFor(() => expect(result.current.error).toBe(403))
  expect(result.current.data).toBeUndefined()
})

it('[COL-24] pauses requests in a hidden tab and resumes once visible', async () => {
  vi.useFakeTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  fetchMock.mockImplementation(async () => Response.json([]))
  renderHook(() => useRunResource('/api/v1/turns'))
  await act(async () => vi.advanceTimersByTimeAsync(31000))
  expect(fetchMock).not.toHaveBeenCalled()
  Object.defineProperty(document, 'hidden', { configurable: true, value: false })
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)
})
