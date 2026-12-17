import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AGENT_ACTION_EVENT, agentSettingsPath, type AgentActionDetail } from '@/lib/agentActions'
import type { LinkSelection } from '@/components/agent-links/AgentLinksCanvas'

export const AGENT_MAP_PATH = '/agents/links'
export const AGENT_MEMBERS_PATH = '/agents/members'
export const AGENT_RUNS_PATH = '/agents/runs'
export const emptyFilters = { query: '', status: '', engine: '' }
export type MemberFilters = typeof emptyFilters
interface View {
  owner: string
  selection: LinkSelection
  filters: MemberFilters
  scroll: number
  focus?: 'row' | 'detail'
}

const ViewContext = createContext<{ current: View | null } | null>(null)

// A visit to a room unmounts the workspace. Retain only the last view,
// with no admin records, searches in the URL, or persistent storage.
export function AgentWorkspaceProvider({ children }: { children: ReactNode }) {
  const last = useRef<View | null>(null)
  const navigate = useNavigate()
  const { pathname } = useLocation()
  useLayoutEffect(() => {
    function onAction(event: Event) {
      const { agentId, action } = (event as CustomEvent<AgentActionDetail>).detail
      if (action !== 'settings' || !agentId || pathname === agentSettingsPath(agentId)) return
      navigate(agentSettingsPath(agentId), { state: { settingsFrom: pathname } })
    }
    window.addEventListener(AGENT_ACTION_EVENT, onAction)
    return () => window.removeEventListener(AGENT_ACTION_EVENT, onAction)
  }, [navigate, pathname])
  return <ViewContext.Provider value={last}>{children}</ViewContext.Provider>
}

// The caller keys the workspace on identity and role.
export function useAgentWorkspace(owner: string) {
  const last = useContext(ViewContext)
  const view = useRef<View>(
    last?.current?.owner === owner ? last.current : { owner, selection: null, filters: emptyFilters, scroll: 0 },
  )
  const [selection, setSelection] = useState(view.current.selection)
  const [filters, setFilters] = useState(view.current.filters)
  useLayoutEffect(() => {
    view.current.selection = selection
    view.current.filters = filters
    if (last) last.current = view.current
  }, [last, selection, filters])
  return { selection, setSelection, filters, setFilters, view }
}
