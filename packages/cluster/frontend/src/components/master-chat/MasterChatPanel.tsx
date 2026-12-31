import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Maximize2, X } from 'lucide-react'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import PanelResizeHandle, { type PanelWidthBounds } from '@/components/PanelResizeHandle'
import { Button } from '@/components/ui/button'
import { MASTER_CHAT_SIZE } from '@/hooks/useMasterChatLayout'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MasterAgent } from '@/lib/masterChat'
import MasterChatCornerHandle from './MasterChatCornerHandle'

export interface MasterChatSize {
  width: number
  height: number
  setWidth: (px: number) => void
  setHeight: (px: number) => void
  resetSize: () => void
}

interface Props {
  agent: MasterAgent | null
  onClose: () => void
  /** Opens the DM as a normal room page; absent until the room exists. */
  onOpenFull?: () => void
  /** #1075 — desktop size, set by the edge and corner handles. */
  size: MasterChatSize
  children: ReactNode
}

const PANEL_ID = 'master-chat-panel'
// Space the panel keeps from the window: the side gutters, and above the
// launcher (48px) the gap between them plus the top gutter.
const GUTTER = 24
const LAUNCHER_AND_GAP = 44 + 12

function avatarKind(raw: string | null): AvatarKind | null {
  return raw === 'emoji' || raw === 'lucide' ? raw : null
}

/** The largest size the window leaves room for; keyboard End goes here. */
function useWindowBounds(panel: RefObject<HTMLElement | null>) {
  const measure = () => {
    const bottom = parseFloat(panel.current?.parentElement ? getComputedStyle(panel.current.parentElement).bottom : '') || GUTTER
    return {
      width: Math.max(MASTER_CHAT_SIZE.width.min, window.innerWidth - 2 * GUTTER),
      height: Math.max(MASTER_CHAT_SIZE.height.min, window.innerHeight - bottom - LAUNCHER_AND_GAP - GUTTER),
    }
  }
  const [max, setMax] = useState(measure)
  useEffect(() => {
    const update = () => setMax(measure())
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
    // measure reads only the ref and the window, so it never goes stale.
  }, [])
  return {
    width: { ...MASTER_CHAT_SIZE.width, max: max.width } as PanelWidthBounds,
    height: { ...MASTER_CHAT_SIZE.height, max: max.height } as PanelWidthBounds,
  }
}

/**
 * The floating chat panel (#1073): a card above the launcher on desktop,
 * the whole screen on phones. Not modal — the page behind stays usable.
 * On desktop its left edge, top edge and top-left corner resize it (#1075).
 */
export default function MasterChatPanel({ agent, onClose, onOpenFull, size, children }: Props) {
  const { t } = useLocale()
  const panelRef = useRef<HTMLElement>(null)
  const bounds = useWindowBounds(panelRef)
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Popovers inside (mentions) claim Escape with preventDefault first.
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    onClose()
  }
  return (
    <section
      ref={panelRef}
      id={PANEL_ID}
      role="dialog"
      aria-modal="false"
      aria-label={agent ? `${t('masterChat.title')} · ${agent.name}` : t('masterChat.title')}
      onKeyDown={onKeyDown}
      data-testid="master-chat-panel"
      style={{ '--master-chat-w': `${size.width}px`, '--master-chat-h': `${size.height}px` } as CSSProperties}
      // The saved size is capped by the window here, not rewritten, so a
      // window made smaller for a moment gives the size back when it grows.
      className="master-chat-panel pointer-events-auto relative flex flex-col bg-[var(--color-surface)] text-[var(--color-foreground)] max-md:fixed max-md:inset-0 md:h-[min(var(--master-chat-h),calc(100dvh-var(--master-chat-bottom)-var(--control-lg-height)-var(--space-6)-var(--space-3)))] md:w-[min(var(--master-chat-w),calc(100vw-2*var(--space-6)))] md:rounded-[var(--radius-lg)] md:border md:border-[var(--color-border)] md:shadow-deep"
    >
      <PanelResizeHandle
        panelRef={panelRef}
        controls={PANEL_ID}
        cssVar="--master-chat-w"
        edge="left"
        bounds={bounds.width}
        value={size.width}
        onCommit={size.setWidth}
        onReset={size.resetSize}
        label={t('masterChat.resizeWidth')}
        testId="master-chat-resize-width"
        showClassName="md:block"
      />
      <PanelResizeHandle
        panelRef={panelRef}
        controls={PANEL_ID}
        cssVar="--master-chat-h"
        edge="top"
        bounds={bounds.height}
        value={size.height}
        onCommit={size.setHeight}
        onReset={size.resetSize}
        label={t('masterChat.resizeHeight')}
        testId="master-chat-resize-height"
        showClassName="md:block"
      />
      <MasterChatCornerHandle
        panelRef={panelRef}
        width={size.width}
        height={size.height}
        bounds={bounds}
        onCommit={(width, height) => { size.setWidth(width); size.setHeight(height) }}
        onReset={size.resetSize}
      />
      {/* Clipping lives here so the handles can straddle the panel's border. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
        <header className="flex min-h-[var(--control-lg-height)] shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-[var(--space-4)] py-2">
          {agent && (
            <EntityAvatar
              id={agent.id}
              name={agent.name}
              kind="agent"
              engine={agent.engine}
              avatarKind={avatarKind(agent.avatar_kind)}
              avatarValue={agent.avatar_value}
              size="sm"
            />
          )}
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold">
            {agent ? agent.name : t('masterChat.title')}
          </h2>
          {onOpenFull && (
            <Button variant="ghost" size="icon" onClick={onOpenFull} aria-label={t('masterChat.openFull')} title={t('masterChat.openFull')} data-testid="master-chat-open-full">
              <Maximize2 aria-hidden="true" />
            </Button>
          )}
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('masterChat.close')} title={t('masterChat.close')} data-testid="master-chat-close">
            <X aria-hidden="true" />
          </Button>
        </header>
        {children}
      </div>
    </section>
  )
}
