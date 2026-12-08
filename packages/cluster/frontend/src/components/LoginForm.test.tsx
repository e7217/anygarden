// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const mocks = vi.hoisted(() => ({ setup: vi.fn() }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ login: vi.fn(), register: vi.fn() }) }))
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn(async (path: string) => {
  if (path === '/api/v1/auth/setup') return mocks.setup()
  throw new Error(`unexpected ${path}`)
}) }))

import LoginForm from './LoginForm'
afterEach(() => { cleanup(); vi.clearAllMocks() })

const selectedTab = () => screen.getByRole('tab', { selected: true })

it('[AUTH-10] opens on Create account while the node has no account yet', async () => {
  mocks.setup.mockResolvedValue({ ok: true, json: async () => ({ needs_first_account: true }) })
  render(<LoginForm />)
  await waitFor(() => expect(selectedTab()).toHaveTextContent('Create account'))
})

it('[AUTH-10] stays on Log in once an account exists', async () => {
  mocks.setup.mockResolvedValue({ ok: true, json: async () => ({ needs_first_account: false }) })
  render(<LoginForm />)
  await waitFor(() => expect(mocks.setup).toHaveBeenCalled())
  expect(selectedTab()).toHaveTextContent('Log in')
})

it('[AUTH-10] falls back to Log in when the setup check fails', async () => {
  mocks.setup.mockRejectedValue(new Error('offline'))
  render(<LoginForm />)
  await waitFor(() => expect(mocks.setup).toHaveBeenCalled())
  expect(selectedTab()).toHaveTextContent('Log in')
})

it('[AUTH-20] hides Create account once an admin closes sign-up', async () => {
  mocks.setup.mockResolvedValue({
    ok: true,
    json: async () => ({ needs_first_account: false, registration_open: false }),
  })
  render(<LoginForm />)
  expect(await screen.findByText(/Sign-up is closed on this server/)).toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: 'Create account' })).not.toBeInTheDocument()
})

it('[AUTH-20] keeps Create account for the first account even if sign-up is closed', async () => {
  mocks.setup.mockResolvedValue({
    ok: true,
    json: async () => ({ needs_first_account: true, registration_open: true }),
  })
  render(<LoginForm />)
  await waitFor(() => expect(selectedTab()).toHaveTextContent('Create account'))
})

it('[NODE-27] points a node that joined another server there instead of sign-up', async () => {
  mocks.setup.mockResolvedValue({
    ok: true,
    json: async () => ({
      needs_first_account: true,
      joined: { name: 'home-server', url: 'http://192.168.0.10:8000' },
    }),
  })
  render(<LoginForm />)
  expect(await screen.findByText('This computer runs agents for home-server')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Open home-server' })).toHaveAttribute('href', 'http://192.168.0.10:8000')
  expect(screen.queryByRole('tab')).not.toBeInTheDocument()

  screen.getByRole('button', { name: /Also use this computer on its own/ }).click()
  await waitFor(() => expect(selectedTab()).toHaveTextContent('Create account'))
})
