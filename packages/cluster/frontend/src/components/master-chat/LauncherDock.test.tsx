// @vitest-environment jsdom
import { createPortal } from 'react-dom'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LauncherDockProvider, HeaderLauncherDock, useLauncherDock } from './LauncherDock'

function TestLauncher() {
  const dock = useLauncherDock()
  const button = <button>Chat</button>
  return dock ? createPortal(button, dock) : button
}

function Frame({ page }: { page: boolean }) {
  return (
    <LauncherDockProvider>
      {page && <header><HeaderLauncherDock /></header>}
      <TestLauncher />
    </LauncherDockProvider>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('returns one launcher to the floating host when the page or breakpoint changes', () => {
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => media)
  const { rerender } = render(<Frame page />)
  const inHeader = () => !!screen.getByRole('button', { name: 'Chat' }).closest('header')
  expect(inHeader()).toBe(true)
  rerender(<Frame page={false} />)
  expect(inHeader()).toBe(false)
  rerender(<Frame page />)
  expect(inHeader()).toBe(true)
  act(() => {
    media.matches = false
    media.dispatchEvent(new Event('change'))
  })
  expect(inHeader()).toBe(false)
})
