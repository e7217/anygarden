import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '@/lib/api'

const LIVE = new Set(['requested', 'machine_verified', 'active', 'revoking'])

/**
 * Whether an external folder is requested or connected in this room. The
 * room menu offers workspace access only then; the first request is made in
 * the agent's settings. A failed check keeps the entry reachable.
 */
export function useRoomWorkspaces(roomId: string | null, enabled: boolean): { present: boolean; refresh: () => void } {
  const [found, setFound] = useState<{ roomId: string; present: boolean } | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  useEffect(() => {
    if (!roomId || !enabled) return
    let cancelled = false
    const settle = (present: boolean) => { if (!cancelled) setFound({ roomId, present }) }
    apiFetch(`/api/v1/rooms/${roomId}/workspace-attachments`)
      .then(async response => {
        if (!response.ok) return settle(true)
        const rows = await response.json() as { state: string; expires_at: string }[]
        settle(rows.some(row => LIVE.has(row.state) && Date.parse(row.expires_at) > Date.now()))
      })
      .catch(() => settle(true))
    return () => { cancelled = true }
  }, [roomId, enabled, revision])
  return { present: enabled && found?.roomId === roomId && found.present, refresh }
}
