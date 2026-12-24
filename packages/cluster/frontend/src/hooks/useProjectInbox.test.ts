// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useProjectInbox, type InboxItem } from './useProjectInbox'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('@/lib/api', () => ({ apiFetch: mocks.apiFetch }))

function snapshot(items: Partial<InboxItem>[]): Response {
  return new Response(JSON.stringify({ items, projects: [] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.apiFetch.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useProjectInbox live updates', () => {
  it('shows a new item within 15 seconds without a manual refresh [INB-06]', async () => {
    mocks.apiFetch.mockResolvedValueOnce(snapshot([]))
    const { result } = renderHook(() => useProjectInbox('user'))
    await flush()
    expect(result.current.items).toEqual([])

    mocks.apiFetch.mockResolvedValue(snapshot([{ id: 'question:q', type: 'question' }]))
    await act(async () => {
      vi.advanceTimersByTime(14_999)
    })
    await flush()
    expect(result.current.items).toEqual([])
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    await flush()
    expect(result.current.items.map((item) => item.id)).toEqual(['question:q'])
  })

  it('refreshes immediately when a task update event arrives [INB-06]', async () => {
    mocks.apiFetch.mockResolvedValueOnce(snapshot([]))
    const { result } = renderHook(() => useProjectInbox('user'))
    await flush()
    mocks.apiFetch.mockResolvedValue(snapshot([{ id: 'task:t', type: 'task' }]))
    await act(async () => {
      window.dispatchEvent(new Event('anygarden:task:updated'))
    })
    await flush()
    expect(result.current.items.map((item) => item.id)).toEqual(['task:t'])
  })
})

it('keeps a pending mutation locked across row switches and refreshes lost permission', async () => {
  const item = { id: 'question:q', type: 'question' as const, current_action: 'answer' as const }
  mocks.apiFetch.mockResolvedValueOnce(snapshot([item]))
  const { result } = renderHook(() => useProjectInbox('user'))
  await flush()
  let resolve!: (response: Response) => void
  mocks.apiFetch
    .mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done
        }),
    )
    .mockResolvedValueOnce(snapshot([{ ...item, current_action: 'read' }]))
  const changed = vi.fn()
  window.addEventListener('anygarden:inbox:changed', changed)
  let first!: Promise<unknown>
  await act(async () => {
    first = result.current.answer('q', 'One')
    await result.current.answer('q', 'Two')
  })
  expect(mocks.apiFetch).toHaveBeenCalledTimes(2)
  expect(result.current.submitting.has(item.id)).toBe(true)
  await act(async () => {
    resolve(new Response('{}', { status: 403 }))
    await first
  })
  expect(result.current.submitting.size).toBe(0)
  expect(result.current.items[0].current_action).toBe('read')
  expect(result.current.error).toMatch(/403/)
  // [INB-10] The number beside the inbox is stale too, even though this failed.
  expect(changed).toHaveBeenCalledTimes(1)
  window.removeEventListener('anygarden:inbox:changed', changed)
})
