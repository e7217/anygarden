import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Viewport, XYPosition } from '@xyflow/react'

export interface AgentLinkView {
  centers: Record<string, XYPosition>
  viewport?: Viewport
}
const empty = (): AgentLinkView => ({ centers: {} })
const point = (value: unknown): value is XYPosition => {
  const p = value as XYPosition | null
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y)
}
const validViewport = (value: Viewport | undefined): value is Viewport =>
  !!value && point(value) && Number.isFinite(value.zoom) && value.zoom >= 0.3 && value.zoom <= 2

function read(key: string | null, legacy: string | null, counts: ReadonlyMap<string, number>): AgentLinkView {
  if (!key) return empty()
  try {
    const current = localStorage.getItem(key)
    const raw = JSON.parse(current ?? (legacy && localStorage.getItem(legacy)) ?? 'null')
    if (!raw || typeof raw !== 'object') return empty()
    const centers: Record<string, XYPosition> = {}
    for (const [id, position] of Object.entries((current ? raw.centers : raw.positions) ?? {})) {
      if (!point(position)) continue
      // v1 stored top-left coordinates. Its radius was 20px plus 1px per outgoing link.
      const radius = current ? 0 : 20 + (counts.get(id) ?? 0)
      centers[id] = { x: position.x + radius, y: position.y + radius }
    }
    return { centers, viewport: validViewport(raw.viewport) ? raw.viewport : undefined }
  } catch { return empty() }
}

const NO_LINKS = new Map<string, number>()

/** Keep v1 intact for rollback. Only presentation data goes into browser storage. */
export function useAgentLinkView(userId: string | null, counts: ReadonlyMap<string, number> = NO_LINKS, radial = false) {
  const key = userId ? `anygarden_agent_links_${radial ? 'radial' : 'view'}_v2_${userId}` : null
  const legacy = userId && !radial ? `anygarden_agent_links_view_v1_${userId}` : null
  const initial = useMemo(() => read(key, legacy, counts), [key, legacy, counts])
  // Freeze the converted centres even when the user leaves without panning or dragging.
  useEffect(() => {
    if (!key || !legacy || (!initial.viewport && !Object.keys(initial.centers).length)) return
    try {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(initial))
    } catch { /* Storage disabled. The original positions remain available. */ }
  }, [key, legacy, initial])
  const [state, setState] = useState({ key, view: initial })
  const view = state.key === key ? state.view : initial
  const change = useCallback((update: (previous: AgentLinkView) => AgentLinkView) => {
    if (!key) return
    setState(previous => {
      const next = update(previous.key === key ? previous.view : initial)
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep this view in memory. */ }
      return { key, view: next }
    })
  }, [key, initial])
  const saveCenters = useCallback((centers: Record<string, XYPosition>, replace = false) => {
    if (!Object.values(centers).every(point)) return
    change(previous => replace ? { centers } : { ...previous, centers: { ...previous.centers, ...centers } })
  }, [change])
  const saveViewport = useCallback((viewport: Viewport) => {
    if (validViewport(viewport)) change(previous => ({ ...previous, viewport }))
  }, [change])
  return { view, saveCenters, saveViewport }
}
