// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INBOX_COUNT_POLL_MS, notifyInboxChanged, useInboxCount } from './useInboxCount'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/api', () => api)

const reply = (body: unknown, ok = true) => ({ ok, json: async () => body })

beforeEach(() => { api.apiFetch.mockResolvedValue(reply({ count: 2 })) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })

describe('useInboxCount', () => {
  it('[INB-10] reads the count alone and refreshes it on a decision and on a timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => useInboxCount(true))
    await waitFor(() => expect(result.current).toBe(2))
    expect(api.apiFetch.mock.calls[0][0]).toBe('/api/v1/inbox/count')

    api.apiFetch.mockResolvedValue(reply({ count: 1 }))
    act(() => notifyInboxChanged())
    await waitFor(() => expect(result.current).toBe(1))

    api.apiFetch.mockResolvedValue(reply({ count: 4 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(INBOX_COUNT_POLL_MS) })
    expect(result.current).toBe(4)
  })

  it('keeps the last number when a refresh fails, and never asks for a guest', async () => {
    const { result } = renderHook(() => useInboxCount(true))
    await waitFor(() => expect(result.current).toBe(2))
    api.apiFetch.mockResolvedValue(reply(null, false))
    act(() => notifyInboxChanged())
    await waitFor(() => expect(api.apiFetch).toHaveBeenCalledTimes(2))
    expect(result.current).toBe(2)

    api.apiFetch.mockClear()
    const guest = renderHook(() => useInboxCount(false))
    expect(guest.result.current).toBe(0)
    expect(api.apiFetch).not.toHaveBeenCalled()
  })
})
