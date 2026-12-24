import { createPortal } from 'react-dom'
import { useLauncherDock } from './LauncherDock'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useMasterChat } from '@/hooks/useMasterChat'
import { useMasterChatLayout } from '@/hooks/useMasterChatLayout'
import { useLocale } from '@/i18n/LocaleProvider'
import { getAuthToken } from '@/lib/authStorage'
import { roomIdFromPath } from '@/lib/masterChat'
import MasterChatConversation from './MasterChatConversation'
import MasterChatLauncher from './MasterChatLauncher'
import MasterChatPanel from './MasterChatPanel'

/**
 * Master chat (#1073): a launcher in the bottom-right corner of every
 * signed-in page, opening a chat with the admin-chosen agent. Mounted once
 * outside the routes, so moving between pages keeps the conversation.
 */
export default function MasterChatWidget() {
  const { t } = useLocale()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  // MasterChatSlot gates sign-in and pages; the token keys the reload when
  // another account signs in without this widget unmounting.
  const { info, roomError, ensureRoom, retryRoom } = useMasterChat(getAuthToken())
  const { open, setOpen, ...size } = useMasterChatLayout()
  const dock = useLauncherDock()
  const launcherRef = useRef<HTMLButtonElement>(null)

  const agent = info?.agent ?? null
  const roomId = info?.room_id ?? null
  const visible = info !== null && (agent !== null || info.can_designate)
  const shown = visible && open

  useEffect(() => {
    if (shown && agent && !roomId && !roomError) void ensureRoom()
  }, [shown, agent, roomId, roomError, ensureRoom])

  // The phone launcher is hidden until React commits the closed state.
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!shown && restoreFocus.current) {
      restoreFocus.current = false
      launcherRef.current?.focus()
    }
  }, [shown])
  const close = useCallback(() => {
    restoreFocus.current = true
    setOpen(false)
  }, [setOpen])

  if (!visible) return null

  // Two sockets for one participant supersede each other (#731), so the
  // panel stays quiet while the same DM is open as the page itself.
  const openHere = roomId !== null && roomIdFromPath(pathname) === roomId
  const onRoomPage = roomIdFromPath(pathname) !== null

  let body
  if (!agent) {
    body = (
      <div className="flex flex-1 flex-col items-start justify-center gap-3 p-[var(--space-6)]">
        <p className="text-body font-semibold">{t('masterChat.notSetTitle')}</p>
        <p className="text-caption text-[var(--color-foreground-muted)]">{t('masterChat.notSetBody')}</p>
        <Button variant="outline" onClick={() => { setOpen(false); navigate('/admin/machines') }}>
          {t('masterChat.goAgents')}
        </Button>
      </div>
    )
  } else if (roomError) {
    body = (
      <div role="alert" className="flex flex-1 flex-col items-start justify-center gap-3 p-[var(--space-6)]">
        <p className="text-body">{t('masterChat.roomFailed')}</p>
        <Button variant="outline" onClick={retryRoom}>{t('masterChat.retry')}</Button>
      </div>
    )
  } else if (!roomId) {
    body = <p role="status" className="flex flex-1 items-center justify-center p-[var(--space-6)] text-caption text-[var(--color-foreground-muted)]">{t('masterChat.loading')}</p>
  } else if (openHere) {
    body = <p role="status" className="flex flex-1 items-center justify-center p-[var(--space-6)] text-center text-caption text-[var(--color-foreground-muted)]">{t('masterChat.openHere')}</p>
  } else {
    body = <MasterChatConversation roomId={roomId} agentName={agent.name} />
  }

  const launcher = (
    <MasterChatLauncher ref={launcherRef} open={shown} agentName={agent?.name ?? null} onToggle={() => setOpen(!shown)} />
  )
  return (
    <div
      data-testid="master-chat"
      // In a room the composer sits at the bottom edge; lift the corner above it.
      style={{ ['--master-chat-bottom' as string]: onRoomPage ? 'calc(var(--footer-min-height) + var(--space-4))' : 'var(--space-6)' }}
      className="master-chat-widget pointer-events-none fixed bottom-[var(--master-chat-bottom)] right-[var(--space-6)] z-[45] flex flex-col items-end gap-[var(--space-3)]"
    >
      {shown && (
        <MasterChatPanel
          agent={agent}
          size={size}
          onClose={close}
          onOpenFull={roomId && !openHere ? () => { setOpen(false); navigate(`/rooms/${roomId}`) } : undefined}
        >
          {body}
        </MasterChatPanel>
      )}
      {dock ? createPortal(launcher, dock) : launcher}
    </div>
  )
}
