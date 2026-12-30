import { useCallback } from 'react'
import { useNavigate, type NavigateOptions } from 'react-router-dom'
import type { CreatedAgentOutcome } from '@/components/CreateAgentDialog'
import type { Agent } from '@/hooks/useAgents'
import { useRooms } from '@/hooks/useRooms'
import { AGENT_CREATED_EVENT, requestAgentAction, type AgentCreatedDetail } from '@/lib/agentActions'

/** Router state asking the chat page to put the caret in the composer. */
export interface ComposerFocusState { focusComposer?: boolean }

/**
 * AGT-14 — where creating an agent leads: the room it was created for when
 * that room is open, otherwise the 1:1 conversation the server made with it.
 * An agent whose key was not stored cannot answer yet, so settings opens.
 */
export function useOpenCreatedAgent({ openRoomId = null, go, onStay }: {
  openRoomId?: string | null
  /** Navigation that also closes the caller, e.g. the mobile drawer. */
  go?: (path: string, options?: NavigateOptions) => void
  /** Closes the caller when the open room is already the right place. */
  onStay?: () => void
} = {}) {
  const navigate = useNavigate()
  const { fetchAgentDMs } = useRooms()
  return useCallback(async (agent: Agent, { roomIds, keyFailed }: CreatedAgentOutcome) => {
    window.dispatchEvent(new CustomEvent<AgentCreatedDetail>(AGENT_CREATED_EVENT, { detail: { id: agent.id, name: agent.name } }))
    // The chat page only opens rooms the list knows.
    await fetchAgentDMs()
    if (keyFailed || !agent.dm_room_id) return requestAgentAction(agent.id, 'settings')
    if (openRoomId && roomIds.includes(openRoomId)) return onStay?.()
    const state: ComposerFocusState = { focusComposer: true }
    ;(go ?? navigate)(`/rooms/${agent.dm_room_id}`, { state })
  }, [fetchAgentDMs, go, navigate, onStay, openRoomId])
}
