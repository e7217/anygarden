// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import type { Agent } from '@/hooks/useAgents'
import { AGENT_ACTION_EVENT } from '@/lib/agentActions'
import { useOpenCreatedAgent } from './useOpenCreatedAgent'

const mocks = vi.hoisted(() => ({ fetchAgentDMs: vi.fn() }))
vi.mock('@/hooks/useRooms', () => ({ useRooms: () => ({ fetchAgentDMs: mocks.fetchAgentDMs }) }))

const agent = (dm_room_id: string | null = 'dm-new') => ({ id: 'new', name: 'Reviewer', dm_room_id }) as Agent
const actions: unknown[] = []
const onAction = (event: Event) => actions.push((event as CustomEvent).detail)

beforeEach(() => { actions.length = 0; window.addEventListener(AGENT_ACTION_EVENT, onAction) })
afterEach(() => { window.removeEventListener(AGENT_ACTION_EVENT, onAction); cleanup(); vi.clearAllMocks() })

async function open(created: Agent, outcome: { roomIds: string[]; keyFailed: boolean }, openRoomId?: string, onStay?: () => void) {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={['/start']}>{children}</MemoryRouter>
  const { result } = renderHook(() => ({ open: useOpenCreatedAgent({ openRoomId, onStay }), path: useLocation().pathname }), { wrapper })
  await act(() => result.current.open(created, outcome))
  return result.current.path
}

describe('where creating an agent leads [AGT-14]', () => {
  it('opens the new 1:1 conversation once the room list knows it', async () => {
    let known = false
    mocks.fetchAgentDMs.mockImplementation(async () => { known = true })
    expect(await open(agent(), { roomIds: [], keyFailed: false })).toBe('/rooms/dm-new')
    expect(known).toBe(true)
    expect(actions).toEqual([])
  })

  it('stays in the open room the agent joined', async () => {
    const onStay = vi.fn()
    expect(await open(agent(), { roomIds: ['planning'], keyFailed: false }, 'planning', onStay)).toBe('/start')
    expect(actions).toEqual([])
    // The drawer it was made from still has to close.
    expect(onStay).toHaveBeenCalledOnce()
  })

  it('leaves the open room when the agent did not join it', async () => {
    expect(await open(agent(), { roomIds: ['other'], keyFailed: false }, 'planning')).toBe('/rooms/dm-new')
  })

  it.each([
    ['the key was not stored', agent(), true],
    ['there is no conversation to open', agent(null), false],
  ])('opens settings when %s', async (_, created, keyFailed) => {
    expect(await open(created, { roomIds: [], keyFailed })).toBe('/start')
    expect(actions).toEqual([{ agentId: 'new', action: 'settings' }])
  })
})
