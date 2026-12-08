import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api'

/** Another server this node also serves as one of its machines (#848). */
export interface MachineLink {
  machine_id: string
  name: string
  server: string
  status: 'connecting' | 'connected' | 'disconnected' | 'auth_failed' | 'error' | 'stopped'
  error: string | null
  running_agents: number
}

/** A server advertising on this network (#1083). */
export interface NearbyServer {
  name: string
  address: string
  port: number
  base_url: string
}

/** A request to join a nearby server, waiting for its admin (#1083). */
export interface JoinJob {
  id: string
  base_url: string
  status: 'starting' | 'waiting' | 'approved' | 'failed' | 'cancelled'
  code: string
  server_name: string
  error: string | null
  link: MachineLink | null
}

export class MachineLinkError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message)
  }
}

async function failure(resp: Response): Promise<MachineLinkError> {
  try {
    const body = await resp.json()
    const detail = body?.detail
    if (detail && typeof detail === 'object') return new MachineLinkError(detail.message ?? '', detail.code)
  } catch { /* fall through */ }
  return new MachineLinkError('')
}

const POLL_MS = 5000

/**
 * ``available`` is false when this server is not an integrated node
 * (`anygarden start`): only a node can serve another server.
 */
export function useMachineLinks() {
  const [links, setLinks] = useState<MachineLink[]>([])
  const [available, setAvailable] = useState<boolean | null>(null)

  const refresh = useCallback(async () => {
    const resp = await apiFetch('/api/v1/machine-links')
    if (resp.status === 404 || resp.status === 403) {
      setAvailable(false)
      return
    }
    if (!resp.ok) throw await failure(resp)
    setLinks(await resp.json())
    setAvailable(true)
  }, [])

  useEffect(() => {
    let active = true
    const tick = () => { if (active) void refresh().catch(() => {}) }
    // A hidden tab skips its polls and catches up when shown again.
    const tickIfVisible = () => { if (document.visibilityState !== 'hidden') tick() }
    tick()
    const timer = window.setInterval(tickIfVisible, POLL_MS)
    document.addEventListener('visibilitychange', tickIfVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tickIfVisible)
    }
  }, [refresh])

  const addLink = useCallback(async (code: string) => {
    const resp = await apiFetch('/api/v1/machine-links', { method: 'POST', body: JSON.stringify({ code: code.trim() }) })
    if (!resp.ok) throw await failure(resp)
    const link: MachineLink = await resp.json()
    setLinks(prev => [...prev.filter(item => item.machine_id !== link.machine_id), link])
    return link
  }, [])

  const removeLink = useCallback(async (machineId: string) => {
    const resp = await apiFetch(`/api/v1/machine-links/${encodeURIComponent(machineId)}`, { method: 'DELETE' })
    if (!resp.ok && resp.status !== 404) throw await failure(resp)
    setLinks(prev => prev.filter(item => item.machine_id !== machineId))
  }, [])

  const findNearby = useCallback(async (): Promise<NearbyServer[]> => {
    const resp = await apiFetch('/api/v1/machine-links/nearby')
    if (!resp.ok) throw await failure(resp)
    return resp.json()
  }, [])

  const startJoin = useCallback(async (baseUrl: string): Promise<JoinJob> => {
    const resp = await apiFetch('/api/v1/machine-links/join', { method: 'POST', body: JSON.stringify({ base_url: baseUrl }) })
    if (!resp.ok) throw await failure(resp)
    return resp.json()
  }, [])

  const readJoin = useCallback(async (id: string): Promise<JoinJob> => {
    const resp = await apiFetch(`/api/v1/machine-links/join/${encodeURIComponent(id)}`)
    if (!resp.ok) throw await failure(resp)
    const job: JoinJob = await resp.json()
    if (job.status === 'approved' && job.link) {
      const link = job.link
      setLinks(prev => [...prev.filter(item => item.machine_id !== link.machine_id), link])
    }
    return job
  }, [])

  const cancelJoin = useCallback(async (id: string) => {
    await apiFetch(`/api/v1/machine-links/join/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {})
  }, [])

  return { links, available, refresh, addLink, removeLink, findNearby, startJoin, readJoin, cancelJoin }
}
