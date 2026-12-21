import { createContext, useContext } from 'react'

/** The workspace routes settings by ID. The sidebar handles direct messages. */
export const agentSettingsPath = (id: string) => `/agents/${encodeURIComponent(id)}/settings`

export type SettingsTarget = 'runtime' | 'workspace' | 'permissions'
export type AgentAction = 'direct-message' | 'settings'

export const AGENT_ACTION_EVENT = 'anygarden:agent:action'

export interface AgentActionDetail {
  agentId: string
  action: AgentAction
  target?: SettingsTarget
}

export function requestAgentAction(agentId: string, action: AgentAction, target?: SettingsTarget) {
  window.dispatchEvent(
    new CustomEvent<AgentActionDetail>(AGENT_ACTION_EVENT, { detail: target ? { agentId, action, target } : { agentId, action } }),
  )
}

/** True where the viewer may use agent actions (admins on the chat
 *  page). Defaults to false so shared/guest views render plain senders. */
export const AgentActionsContext = createContext(false)

export function useAgentActionsEnabled() {
  return useContext(AgentActionsContext)
}
