// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAgentLinkView } from './useAgentLinkView'
afterEach(() => localStorage.clear())
it('restores a user’s positions and viewport without mixing users', () => {
  const { result, rerender, unmount } = renderHook(({ user }) => useAgentLinkView(user), { initialProps: { user: 'u1' } })
  act(() => { result.current.saveCenters({ a: { x: 8, y: 16 } }); result.current.saveViewport({ x: 4, y: 5, zoom: 0.8 }) })
  rerender({ user: 'u2' })
  expect(result.current.view.centers).toEqual({})
  rerender({ user: 'u1' })
  expect(result.current.view.viewport).toEqual({ x: 4, y: 5, zoom: 0.8 })
  unmount()
  const restored = renderHook(() => useAgentLinkView('u1'))
  expect(restored.result.current.view.centers.a).toEqual({ x: 8, y: 16 })
})
it('discards malformed coordinates and out-of-range zoom', () => {
  localStorage.setItem('anygarden_agent_links_view_v1_u', JSON.stringify({ positions: { a: { x: null, y: 2 }, b: { x: 1, y: 2 } }, viewport: { x: 0, y: 0, zoom: 100 } }))
  const { result } = renderHook(() => useAgentLinkView('u'))
  expect(result.current.view.centers).toEqual({ b: { x: 21, y: 22 } })
  expect(result.current.view.viewport).toBeUndefined()
})

it('preserves the old hub centre and zoom across a change in link count without overwriting v1', () => {
  const v1 = JSON.stringify({ positions: { hub: { x: 24, y: 10 } }, viewport: { x: 3, y: -4, zoom: 1.2 } })
  localStorage.setItem('anygarden_agent_links_view_v1_u', v1)
  const { result, unmount } = renderHook(() => useAgentLinkView('u', new Map([['hub', 20]])))
  expect(result.current.view.centers.hub).toEqual({ x: 64, y: 50 })
  unmount()
  const next = renderHook(() => useAgentLinkView('u', new Map([['hub', 1]])))
  expect(next.result.current.view.centers.hub).toEqual({ x: 64, y: 50 })
  expect(next.result.current.view.viewport).toEqual({ x: 3, y: -4, zoom: 1.2 })
  expect(localStorage.getItem('anygarden_agent_links_view_v1_u')).toBe(v1)
})
