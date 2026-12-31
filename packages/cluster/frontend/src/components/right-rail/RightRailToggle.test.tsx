// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import RightRailToggle from './RightRailToggle'
import { RightSidebarLayoutProvider } from '@/hooks/useRightSidebarLayout'

const show = (props: Partial<Parameters<typeof RightRailToggle>[0]> = {}) =>
  render(<RightSidebarLayoutProvider><RightRailToggle count={3} waiting={0} {...props} /></RightSidebarLayoutProvider>)
const button = () => screen.getByTestId('right-rail-toggle')

beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) })
})
afterEach(cleanup)

it('[ROOM-19] starts closed, counts unfinished work and opens the list', () => {
  show()
  expect(button()).toHaveAccessibleName('Tasks 3')
  expect(button()).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(button())
  expect(button()).toHaveAttribute('aria-expanded', 'true')
  expect(localStorage.getItem('anygarden_room_work_open')).toBe('true')
})

it('[ROOM-19] says in words, not only with a dot, that something waits', () => {
  show({ waiting: 2 })
  expect(button()).toHaveAccessibleName('Tasks 3, 2 waiting for you')
  expect(screen.getByTestId('right-rail-waiting-dot')).toBeInTheDocument()
})

it('[ROOM-19] swaps an open thread for the list', () => {
  const onLeaveThread = vi.fn()
  localStorage.setItem('anygarden_room_work_open', 'true')
  show({ threadOpen: true, onLeaveThread })
  expect(button()).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(button())
  expect(onLeaveThread).toHaveBeenCalledOnce()
  expect(localStorage.getItem('anygarden_room_work_open')).toBe('true')
})
