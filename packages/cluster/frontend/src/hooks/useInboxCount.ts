import { useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api'

/** As often as the inbox itself refreshes, so both show the same work. */
export const INBOX_COUNT_POLL_MS = 15_000
const CHANGED_EVENT = 'anygarden:inbox:changed'

/** Call after deciding or answering something, so the count drops at once. */
export function notifyInboxChanged() {
  window.dispatchEvent(new Event(CHANGED_EVENT))
}

/**
 * INB-10 — how many inbox items wait on the viewer. The sidebar reads it
 * itself, so the number is the same on every screen, chat included.
 */
export function useInboxCount(enabled: boolean): number {
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled) {
      setCount(0)
      return
    }
    let active = true
    let controller: AbortController | null = null

    const refresh = async () => {
      controller?.abort()
      const request = controller = new AbortController()
      try {
        const response = await apiFetch('/api/v1/inbox/count', { signal: request.signal })
        if (!response.ok) return
        const body = await response.json() as { count?: unknown } | null
        if (active && controller === request && typeof body?.count === 'number') setCount(body.count)
      } catch {
        // Keep the last known number; the next poll corrects it.
      }
    }
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }

    void refresh()
    const interval = window.setInterval(refreshIfVisible, INBOX_COUNT_POLL_MS)
    const events = [CHANGED_EVENT, 'focus', 'online', 'anygarden:task:updated', 'anygarden:execution:updated']
    for (const name of events) window.addEventListener(name, refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      active = false
      controller?.abort()
      window.clearInterval(interval)
      for (const name of events) window.removeEventListener(name, refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [enabled])

  return count
}
