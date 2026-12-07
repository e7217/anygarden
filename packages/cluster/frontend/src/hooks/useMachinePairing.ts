import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api'

/** A machine on the LAN asking to connect (#1081). */
export interface PairingRequest {
  id: string
  name: string
  hostname: string
  client_ip: string
  code: string
  machine_confirmed: boolean
  approved: boolean
  expires_in: number
}

export interface PairingSettings {
  enabled: boolean
  advertising: boolean
  addresses: string[]
  port: number
  server_name: string
}

const BASE = '/api/v1/machine-pairing'
const POLL_MS = 3000
/** The sidebar only needs a count, so it asks less often. */
export const BADGE_POLL_MS = 15000

/** ``482913`` -> ``482 913``. */
export function formatPairingCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`
}

/**
 * Pending LAN pairing requests (admins only). With ``withSettings`` it also
 * loads and changes whether the server accepts requests.
 */
export function useMachinePairing(enabled: boolean, { withSettings = false, pollMs = POLL_MS } = {}) {
  const [requests, setRequests] = useState<PairingRequest[]>([])
  const [settings, setSettings] = useState<PairingSettings | null>(null)

  const refresh = useCallback(async () => {
    const resp = await apiFetch(`${BASE}/pending`)
    if (!resp.ok) throw new Error(String(resp.status))
    const body = await resp.json()
    setRequests(Array.isArray(body) ? body : [])
  }, [])

  const loadSettings = useCallback(async () => {
    const resp = await apiFetch(`${BASE}/settings`)
    if (!resp.ok) throw new Error(String(resp.status))
    setSettings(await resp.json())
  }, [])

  useEffect(() => {
    if (!enabled) return
    let active = true
    const tick = () => { if (active) void refresh().catch(() => {}) }
    // A hidden tab skips its polls and catches up when shown again.
    const tickIfVisible = () => { if (document.visibilityState !== 'hidden') tick() }
    tick()
    if (withSettings) void loadSettings().catch(() => {})
    const timer = window.setInterval(tickIfVisible, pollMs)
    document.addEventListener('visibilitychange', tickIfVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tickIfVisible)
    }
  }, [enabled, withSettings, pollMs, refresh, loadSettings])

  const setPairingEnabled = useCallback(async (value: boolean) => {
    const resp = await apiFetch(`${BASE}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: value }),
    })
    if (!resp.ok) throw new Error(String(resp.status))
    setSettings(await resp.json())
    await refresh()
  }, [refresh])

  const approve = useCallback(async (id: string) => {
    const resp = await apiFetch(`${BASE}/pending/${encodeURIComponent(id)}/approve`, { method: 'POST' })
    if (!resp.ok) throw new Error(String(resp.status))
    await refresh()
  }, [refresh])

  const reject = useCallback(async (id: string) => {
    const resp = await apiFetch(`${BASE}/pending/${encodeURIComponent(id)}/reject`, { method: 'POST' })
    if (!resp.ok && resp.status !== 404) throw new Error(String(resp.status))
    await refresh()
  }, [refresh])

  return { requests, settings, setPairingEnabled, approve, reject, refresh }
}
