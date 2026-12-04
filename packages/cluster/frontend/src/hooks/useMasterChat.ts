import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchMasterChat, MASTER_CHAT_CHANGED_EVENT, openMasterRoom, type MasterChatInfo } from '@/lib/masterChat'

/**
 * The master chat for the signed-in user (#1073). ``token`` is part of the
 * key so a different sign-in reloads it: the widget lives outside the
 * routes and does not remount between pages.
 */
export function useMasterChat(token: string | null) {
  const [info, setInfo] = useState<MasterChatInfo | null>(null)
  const [version, setVersion] = useState(0)
  const [roomError, setRoomError] = useState(false)

  useEffect(() => {
    if (!token) {
      setInfo(null)
      return
    }
    const controller = new AbortController()
    fetchMasterChat(controller.signal)
      .then(next => { if (!controller.signal.aborted) setInfo(next) })
      .catch(() => { if (!controller.signal.aborted) setInfo(null) })
    return () => controller.abort()
  }, [token, version])

  useEffect(() => {
    const reload = () => setVersion(v => v + 1)
    window.addEventListener(MASTER_CHAT_CHANGED_EVENT, reload)
    return () => window.removeEventListener(MASTER_CHAT_CHANGED_EVENT, reload)
  }, [])

  const opening = useRef(false)
  const ensureRoom = useCallback(async () => {
    if (opening.current) return
    opening.current = true
    try {
      const roomId = await openMasterRoom()
      setInfo(previous => previous ? { ...previous, room_id: roomId } : previous)
    } catch {
      setRoomError(true)
    } finally {
      opening.current = false
    }
  }, [])
  // The widget's effect opens the room again once the error clears.
  const retryRoom = useCallback(() => setRoomError(false), [])

  return { info, roomError, ensureRoom, retryRoom }
}
