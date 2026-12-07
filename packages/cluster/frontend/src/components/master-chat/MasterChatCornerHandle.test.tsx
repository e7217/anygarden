// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import MasterChatCornerHandle from './MasterChatCornerHandle'

const BOUNDS = {
  width: { default: 416, min: 320, max: 900, step: 16 },
  height: { default: 640, min: 384, max: 800, step: 16 },
}

function setup(rendered = { width: 0, height: 0 }) {
  const panelRef = createRef<HTMLElement>()
  const onCommit = vi.fn()
  const onReset = vi.fn()
  render(
    <section ref={panelRef}>
      <MasterChatCornerHandle panelRef={panelRef} width={416} height={640} bounds={BOUNDS} onCommit={onCommit} onReset={onReset} />
    </section>,
  )
  const panel = panelRef.current!
  panel.getBoundingClientRect = () => rendered as DOMRect
  return { handle: screen.getByTestId('master-chat-resize-corner'), panel, onCommit, onReset }
}

beforeEach(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn()
})
afterEach(cleanup)

describe('[ROOM-18] MasterChatCornerHandle', () => {
  it('grows both sides when dragged up and left, committing once on release', () => {
    const { handle, panel, onCommit } = setup()
    expect(handle).toHaveAttribute('aria-hidden', 'true')
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, clientY: 300, pointerId: 1 })
    expect(document.body.style.cursor).toBe('nwse-resize')
    fireEvent.pointerMove(handle, { clientX: 400, clientY: 250, pointerId: 1 })
    expect(panel.style.getPropertyValue('--master-chat-w')).toBe('516px')
    expect(panel.style.getPropertyValue('--master-chat-h')).toBe('690px')
    expect(onCommit).not.toHaveBeenCalled()
    act(() => { fireEvent.pointerUp(handle, { pointerId: 1 }) })
    expect(onCommit.mock.calls).toEqual([[516, 690]])
    expect(document.body.style.cursor).toBe('')
  })

  it('clamps to the bounds', () => {
    const { handle, onCommit } = setup()
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, clientY: 300, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 900, clientY: -900, pointerId: 1 })
    act(() => { fireEvent.pointerUp(handle, { pointerId: 1 }) })
    expect(onCommit).toHaveBeenCalledWith(320, 800)
  })

  it('starts from the size on screen when the window held the panel smaller', () => {
    const { handle, panel } = setup({ width: 380, height: 500 })
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, clientY: 300, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 490, clientY: 290, pointerId: 1 })
    expect(panel.style.getPropertyValue('--master-chat-w')).toBe('390px')
    expect(panel.style.getPropertyValue('--master-chat-h')).toBe('510px')
  })

  it('a cancelled drag restores the stored size', () => {
    const { handle, panel, onCommit } = setup()
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, clientY: 300, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 400, clientY: 200, pointerId: 1 })
    fireEvent.pointerCancel(handle, { pointerId: 1 })
    expect(panel.style.getPropertyValue('--master-chat-w')).toBe('416px')
    expect(panel.style.getPropertyValue('--master-chat-h')).toBe('640px')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('resets on double click and cleans up when unmounted mid-drag', () => {
    const { handle, onReset } = setup()
    fireEvent.doubleClick(handle)
    expect(onReset).toHaveBeenCalledOnce()
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, clientY: 300, pointerId: 1 })
    cleanup()
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
  })
})
