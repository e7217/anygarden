import { useEffect, useRef, type PointerEvent, type RefObject } from 'react'
import type { PanelWidthBounds } from '@/components/PanelResizeHandle'

interface Props {
  panelRef: RefObject<HTMLElement | null>
  width: number
  height: number
  bounds: { width: PanelWidthBounds; height: PanelWidthBounds }
  onCommit: (width: number, height: number) => void
  onReset: () => void
}

/**
 * Top-left corner grip of the master chat panel (#1075): one diagonal drag
 * sets width and height together. Pointer only — the two edge separators
 * carry the keyboard, so this stays out of the accessibility tree.
 *
 * Like PanelResizeHandle, a drag previews through the panel's CSS
 * variables, commits once on release, and starts from the size on screen.
 */
export default function MasterChatCornerHandle({ panelRef, width, height, bounds, onCommit, onReset }: Props) {
  const drag = useRef<{ x: number; y: number; width: number; height: number; current: [number, number] } | null>(null)
  const clamp = (px: number, b: PanelWidthBounds) => Math.round(Math.min(b.max, Math.max(b.min, px)))

  const release = () => {
    const panel = panelRef.current
    if (panel) delete panel.dataset.resizing
    document.body.style.removeProperty('cursor')
    document.body.style.removeProperty('user-select')
  }

  const endDrag = (commit: boolean) => {
    const state = drag.current
    if (!state) return
    drag.current = null
    release()
    if (commit) {
      onCommit(...state.current)
      return
    }
    panelRef.current?.style.setProperty('--master-chat-w', `${width}px`)
    panelRef.current?.style.setProperty('--master-chat-h', `${height}px`)
  }

  useEffect(() => () => {
    if (!drag.current) return
    drag.current = null
    release()
  }, [panelRef])

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    // jsdom and a panel not laid out report 0; use the stored size then.
    const rect = panelRef.current?.getBoundingClientRect()
    const shownWidth = rect && rect.width > 0 ? Math.min(width, Math.round(rect.width)) : width
    const shownHeight = rect && rect.height > 0 ? Math.min(height, Math.round(rect.height)) : height
    drag.current = { x: e.clientX, y: e.clientY, width: shownWidth, height: shownHeight, current: [shownWidth, shownHeight] }
    if (panelRef.current) panelRef.current.dataset.resizing = 'true'
    document.body.style.cursor = 'nwse-resize'
    document.body.style.userSelect = 'none'
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const state = drag.current
    if (!state) return
    // Anchored bottom-right: moving up and left grows the panel.
    const next: [number, number] = [
      clamp(state.width + state.x - e.clientX, bounds.width),
      clamp(state.height + state.y - e.clientY, bounds.height),
    ]
    state.current = next
    panelRef.current?.style.setProperty('--master-chat-w', `${next[0]}px`)
    panelRef.current?.style.setProperty('--master-chat-h', `${next[1]}px`)
  }

  return (
    <div
      aria-hidden="true"
      data-testid="master-chat-resize-corner"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => endDrag(true)}
      onPointerCancel={() => endDrag(false)}
      onLostPointerCapture={() => endDrag(true)}
      onDoubleClick={onReset}
      className="absolute -left-1 -top-1 z-20 hidden size-3 cursor-nwse-resize touch-none md:block"
    />
  )
}
