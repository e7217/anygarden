import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api'
import { AGENT_RUNS_PATH } from './useAgentWorkspace'

export const states = ['pending', 'leased', 'retrying', 'completing', 'completed', 'cancelled', 'failed'] as const
export interface Run {
  request_id: string
  state: (typeof states)[number]
  title: string | null
  agent_id: string | null
  agent_name: string | null
  room_id: string
  room_name: string | null
  source_message_id: string | null
  created_at: string
  completed_at: string | null
  retry_count: number
  terminal_reason: string | null
}
export interface RunDetail extends Run {
  parents: Run[]
  children: Run[]
  approval_room_id: string | null
  approval_ids: string[]
}
export type RunCursor = Pick<Run, 'created_at' | 'request_id'>

export function runsPath(agent?: string, run?: string, room?: string) {
  const params = new URLSearchParams()
  if (room) params.set('room', room)
  if (agent) params.set('agent', agent)
  if (run) params.set('run', run)
  return AGENT_RUNS_PATH + (params.size ? '?' + params : '')
}

export function runQuery(limit: number, agent?: string, q?: string, state?: string, before?: RunCursor, room?: string) {
  const params = new URLSearchParams({ limit: String(limit) })
  if (agent) params.set('agent_id', agent)
  if (room) params.set('room_id', room)
  if (q?.trim()) params.set('q', q.trim())
  if (state) params.set('state', state)
  if (before) {
    params.set('before_created_at', before.created_at)
    params.set('before_request_id', before.request_id)
  }
  return '/api/v1/turns?' + params
}

interface Snapshot<T> {
  url: string
  data?: T
  error?: number
}

// Scope both the request and the displayed snapshot to the URL. A switch
// must never show the previous run, even for one render before cleanup.
export function useRunResource<T>(url: string | null, poll = true) {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>()
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((n) => n + 1), [])
  useEffect(() => {
    if (!url) return
    let controller: AbortController | undefined
    async function fetchData() {
      if (!url || controller || document.hidden) return
      const request = new AbortController()
      controller = request
      try {
        const response = await apiFetch(url, { signal: request.signal })
        const data = response.ok ? ((await response.json()) as T) : undefined
        if (request.signal.aborted) return
        setSnapshot({ url, data, error: response.ok ? undefined : response.status })
      } catch {
        if (!request.signal.aborted) setSnapshot({ url, error: 500 })
      } finally {
        if (controller === request) controller = undefined
      }
    }
    function visibility() {
      controller?.abort()
      controller = undefined
      void fetchData()
    }
    void fetchData()
    const interval = poll ? window.setInterval(fetchData, 15000) : undefined
    document.addEventListener('visibilitychange', visibility)
    return () => {
      controller?.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [url, revision, poll])
  const current = snapshot?.url === url ? snapshot : undefined
  return { data: current?.data, error: current?.error, refresh }
}
