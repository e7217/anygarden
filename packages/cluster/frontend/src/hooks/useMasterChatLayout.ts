import { useCallback, useState } from 'react'

// #1073 — whether the master chat panel is open. A per-browser convenience,
// so it lives in localStorage and the panel works without it.
const OPEN_KEY = 'anygarden_master_chat_open'

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1'
  } catch {
    return false
  }
}

export function useMasterChatLayout() {
  const [open, setOpenState] = useState(readOpen)
  const setOpen = useCallback((next: boolean) => {
    setOpenState(next)
    try {
      localStorage.setItem(OPEN_KEY, next ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [])
  return { open, setOpen }
}
