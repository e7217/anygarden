// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { MASTER_CHAT_SIZE, useMasterChatLayout } from './useMasterChatLayout'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('[ROOM-18] useMasterChatLayout size', () => {
  it('starts at the default size', () => {
    const { result } = renderHook(() => useMasterChatLayout())
    expect(result.current.width).toBe(MASTER_CHAT_SIZE.width.default)
    expect(result.current.height).toBe(MASTER_CHAT_SIZE.height.default)
  })

  it('clamps, saves and restores the size, and resets it', () => {
    const { result, unmount } = renderHook(() => useMasterChatLayout())
    act(() => result.current.setWidth(100))
    act(() => result.current.setHeight(700.4))
    expect(result.current.width).toBe(MASTER_CHAT_SIZE.width.min)
    expect(result.current.height).toBe(700)
    unmount()

    const again = renderHook(() => useMasterChatLayout()).result
    expect(again.current.width).toBe(MASTER_CHAT_SIZE.width.min)
    expect(again.current.height).toBe(700)
    act(() => again.current.resetSize())
    expect(again.current.width).toBe(MASTER_CHAT_SIZE.width.default)
    expect(again.current.height).toBe(MASTER_CHAT_SIZE.height.default)
    expect(localStorage.getItem('anygarden_master_chat_width')).toBeNull()
  })

  it('ignores a stored value that is not a number', () => {
    localStorage.setItem('anygarden_master_chat_width', 'wide')
    const { result } = renderHook(() => useMasterChatLayout())
    expect(result.current.width).toBe(MASTER_CHAT_SIZE.width.default)
  })

  it('works when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const { result } = renderHook(() => useMasterChatLayout())
    act(() => result.current.setWidth(500))
    expect(result.current.width).toBe(500)
  })
})
