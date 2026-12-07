import { useCallback, useState } from 'react'

// #1073 — whether the master chat panel is open; #1075 — its desktop size.
// Per-browser conveniences, so they live in localStorage and the panel
// works without it.
const OPEN_KEY = 'anygarden_master_chat_open'
const WIDTH_KEY = 'anygarden_master_chat_width'
const HEIGHT_KEY = 'anygarden_master_chat_height'

/** Desktop panel size in px. ``max`` only bounds what is stored; the panel
 *  itself is also held inside the window (see MasterChatPanel). */
export const MASTER_CHAT_SIZE = {
  width: { default: 416, min: 320, max: 2400, step: 16 },
  height: { default: 640, min: 384, max: 2400, step: 16 },
} as const

type Bounds = (typeof MASTER_CHAT_SIZE)['width' | 'height']

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}

function clamp(px: number, bounds: Bounds): number {
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, px)))
}

function readSize(key: string, bounds: Bounds): number {
  const raw = read(key)
  const parsed = raw === null ? NaN : Number(raw)
  return Number.isFinite(parsed) ? clamp(parsed, bounds) : bounds.default
}

export function useMasterChatLayout() {
  const [open, setOpenState] = useState(() => read(OPEN_KEY) === '1')
  const [width, setWidthState] = useState(() => readSize(WIDTH_KEY, MASTER_CHAT_SIZE.width))
  const [height, setHeightState] = useState(() => readSize(HEIGHT_KEY, MASTER_CHAT_SIZE.height))

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next)
    write(OPEN_KEY, next ? '1' : '0')
  }, [])
  const setWidth = useCallback((px: number) => {
    const next = clamp(px, MASTER_CHAT_SIZE.width)
    setWidthState(next)
    write(WIDTH_KEY, String(next))
  }, [])
  const setHeight = useCallback((px: number) => {
    const next = clamp(px, MASTER_CHAT_SIZE.height)
    setHeightState(next)
    write(HEIGHT_KEY, String(next))
  }, [])
  const resetSize = useCallback(() => {
    setWidthState(MASTER_CHAT_SIZE.width.default)
    setHeightState(MASTER_CHAT_SIZE.height.default)
    write(WIDTH_KEY, null)
    write(HEIGHT_KEY, null)
  }, [])

  return { open, setOpen, width, height, setWidth, setHeight, resetSize }
}
