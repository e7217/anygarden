import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { fetchAgentLinkGraph } from '@/lib/agentLinks'
import { AGENT_CREATED_EVENT, type AgentCreatedDetail } from '@/lib/agentActions'
import { AGENT_MAP_PATH } from './useAgentWorkspace'

export const OVERVIEW_PATH = AGENT_MAP_PATH
/** With fewer agents the map has nothing to show; the welcome screen helps more. */
export const OVERVIEW_MIN_AGENTS = 2

/**
 * ROOM-16 — ``/`` with no room open sends a person with a team of agents
 * to the overview. ``checking`` holds the welcome screen back meanwhile so
 * it does not flash before the redirect; a failed check falls back to it.
 * ``agents`` is null until known, after a failed check and off this screen.
 */
export function useOverviewLanding(active: boolean): { state: 'checking' | 'welcome'; agents: AgentCreatedDetail[] | null } {
  const navigate = useNavigate()
  const [state, setState] = useState<'checking' | 'welcome'>('checking')
  const [agents, setAgents] = useState<AgentCreatedDetail[] | null>(null)

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    setState('checking')
    setAgents(null)
    fetchAgentLinkGraph(controller.signal)
      .then(graph => {
        if (graph.agents.length >= OVERVIEW_MIN_AGENTS) navigate(OVERVIEW_PATH, { replace: true })
        else {
          setAgents(graph.agents)
          setState('welcome')
        }
      })
      .catch(() => { if (!controller.signal.aborted) setState('welcome') })
    return () => controller.abort()
  }, [active, navigate])

  // The agent's settings can open over this screen, which then stays as it was.
  useEffect(() => {
    const onCreated = (event: Event) => {
      const created = (event as CustomEvent<AgentCreatedDetail>).detail
      setAgents(current => current && [...current.filter(agent => agent.id !== created.id), created])
    }
    window.addEventListener(AGENT_CREATED_EVENT, onCreated)
    return () => window.removeEventListener(AGENT_CREATED_EVENT, onCreated)
  }, [])

  return active ? { state, agents } : { state: 'welcome', agents: null }
}
