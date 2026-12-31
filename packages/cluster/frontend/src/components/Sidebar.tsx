import { useState, useEffect, useMemo, useCallback, useRef, type CSSProperties, type ReactNode } from 'react'
import BrandMark from '@/components/BrandMark'
import { useNavigate, useLocation, type NavigateOptions } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { useSystemVersion, useUpdateStatus } from '@/hooks/useSystemVersion'
import { BADGE_POLL_MS, useMachinePairing } from '@/hooks/useMachinePairing'
import { AGENT_MAP_PATH } from '@/hooks/useAgentWorkspace'
import { useAgentLinks } from '@/hooks/useAgentLinks'
import { useAgents, type Agent } from '@/hooks/useAgents'
import { useRooms, type Room } from '@/hooks/useRooms'
import { useSidebarLayout } from '@/hooks/useSidebarLayout'
import { useSidebarSplit } from '@/hooks/useSidebarSplit'
import { useModalDrawer } from '@/hooks/useModalDrawer'
import { deleteRoom, deleteRoomFailure } from '@/lib/roomDelete'
import { useOpenCreatedAgent } from '@/hooks/useOpenCreatedAgent'
import { requestAgentAction, AGENT_ACTION_EVENT, type AgentActionDetail } from '@/lib/agentActions'
import { agentStatusLabel, deriveAgentOnline } from '@/lib/agent-liveness'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog'
import PresenceDot from '@/components/PresenceDot'
import MachineBadge from '@/components/MachineBadge'
import UpdateDot from '@/components/UpdateDot'
import RespondingIndicator from '@/components/RespondingIndicator'
import { useInboxCount } from '@/hooks/useInboxCount'
import { ActiveTurnsContext, useActiveTurns, useActiveTurnsContext } from '@/hooks/useActiveTurns'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import RoomEditDialog from '@/components/RoomEditDialog'
import SidebarProjectMenu from '@/components/SidebarProjectMenu'
import SidebarRoomMenu from '@/components/SidebarRoomMenu'
import SidebarAdminMenu, { AdminDestinations, isAdminDestination } from '@/components/SidebarAdminMenu'
import SidebarResizeHandle from '@/components/SidebarResizeHandle'
import SidebarSplitHandle, { SIDEBAR_SPLIT_VAR, splitPercent } from '@/components/SidebarSplitHandle'
import AgentSettingsMenu from '@/components/AgentSettingsMenu'
import SidebarCreateAgentDialog from '@/components/SidebarCreateAgentDialog'
import { useLocale } from '@/i18n/LocaleProvider'
import SidebarPreferencesMenu from '@/components/SidebarPreferencesMenu'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import {
  Hash, Plus, ChevronDown, ChevronRight, LogOut, MessageSquare, X,
  Folder, FolderOpen, Pin, PinOff, GripVertical, PanelLeftClose, Link2, Inbox, Workflow,
} from 'lucide-react'
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove, SortableContext, sortableKeyboardCoordinates,
  verticalListSortingStrategy, useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

// Tree node for rendering the sidebar room list. The server
// returns a flat list per project; we reshape it here so each
// node carries its children. Depth starts at 0 for rooms that
// sit directly under a project (``parent_room_id === null``)
// and increments with each sub-room level.
interface RoomTreeNode {
  room: Room
  depth: number
  children: RoomTreeNode[]
}

/**
 * Build a parent → children tree from the flat room list.
 *
 * Orphans (a room whose ``parent_room_id`` points at a room
 * that isn't in the list — possible if the admin deleted the
 * parent and the cascade-detach turned ``parent_room_id`` to
 * NULL, or if the user can see the child but not the parent
 * because of permissions) are promoted to depth 0 so they
 * still show up in the sidebar instead of being silently
 * hidden.
 */
function buildRoomTree(rooms: Room[]): RoomTreeNode[] {
  const byId = new Map<string, RoomTreeNode>()
  for (const r of rooms) {
    byId.set(r.id, { room: r, depth: 0, children: [] })
  }

  const roots: RoomTreeNode[] = []
  for (const node of byId.values()) {
    const parentId = node.room.parent_room_id ?? null
    if (parentId && byId.has(parentId)) {
      const parent = byId.get(parentId)!
      parent.children.push(node)
    } else {
      // Either genuinely top-level or a visible orphan whose
      // parent is unreachable. Either way: render at the root.
      roots.push(node)
    }
  }

  // Assign depth with a BFS walk from the roots so every node
  // has an absolute depth regardless of insertion order.
  const assignDepth = (node: RoomTreeNode, depth: number): void => {
    node.depth = depth
    // Sort children by name for a deterministic sidebar order.
    node.children.sort((a, b) => a.room.name.localeCompare(b.room.name))
    for (const child of node.children) {
      assignDepth(child, depth + 1)
    }
  }
  roots.sort((a, b) => a.room.name.localeCompare(b.room.name))
  for (const root of roots) assignDepth(root, 0)

  return roots
}

/**
 * Resolve the Agent backing a given DM room (#71).
 *
 * The DM-room tuple from ``useRooms().agentDMs`` doesn't include
 * the agent's lifecycle state — it comes from
 * ``useAgents()`` (admin-gated). We bridge the two by:
 *   1. ``representative_agent_id`` (authoritative; server sets
 *      this on DM creation).
 *   2. Fallback to name match stripping the ``"DM: "`` prefix —
 *      covers older DMs where the representative agent wasn't
 *      persisted. Brittle if the admin renames an agent, but
 *      falls through to "offline" which is the safe default.
 */
function findAgentForDM(dm: Room, agents: Agent[]): Agent | undefined {
  if (dm.representative_agent_id) {
    const byId = agents.find(a => a.id === dm.representative_agent_id)
    if (byId) return byId
  }
  const target = dm.name.replace(/^DM:\s*/, '').trim()
  if (!target) return undefined
  return agents.find(a => a.name === target)
}

/** Resolve group labels from the public directory only for members with multiple chats. */
function MemberChats({ dms, selectedRoom, onGo }: {
  dms: Room[]
  selectedRoom: string | null
  onGo: (path: string) => void
}) {
  const groups = new Map<string, Room[]>()
  for (const dm of dms) {
    const key = dm.representative_agent_id ?? dm.id
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(dm)
  }
  const renderRoom = (dm: Room, nested = false) => {
    const label = dm.name.replace(/^DM:\s*/, '')
    return (
      <button
        key={dm.id}
        onClick={() => onGo(`/rooms/${dm.id}`)}
        data-testid={`sidebar-dm-${dm.id}`}
        className={`flex min-h-[var(--control-sm-height)] w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-caption font-medium transition-colors ${
          selectedRoom === dm.id
            ? 'bg-[var(--color-surface)] shadow-whisper text-[var(--color-foreground)]'
            : 'text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]'
        }`}
      >
        {nested ? <MessageSquare size={14} aria-hidden /> : <EntityAvatar
          id={dm.representative_agent_id ?? dm.id}
          name={label}
          kind="agent"
          size="xs"
        />}
        <span className="min-w-0 truncate">{label}</span>
        <RoomStatus roomId={dm.id} hasUpdates={dm.has_updates} />
      </button>
    )
  }
  const multiple = [...groups.values()].some(group => group.length > 1)
  return (
    <div className="flex flex-col gap-0.5">
      {multiple ? <GroupedChats groups={groups} renderRoom={renderRoom} /> : dms.map(dm => renderRoom(dm))}
    </div>
  )
}

function GroupedChats({ groups, renderRoom }: {
  groups: Map<string, Room[]>
  renderRoom: (dm: Room, nested?: boolean) => ReactNode
}) {
  const { graph } = useAgentLinks()
  const names = new Map(graph?.agents.map(agent => [agent.id, agent.name]))
  return [...groups].map(([id, rooms]) => {
    const name = names.get(id)
    if (!name || rooms.length < 2) return rooms.map(dm => renderRoom(dm))
    return (
      <div key={id} role="group" aria-label={name}>
        <div className="flex min-h-[var(--control-sm-height)] items-center gap-2 px-2 text-caption font-medium">
          <EntityAvatar id={id} name={name} kind="agent" size="xs" />
          <span className="truncate">{name}</span>
        </div>
        <div className="ms-4 border-s border-[var(--color-border)] ps-1">
          {[...rooms].sort((a, b) => a.name.localeCompare(b.name)).map(dm => renderRoom(dm, true))}
        </div>
      </div>
    )
  })
}

interface SidebarProps {
  agentStore?: ReturnType<typeof useAgents>
  selectedRoom: string | null
  /** Mobile off-canvas open state. Desktop (md+) is always visible. */
  open?: boolean
  onClose?: () => void
  /** Requests from the empty chat state reuse the sidebar's dialogs. */
  createProjectRequest?: number
  createRoomRequest?: number
  createAgentRequest?: number
}

export default function Sidebar({
  agentStore,
  selectedRoom,
  open = false,
  onClose,
  createProjectRequest = 0,
  createRoomRequest = 0,
  createAgentRequest = 0,
}: SidebarProps) {
  const { t } = useLocale()
  const { confirm, notify } = useFeedback()
  const { user, logout } = useAuth()
  // #115 — desktop collapse state/toggle/Ctrl+B now live in a shared
  // provider so every page hosting <Sidebar> gets identical behaviour
  // without prop drilling. The hook throws when used outside the
  // provider, matching useRooms's discipline.
  const { collapsed, toggleCollapsed, width } = useSidebarLayout()
  const panelRef = useRef<HTMLElement>(null)
  const { desktop, active: drawerActive } = useModalDrawer({ open, onClose, panelRef, desktopMinWidth: 768 })
  const hidden = desktop ? collapsed : !open

  // Ctrl/Cmd+B → toggle collapse (#106). Registered here so the
  // shortcut only binds on routes that actually render <Sidebar>
  // (Login/Guest pages share the provider but don't mount Sidebar,
  // so Cmd+B stays a no-op there instead of eating the keystroke).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault()
        toggleCollapsed()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [toggleCollapsed])
  const {
    projects, rooms, agentDMs, createProject, deleteProject, createRoom, fetchRooms,
    pinRoom, reorderPinnedRooms, reorderProjects,
  } = useRooms()
  const navigate = useNavigate()
  const location = useLocation()
  const isAdmin = !!user?.is_admin
  const inAdmin = isAdmin && isAdminDestination(location.pathname)
  const [showChats, setShowChats] = useState(false)
  const adminExpanded = inAdmin && !showChats
  const inAgents = location.pathname.startsWith('/agents/')
  // MSG-09 — guests can't reach the endpoint; their sidebar has no rooms to mark.
  const isGuest = localStorage.getItem('anygarden_is_guest') === '1'
  const activeTurns = useActiveTurns(!isGuest)
  const inboxCount = useInboxCount(!isGuest)

  // #546 — server version (all users) + admin-only cached update status.
  const serverVersion = useSystemVersion()
  const { updates } = useUpdateStatus(isAdmin)
  const updateAvailable = updates.some((u) => u.update_available)
  // #1081 — admins see when a LAN machine asks to connect.
  const { requests: pairingRequests } = useMachinePairing(isAdmin, { pollMs: BADGE_POLL_MS })
  const pairingWaiting = pairingRequests.filter((r) => !r.approved).length

  // Edit dialog state lives at the sidebar root (not inside
  // ``SidebarRoomMenu``) so closing the menu doesn't unmount the
  // dialog while the user is typing. ``editRoomId === null`` means
  // the dialog is closed.
  const [editRoomId, setEditRoomId] = useState<string | null>(null)

  // Pointer needs a small drag-distance activation so a simple
  // click on the room label still navigates — only a genuine drag
  // (>= 6px) kicks the DnD session off. Keyboard sensor gives
  // Space/Enter pick-up and arrow-key movement out of the box.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // #995 — the caller's own project order. Failures roll back inside
  // ``reorderProjects``; tell the user the order was not kept.
  const projectIds = useMemo(() => projects.map(p => p.id), [projects])
  const canReorderProjects = projects.length > 1
  // Pointer only: the drag source is the name button, where Space/Enter
  // must keep toggling the project. Keyboard reordering goes through
  // the project menu.
  const projectSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  )
  // The click that ends a drag lands on the dragged name button; skip it
  // so a drop does not also open or close the project. Cleared after
  // that click has been dispatched.
  const projectDragRef = useRef(false)
  const releaseProjectDrag = () => {
    setTimeout(() => { projectDragRef.current = false }, 0)
  }
  const moveProject = (from: number, to: number) => {
    reorderProjects(arrayMove(projectIds, from, to)).catch(() => {
      notify({ message: t('chat.projectOrderFailed'), tone: 'error' })
    })
  }

  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('anygarden_expanded_projects')
      return saved ? new Set(JSON.parse(saved)) : new Set()
    } catch { return new Set() }
  })

  useEffect(() => {
    try {
      localStorage.setItem(
        'anygarden_expanded_projects',
        JSON.stringify(Array.from(expandedProjects)),
      )
    } catch { /* ignore */ }
  }, [expandedProjects])
  // ROOM-23 — the open room's project unfolds once per visit, so the room is
  // always findable; folding it by hand is respected until the next room.
  const revealedRef = useRef<string | null>(null)
  const currentProjectId = useMemo(
    () => selectedRoom ? Object.keys(rooms).find(id => rooms[id].some(room => room.id === selectedRoom && !room.pinned)) ?? null : null,
    [rooms, selectedRoom],
  )
  useEffect(() => {
    if (!selectedRoom || !currentProjectId || revealedRef.current === selectedRoom) return
    revealedRef.current = selectedRoom
    setExpandedProjects(prev => prev.has(currentProjectId) ? prev : new Set(prev).add(currentProjectId))
  }, [selectedRoom, currentProjectId])
  const splitRef = useRef<HTMLDivElement>(null)
  const {
    ratio,
    setRatio,
    resetRatio,
    projectsCollapsed,
    toggleProjects,
    agentsCollapsed,
    toggleAgents,
  } = useSidebarSplit()
  const [createAgentOpen, setCreateAgentOpen] = useState(false)
  const [newProjectName, setNewProjectName] = useState('')
  const [newRoomName, setNewRoomName] = useState('')
  const [roomProjectId, setRoomProjectId] = useState('')
  const [projectDialogOpen, setProjectDialogOpen] = useState(false)
  const [roomDialogOpen, setRoomDialogOpen] = useState(false)
  const [roomNeedsProjectChoice, setRoomNeedsProjectChoice] = useState(false)
  const [roomFromEmptyState, setRoomFromEmptyState] = useState(false)
  const lastProjectRequest = useRef(0)
  const lastRoomRequest = useRef(0)

  useEffect(() => {
    if (createProjectRequest === 0 || createProjectRequest === lastProjectRequest.current) return
    lastProjectRequest.current = createProjectRequest
    setNewProjectName('')
    setProjectDialogOpen(true)
  }, [createProjectRequest])

  useEffect(() => {
    if (createRoomRequest === 0 || createRoomRequest === lastRoomRequest.current) return
    lastRoomRequest.current = createRoomRequest
    setRoomProjectId(projects.length === 1 ? projects[0].id : '')
    setRoomNeedsProjectChoice(projects.length > 1)
    setRoomFromEmptyState(true)
    setNewRoomName('')
    setRoomDialogOpen(true)
  }, [createRoomRequest, projects])

  useEffect(() => {
    if (createAgentRequest > 0) setCreateAgentOpen(true)
  }, [createAgentRequest])
  // Delete-project confirmation target. ``null`` means the dialog
  // is closed. When set, the dialog shows the cascade warning if
  // the project has any rooms (``rooms[id].length > 0``) and a
  // plain confirmation otherwise.
  const [deleteProjectTarget, setDeleteProjectTarget] = useState<
    { id: string; name: string } | null
  >(null)

  const toggleProject = (id: string) => {
    setExpandedProjects(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // Pre-compute the tree for each project so the render loop
  // does not recompute on every draw. Keyed by project_id so
  // we get a stable reference per project for
  // ``RoomTreeBranch``. Pinned top-level rooms are lifted into a
  // separate section and skipped here so they don't double up.
  const { pinnedRooms, projectTrees } = useMemo(() => {
    // Build the tree first. Splitting a flat list loses the parent of a
    // pinned room's children and incorrectly promotes them to project roots.
    const allPinned: RoomTreeNode[] = []
    const trees: Record<string, RoomTreeNode[]> = {}
    for (const [projectId, list] of Object.entries(rooms)) {
      const roots = buildRoomTree(list)
      const pinned = (node: RoomTreeNode) => node.room.pinned && !node.room.parent_room_id
      allPinned.push(...roots.filter(pinned))
      trees[projectId] = roots.filter(node => !pinned(node))
    }
    allPinned.sort((a, b) => (a.room.sort_order ?? 0) - (b.room.sort_order ?? 0))
    return { pinnedRooms: allPinned, projectTrees: trees }
  }, [rooms])

  // Mirror of ChatPage.handleDeleteRoom (see ChatPage.tsx:217-250).
  // Copied rather than extracted to a shared hook because the
  // sidebar's control flow (navigate only when the deleted room is
  // the selected one; refetch the project's rooms regardless) does
  // not line up with ChatPage's single-room context. Keeping it
  // inlined keeps the two call sites independently evolvable.
  const handleDeleteRoom = useCallback(async (roomId: string, projectId: string, roomName: string) => {
    const ok = await confirm({
      title: t('chat.deleteRoomTitle', { name: roomName }),
      description: t('chat.deleteRoomDescription'),
      confirmLabel: t('chat.delete'),
      destructive: true,
    })
    if (!ok) return
    try {
      const result = await deleteRoom(roomId)
      if (result.ok) {
        // The WS ``room_deleted`` broadcast will also trigger a
        // full ``refetch`` via RoomsProvider's invalidate listener.
        // The explicit fetchRooms here keeps the UI snappy for the
        // acting user without waiting on the round-trip.
        await fetchRooms(projectId)
        if (selectedRoom === roomId) navigate('/')
        return
      }
      notify({ message: deleteRoomFailure(result, t('chat.failedDeleteRoom', { status: result.status }), t('chat.deleteRoomActiveExecution')), tone: 'error' })
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), tone: 'error' })
    }
  }, [fetchRooms, navigate, selectedRoom, t, confirm, notify])

  // ``editRoomId`` alone isn't enough for the refetch-after-save
  // callback — we need the project id too. Build a room→project
  // map from the same ``rooms`` store the tree renders from.
  const roomProjectLookup = useMemo(() => {
    const m = new Map<string, string>()
    for (const [pid, list] of Object.entries(rooms)) {
      for (const r of list ?? []) m.set(r.id, pid)
    }
    return m
  }, [rooms])

  const handleCreateProject = async () => {
    if (!newProjectName.trim()) return
    try {
      await createProject(newProjectName.trim())
      setNewProjectName('')
      setProjectDialogOpen(false)
    } catch { /* ignore */ }
  }

  // Called from the confirm dialog once the user accepts the
  // cascade warning. Snapshot the affected room ids BEFORE the
  // delete so the post-delete navigate check still works — the
  // optimistic local-state drop in ``deleteProject`` clears
  // ``rooms[projectId]`` immediately.
  const handleDeleteProject = useCallback(async (projectId: string) => {
    const affected = new Set((rooms[projectId] ?? []).map(r => r.id))
    try {
      await deleteProject(projectId)
      setDeleteProjectTarget(null)
      // If the user was viewing a room inside the deleted project,
      // route them to the home screen — staying on a now-gone room
      // would render a permanent 404 shell.
      if (selectedRoom && affected.has(selectedRoom)) navigate('/')
      // Drop the project from the expanded set so re-creating a
      // project with the same id later doesn't inherit a stale flag.
      setExpandedProjects(prev => {
        if (!prev.has(projectId)) return prev
        const next = new Set(prev)
        next.delete(projectId)
        return next
      })
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), tone: 'error' })
    }
  }, [deleteProject, navigate, rooms, selectedRoom, notify])

  const handleCreateRoom = async () => {
    if (!newRoomName.trim() || !roomProjectId) return
    try {
      const room = await createRoom(roomProjectId, newRoomName.trim())
      setNewRoomName('')
      setRoomDialogOpen(false)
      if (roomFromEmptyState && room?.id) {
        navigate(`/rooms/${room.id}`)
        onClose?.()
      }
      setRoomFromEmptyState(false)
    } catch { /* ignore */ }
  }

  const openNewRoomDialog = (projectId: string) => {
    setRoomProjectId(projectId)
    setRoomNeedsProjectChoice(false)
    setRoomFromEmptyState(false)
    setNewRoomName('')
    setRoomDialogOpen(true)
  }

  // Close the drawer when navigating on mobile.
  const go = (path: string, options?: NavigateOptions) => {
    navigate(path, options)
    onClose?.()
  }

  return (
    <ActiveTurnsContext.Provider value={activeTurns}>
      {/* Mobile backdrop */}
      {open && (
        <button
          type="button"
          aria-label={t('chat.closeSidebar')}
          data-drawer-overlay="workspace-sidebar"
          tabIndex={-1}
          className="fixed inset-0 z-30 bg-[var(--color-overlay)] backdrop-blur-[1px] md:hidden"
          onClick={onClose}
        />
      )}

      <aside
        ref={panelRef}
        data-testid="sidebar-root"
        data-navigation-drawer
        role={drawerActive ? 'dialog' : undefined}
        aria-modal={drawerActive || undefined}
        aria-label="Anygarden"
        tabIndex={-1}
        id="workspace-sidebar"
        aria-hidden={hidden || undefined}
        inert={hidden}
        // #967 — the desktop width is the user's (``--sidebar-w``). It may
        // shrink toward its 208px floor when the chat column needs its
        // ``--chat-min-w``; the mobile drawer keeps w-64.
        style={{ '--sidebar-w': `${width}px` } as CSSProperties}
        className={`
          workspace-ui fixed inset-y-0 left-0 z-40 flex h-full w-64 shrink-0 flex-col border-r border-[var(--color-border)] bg-[var(--color-surface-alt)]
          transform ${open ? 'transition-transform duration-200 ease-out' : 'transition-none'}
          ${open ? 'visible translate-x-0 shadow-deep' : 'invisible -translate-x-full'}
          ${collapsed
            ? 'md:invisible md:-translate-x-full md:w-0 md:overflow-hidden md:border-r-0'
            : 'md:visible md:relative md:z-auto md:translate-x-0 md:w-[var(--sidebar-w)] md:min-w-52 md:shrink'}
        `}
      >
      {desktop && !collapsed && <SidebarResizeHandle panelRef={panelRef} />}
      {/* Wordmark first; the desktop collapse toggle and the mobile close
          button share the trailing slot (#827). */}
      <div className="flex h-[var(--agent-header-height)] shrink-0 items-center gap-2 px-3">
        <button
          type="button"
          onClick={() => go('/')}
          aria-label={t('chat.goHome')}
          className="flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-sm)] px-1 text-left text-body font-semibold tracking-tight text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)]"
        >
          <BrandMark />
          <span className="truncate">Anygarden</span>
        </button>
        <button
          type="button"
          className="hidden h-[var(--control-icon-size)] w-[var(--control-icon-size)] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] md:inline-flex"
          onClick={toggleCollapsed}
          aria-label={t('chat.collapseSidebar')}
          aria-expanded={true}
          aria-controls="workspace-sidebar"
          data-testid="sidebar-collapse"
          title={t('chat.collapseSidebarShortcut')}
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
        <button
          type="button"
          className="flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] md:hidden"
          onClick={onClose}
          data-drawer-close
          aria-label={t('chat.closeSidebar')}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Everything from the overview link to the agents list is navigation;
          the footer (preferences, admin, logout) stays outside. */}
      <nav aria-label={t('workspace.navigation')} className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-0.5 px-2 pb-2">
        {[
          { path: AGENT_MAP_PATH, active: inAgents, icon: Workflow, label: t('agentLinks.navLabel'), testId: 'sidebar-agent-links' },
          { path: '/inbox', active: location.pathname === '/inbox', icon: Inbox, label: t('inbox.title'), testId: 'sidebar-inbox' },
        ].map(({path, active, icon: Icon, label, testId}) => (
          <button key={path} type="button" onClick={() => go(path)} aria-current={active ? 'page' : undefined} data-testid={testId}
            className={`flex min-h-[var(--control-height)] w-full items-center gap-2 rounded-[var(--radius-sm)] px-2 text-caption font-medium aria-[current=page]:font-semibold ${active ? 'bg-[var(--color-surface-selected)] text-[var(--color-brand-text)]' : 'text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)]'}`}>
            <Icon aria-hidden className="size-4 shrink-0" />{label}
            {path === '/inbox' && inboxCount > 0 && (
              <span className="ml-auto rounded-[var(--radius-xs)] bg-[var(--color-surface)] px-1.5 text-badge font-semibold tabular-nums" title={t('inbox.mine')}>
                {inboxCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {inAdmin && (
        <div className="px-2 pb-1">
          <button
            type="button"
            aria-expanded={adminExpanded}
            aria-controls="admin-destinations"
            onClick={() => setShowChats(value => !value)}
            className="flex min-h-[var(--control-height)] w-full items-center justify-between rounded-[var(--radius-sm)] px-2 text-caption font-semibold hover:bg-[var(--color-surface-hover)]"
          >
            {t('navigation.adminSettings')}
            {adminExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
        </div>
      )}
      <div id="admin-destinations" hidden={!adminExpanded} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {adminExpanded && (
          <AdminDestinations
            pathname={location.pathname}
            updateAvailable={updateAvailable}
            pairingWaiting={pairingWaiting}
            onGo={go}
          />
        )}
      </div>

      {/* Projects & agents split (#928). Each section scrolls on its own
          under a fixed header, so a long room tree no longer pushes the
          agents off-screen. While both are open the boundary between
          them is draggable; ``--sidebar-split`` is the agents section's
          share of the height. Each section keeps a 96px floor. */}
      <div
        ref={splitRef}
        hidden={adminExpanded}
        data-testid="sidebar-sections"
        className="flex min-h-0 flex-1 flex-col"
        style={{ [SIDEBAR_SPLIT_VAR]: splitPercent(ratio) } as CSSProperties}
      >
        <section
          aria-labelledby="sidebar-projects-heading"
          data-testid="sidebar-projects-section"
          className={`flex flex-col ${projectsCollapsed ? 'shrink-0' : 'min-h-24 flex-1'}`}
        >
          {/* Projects section header — same shape as the agents header so
              project creation reads as part of this section (#827). */}
          <div className="flex shrink-0 items-center gap-1 px-2 pt-2">
            <button
              type="button"
              id="sidebar-projects-heading"
              onClick={toggleProjects}
              aria-expanded={!projectsCollapsed}
              aria-controls="sidebar-projects-list"
              data-testid="sidebar-projects-toggle"
              className="flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center gap-1 px-2 text-badge font-semibold text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)] transition-colors"
            >
              <span className="min-w-0 truncate">{t('chat.projects')}</span>
              {projectsCollapsed
                ? <ChevronRight className="ml-auto h-3 w-3 shrink-0" />
                : <ChevronDown className="ml-auto h-3 w-3 shrink-0" />}
            </button>
            <button
              type="button"
              onClick={() => setProjectDialogOpen(true)}
              aria-label={t('chat.newProject')}
              title={t('chat.newProject')}
              data-testid="sidebar-add-project"
              className="inline-flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <ScrollArea id="sidebar-projects-list" className={projectsCollapsed ? 'hidden' : 'min-h-0 flex-1'}>
            <div className="px-2 pb-2">
              {/* Pinned section — top-level pinned rooms across all
                  projects, ordered by ``sort_order`` (#47). The
                  ``DndContext`` scope is intentionally local to the
                  pinned section so drags outside the section never
                  trigger reorder logic. */}
              {pinnedRooms.length > 0 && (
                <div className="mb-2">
                  <div className="flex items-center gap-1 px-2 py-1 text-badge font-semibold text-[var(--color-foreground-muted)]">
                    <Pin className="h-3 w-3" />
                    {t('chat.pinned')}
                  </div>
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(event: DragEndEvent) => {
                      const { active, over } = event
                      if (!over || active.id === over.id) return
                      const ids = pinnedRooms.map(node => node.room.id)
                      const from = ids.indexOf(String(active.id))
                      const to = ids.indexOf(String(over.id))
                      if (from === -1 || to === -1) return
                      const nextOrder = arrayMove(ids, from, to)
                      void reorderPinnedRooms(nextOrder)
                    }}
                  >
                    <SortableContext
                      items={pinnedRooms.map(node => node.room.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      <div className="flex flex-col gap-0.5">
                        {pinnedRooms.map(({ room, children }) => (
                          <PinnedRoomItem
                            key={room.id}
                            room={room}
                            selectedRoom={selectedRoom}
                            onGo={go}
                            onUnpin={() => { void pinRoom(room.id, false) }}
                            menu={isAdmin && !room.shared_channel && (
                              <SidebarRoomMenu roomId={room.id} onRename={() => setEditRoomId(room.id)}
                                onDelete={() => { if (room.project_id) void handleDeleteRoom(room.id, room.project_id, room.name) }} />
                            )}
                          >
                            <RoomTreeBranch nodes={children} selectedRoom={selectedRoom} onGo={go}
                              onPin={roomId => { void pinRoom(roomId, true) }} isAdmin={isAdmin}
                              projectId={room.project_id ?? ''} onRename={setEditRoomId}
                              onDelete={(roomId, name) => { if (room.project_id) void handleDeleteRoom(roomId, room.project_id, name) }} />
                          </PinnedRoomItem>
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>
                </div>
              )}

              {/* Projects in the caller's own order (#995). A separate
                  ``DndContext`` from the pinned section so the two
                  lists never reorder each other. */}
              <DndContext
                sensors={projectSensors}
                collisionDetection={closestCenter}
                onDragStart={() => { projectDragRef.current = true }}
                onDragCancel={releaseProjectDrag}
                onDragEnd={(event: DragEndEvent) => {
                  releaseProjectDrag()
                  const { active, over } = event
                  if (!over || active.id === over.id) return
                  const from = projectIds.indexOf(String(active.id))
                  const to = projectIds.indexOf(String(over.id))
                  if (from === -1 || to === -1) return
                  moveProject(from, to)
                }}
              >
                <SortableContext items={projectIds} strategy={verticalListSortingStrategy}>
                  {projects.map((project, index) => (
                    <SortableProject key={project.id} id={project.id} disabled={!canReorderProjects}>
                      {dragListeners => (
                        <>
                          {/* Project header row: the expand/collapse <button>
                              and the overflow-menu trigger live side-by-side
                              inside a ``group`` container so the menu fades
                              in on hover without nesting interactive elements
                              (which would be invalid HTML). ``relative`` anchors
                              the menu's absolute-positioned popover. */}
                          <div className="group relative flex items-center rounded-[var(--radius-sm)] hover:bg-[var(--color-surface-hover)] transition-colors">
                            {/* The name button both toggles the project and, with a
                                pointer, drags it (#995): a drag starts only after 6px
                                of movement, so a plain click still toggles. Keyboard
                                and touch users move projects from the menu. */}
                            <button
                              type="button"
                              {...dragListeners}
                              onClick={() => {
                                if (projectDragRef.current) return
                                toggleProject(project.id)
                              }}
                              aria-expanded={expandedProjects.has(project.id)}
                              data-testid={`sidebar-project-${project.id}`}
                              className="text-caption font-medium flex min-h-[var(--control-sm-height)] flex-1 min-w-0 items-center px-2 text-left text-[var(--color-foreground)]"
                            >
                              {expandedProjects.has(project.id)
                                ? <FolderOpen aria-hidden className="mr-2 size-4 shrink-0 text-[var(--color-brand-text)]" />
                                : <Folder aria-hidden className="mr-2 size-4 shrink-0 text-[var(--color-foreground-muted)]" />}
                              <span className="truncate">{project.name}</span>
                            </button>
                            {/* Move actions are there whenever there is something to
                                reorder (#995); delete only for callers who may (#783).
                                With neither, there is no menu. */}
                            {(canReorderProjects || project.can_delete) && (
                              <SidebarProjectMenu
                                projectId={project.id}
                                onDelete={project.can_delete
                                  ? () => setDeleteProjectTarget({ id: project.id, name: project.name })
                                  : undefined}
                                onMoveUp={canReorderProjects
                                  ? (index > 0 ? () => moveProject(index, index - 1) : null)
                                  : undefined}
                                onMoveDown={canReorderProjects
                                  ? (index < projects.length - 1 ? () => moveProject(index, index + 1) : null)
                                  : undefined}
                              />
                            )}
                            {/* Open/closed state at the row's right edge. The name
                                button carries ``aria-expanded`` for assistive tech,
                                so this is a pointer-only extra target. */}
                            <span
                              aria-hidden="true"
                              onClick={() => toggleProject(project.id)}
                              data-testid={`sidebar-project-chevron-${project.id}`}
                              className="flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] shrink-0 cursor-pointer items-center justify-center text-[var(--color-foreground-subtle)]"
                            >
                              {expandedProjects.has(project.id)
                                ? <ChevronDown className="h-4 w-4" />
                                : <ChevronRight className="h-4 w-4" />}
                            </span>
                          </div>

                          {expandedProjects.has(project.id) && (
                            <div className="ml-3 mt-0.5 flex flex-col gap-0.5">
                              <RoomTreeBranch
                                nodes={projectTrees[project.id] ?? []}
                                selectedRoom={selectedRoom}
                                onGo={go}
                                onPin={(roomId) => { void pinRoom(roomId, true) }}
                                isAdmin={isAdmin}
                                projectId={project.id}
                                onRename={(roomId) => setEditRoomId(roomId)}
                                onDelete={(roomId, name) => {
                                  void handleDeleteRoom(roomId, project.id, name)
                                }}
                              />

                              <button
                                onClick={() => openNewRoomDialog(project.id)}
                                className="flex min-h-[var(--control-sm-height)] w-full items-center rounded-[var(--radius-sm)] px-2 text-caption font-medium text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] transition-colors"
                              >
                                <Plus className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />
                                <span>{t('chat.newRoom')}</span>
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </SortableProject>
                  ))}
                </SortableContext>
              </DndContext>

              {projects.length === 0 && (
                <p className="text-caption font-medium text-[var(--color-foreground-muted)] px-2 py-4 text-center">
                  {t('chat.noProjects')}
                </p>
              )}
            </div>
          </ScrollArea>
        </section>
        {/* Agents DM section.
            Admin users see presence dots next to each DM (driven by
            ``useAgents()`` — an admin-gated endpoint). Non-admins
            get the same DM list without dots, to avoid a 403 on the
            agents fetch and to avoid a misleading "offline
            everywhere" dot for guest sessions. See #71.
            Admins always get the section so its "add agent" action is
            reachable before the first agent exists. */}
        {(isAdmin || agentDMs.length > 0) && (
          <>
            {!projectsCollapsed && !agentsCollapsed && (
              <SidebarSplitHandle
                containerRef={splitRef}
                controls="sidebar-agents-section"
                ratio={ratio}
                onRatioChange={setRatio}
                onReset={resetRatio}
              />
            )}
            <section
              id="sidebar-agents-section"
              aria-labelledby="sidebar-agents-heading"
              data-testid="sidebar-agents-section"
              className={`flex flex-col border-t border-[var(--color-border)] ${
                agentsCollapsed ? 'shrink-0'
                : projectsCollapsed ? 'min-h-24 flex-1'
                : 'min-h-24 shrink grow-0 basis-[var(--sidebar-split)]'
              }`}
            >
              <div className="flex shrink-0 items-center gap-1 px-2 pt-2">
                <button
                  type="button"
                  id="sidebar-agents-heading"
                  onClick={toggleAgents}
                  aria-expanded={!agentsCollapsed}
                  aria-controls="sidebar-agents-list"
                  className="flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center gap-1 px-2 text-badge font-semibold text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)] transition-colors"
                >
                  <span className="min-w-0 truncate">{t('agentLinks.chats')}</span>
                  {agentsCollapsed
                    ? <ChevronRight className="ml-auto h-3 w-3 shrink-0" />
                    : <ChevronDown className="ml-auto h-3 w-3 shrink-0" />}
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setCreateAgentOpen(true)}
                    aria-label={t('chat.addAgent')}
                    title={t('chat.addAgent')}
                    data-testid="sidebar-add-agent"
                    className="inline-flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                )}
              </div>
              <ScrollArea id="sidebar-agents-list" className={agentsCollapsed ? 'hidden' : 'min-h-0 flex-1'}>
                <div className="px-2 pb-2">
                  {isAdmin ? (
                    // Stays mounted while collapsed so the creation dialog survives.
                    <AgentDMListAdmin
                      store={agentStore}
                      dms={agentsCollapsed ? [] : agentDMs}
                      selectedRoom={selectedRoom}
                      onGo={go}
                      onCloseDrawer={onClose}
                      createAgentOpen={createAgentOpen}
                      onCreateAgentOpenChange={setCreateAgentOpen}
                    />
                  ) : !agentsCollapsed && (
                    <MemberChats dms={agentDMs} selectedRoom={selectedRoom} onGo={go} />
                  )}
                </div>
              </ScrollArea>
            </section>
          </>
        )}
      </div>
      </nav>

      {/* New Project dialog — opened from the projects section header. */}
      <Dialog open={projectDialogOpen} onOpenChange={setProjectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('chat.createProject')}</DialogTitle>
            <DialogDescription>{t('workspace.createProjectDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <Input
              placeholder={t('chat.projectName')}
              aria-label={t('chat.projectName')}
              value={newProjectName}
              onChange={e => setNewProjectName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleCreateProject()}
            />
          </div>
          <DialogFooter>
            <Button onClick={handleCreateProject} disabled={!newProjectName.trim()}>
              {t('chat.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename room dialog — reused from ChatPage's room settings
          menu. Rendered only while ``editRoomId`` is set so the
          load-on-mount effect inside the dialog fires once per
          edit session, matching ChatPage's usage pattern. */}
      {editRoomId && (
        <RoomEditDialog
          roomId={editRoomId}
          open={editRoomId !== null}
          onOpenChange={(o) => { if (!o) setEditRoomId(null) }}
          onSaved={() => {
            const pid = roomProjectLookup.get(editRoomId)
            if (pid) void fetchRooms(pid)
          }}
        />
      )}

      {/* New Room dialog */}
      <Dialog open={roomDialogOpen} onOpenChange={(next) => {
        setRoomDialogOpen(next)
        if (!next) setRoomFromEmptyState(false)
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('chat.createRoom')}</DialogTitle>
            <DialogDescription>{t('workspace.createRoomDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {roomNeedsProjectChoice && (
              <div className="space-y-2">
                <label htmlFor="sidebar-new-room-project" className="block text-caption font-medium">{t('chat.project')}</label>
                <Select
                  id="sidebar-new-room-project"
                  value={roomProjectId}
                  onChange={(event) => setRoomProjectId(event.target.value)}
                >
                  <option value="">{t('chat.selectProject')}</option>
                  {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </Select>
              </div>
            )}
            <Input
              placeholder={t('chat.roomName')}
              aria-label={t('chat.roomName')}
              value={newRoomName}
              onChange={e => setNewRoomName(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleCreateRoom()}
            />
          </div>
          <DialogFooter>
            <Button onClick={handleCreateRoom} disabled={!newRoomName.trim() || !roomProjectId}>
              {t('chat.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete project confirmation dialog. Message branches on
          whether the project has any rooms — a plain confirmation
          for empty projects, a cascade warning (with the exact
          room count) when rooms would be removed alongside it. */}
      <Dialog
        open={deleteProjectTarget !== null}
        onOpenChange={(o) => { if (!o) setDeleteProjectTarget(null) }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('chat.deleteProject')}</DialogTitle>
          </DialogHeader>
          {deleteProjectTarget && (() => {
            const roomCount = (rooms[deleteProjectTarget.id] ?? []).length
            return (
              // The consequence text doubles as the dialog's description.
              <DialogDescription asChild className="space-y-2 py-2 text-caption text-[var(--color-foreground)]">
              <div>
                {roomCount === 0 ? (
                  <p>{t('chat.deleteProjectEmptyPrompt', { name: deleteProjectTarget.name })}</p>
                ) : (
                  <p>{t('chat.deleteProjectRoomsPrompt', { name: deleteProjectTarget.name, count: roomCount })}</p>
                )}
                <p className="text-[var(--color-foreground-muted)]">{t('chat.cannotUndo')}</p>
              </div>
              </DialogDescription>
            )
          })()}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteProjectTarget(null)}>
              {t('chat.cancel')}
            </Button>
            <Button
              variant="destructive"
              data-testid="sidebar-project-delete-confirm"
              onClick={() => {
                if (deleteProjectTarget) void handleDeleteProject(deleteProjectTarget.id)
              }}
            >
              {t('chat.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* User info */}
      <div data-testid="sidebar-footer" className="min-h-[var(--footer-min-height)] relative flex shrink-0 items-center justify-between gap-2 border-t border-[var(--color-border)] px-3 py-2">
        <SidebarPreferencesMenu email={user?.email} serverVersion={serverVersion} isAdmin={isAdmin} />
        <div className="flex shrink-0 items-center gap-1">
          {isAdmin && !inAdmin && (
            <SidebarAdminMenu
              pathname={location.pathname}
              updateAvailable={updateAvailable}
              pairingWaiting={pairingWaiting}
              onGo={go}
            />
          )}
          <Button variant="ghost" size="icon" onClick={logout} title={t('chat.logout')} aria-label={t('chat.logout')} className="min-h-[var(--control-sm-height)] w-[var(--control-icon-size)]">
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </div>
      </aside>
    </ActiveTurnsContext.Provider>
  )
}

/** MSG-09 — a room row's trailing status: answering wins over unread,
 *  which comes back once the answer lands. */
function RoomStatus({ roomId, hasUpdates }: { roomId: string; hasUpdates?: boolean }) {
  const { roomIds } = useActiveTurnsContext()
  if (roomIds.has(roomId)) return <RespondingIndicator className="ml-auto" />
  return hasUpdates ? <UpdateDot className="ml-auto" /> : null
}

/**
 * Recursive renderer for the sidebar room tree. Expects the
 * pre-built list from ``buildRoomTree`` (roots only — children
 * are rendered by this component's own recursion).
 *
 * Indentation: 12px per depth level, capped so deeply-nested
 * threads don't push the room label off the visible area in
 * the 256px sidebar.
 */
interface RoomTreeBranchProps {
  nodes: RoomTreeNode[]
  selectedRoom: string | null
  onGo: (path: string) => void
  onPin: (roomId: string) => void
  isAdmin: boolean
  projectId: string
  onRename: (roomId: string) => void
  onDelete: (roomId: string, roomName: string) => void
}

function RoomTreeBranch(props: RoomTreeBranchProps) {
  const { nodes, ...rest } = props
  return (
    <>
      {nodes.map(node => (
        <RoomTreeNodeView key={node.room.id} node={node} {...rest} />
      ))}
    </>
  )
}

function RoomTreeNodeView({
  node,
  selectedRoom,
  onGo,
  onPin,
  isAdmin,
  onRename,
  onDelete,
}: Omit<RoomTreeBranchProps, 'nodes' | 'projectId'> & { node: RoomTreeNode }) {
  const { t } = useLocale()
  // Cap the padding so that at depth >= 4 the label stays visible.
  // Deep threads are rare in practice and the user can still use
  // the room header's parent breadcrumb for navigation.
  const indentPx = Math.min(node.depth, 4) * 12

  const isSelected = selectedRoom === node.room.id
  // Pin action is only offered for top-level rooms — sub-rooms are
  // contextually tied to their parent and shouldn't float out of
  // the tree (#47 scope).
  const canPin = node.depth === 0

  return (
    <>
      <div
        className={`group relative flex w-full items-center rounded-[var(--radius-sm)] mb-0.5 ${
          isSelected
            ? 'bg-[var(--color-surface)] shadow-whisper'
            : 'hover:bg-[var(--color-surface-hover)]'
        }`}
      >
        <button
          onClick={() => onGo(`/rooms/${node.room.id}`)}
          style={{ paddingLeft: `${indentPx + 8}px` }}
          className={`flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center pr-2 text-caption font-medium transition-colors ${
            isSelected
              ? 'text-[var(--color-foreground)]'
              : 'text-[var(--color-foreground-muted)] group-hover:text-[var(--color-foreground)]'
          }`}
          data-testid={`sidebar-room-${node.room.id}`}
        >
          {node.room.shared_channel
            ? <Link2 aria-label={t('federation.sharedChannel')} className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />
            : <Hash className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />}
          <span className="min-w-0 truncate">{node.room.name}</span>
          <RoomStatus roomId={node.room.id} hasUpdates={node.room.has_updates} />
        </button>
        {canPin && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onPin(node.room.id) }}
            title={t('chat.pinToTop')}
            aria-label={t('chat.pinRoom', { name: node.room.name })}
            data-testid={`sidebar-pin-${node.room.id}`}
            className="flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] shrink-0 items-center justify-center rounded text-[var(--color-foreground-subtle)] opacity-100 transition-opacity hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
          >
            <Pin className="h-3 w-3" />
          </button>
        )}
        {isAdmin && !node.room.shared_channel && (
          <SidebarRoomMenu
            roomId={node.room.id}
            onRename={() => onRename(node.room.id)}
            onDelete={() => onDelete(node.room.id, node.room.name)}
          />
        )}
      </div>
      {node.children.length > 0 && (
        <RoomTreeBranch
          nodes={node.children}
          selectedRoom={selectedRoom}
          onGo={onGo}
          onPin={onPin}
          isAdmin={isAdmin}
          projectId=""
          onRename={onRename}
          onDelete={onDelete}
        />
      )}
    </>
  )
}

/**
 * Admin-only DM list variant (#71).
 *
 * Broken out so ``useAgents()`` — which hits an admin-gated
 * endpoint — only mounts for admins. The parent Sidebar conditionally
 * renders this vs the plain DM list based on ``user.is_admin``.
 *
 * Issue #105 — each admin row exposes the same ``AgentSettingsMenu``
 * that AdminMachines uses (Edit avatar / Edit manifest / Manage
 * rooms / Activity / Copy ID / Delete). Handlers and dialog state
 * are duplicated from AdminMachines rather than shared via a hook:
 * the two call sites differ in their post-delete refetch (AdminMachines
 * refreshes its machine detail, sidebar refreshes the DM list) and
 * coupling them would force one site's ``onChange`` shape onto the
 * other. See plan §3.2 decision 2 for the full rationale.
 */
// #237 — user-scoped localStorage for per-agent DM tree expansion.
// Pattern borrowed from #234's topology layout hook — same try/catch
// shield so Safari private mode doesn't blow up the sidebar.
function loadExpandedAgents(userId: string | undefined): Set<string> {
  if (!userId) return new Set()
  try {
    const raw = localStorage.getItem(`anygarden_expanded_agents_v1_${userId}`)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((v): v is string => typeof v === 'string'))
  } catch {
    return new Set()
  }
}

function saveExpandedAgents(
  userId: string | undefined,
  expanded: Set<string>,
): void {
  if (!userId) return
  try {
    localStorage.setItem(
      `anygarden_expanded_agents_v1_${userId}`,
      JSON.stringify([...expanded]),
    )
  } catch {
    /* private-mode: swallow */
  }
}

interface AdminDMProps {
  dms: Room[]
  selectedRoom: string | null
  onGo: (path: string, options?: NavigateOptions) => void
  onCloseDrawer?: () => void
  createAgentOpen: boolean
  onCreateAgentOpenChange: (open: boolean) => void
}

function AgentDMListAdmin({store, ...props}: AdminDMProps & {store?: ReturnType<typeof useAgents>}) {
  return store ? <AdminConversations {...props} store={store}/> : <StandaloneConversations {...props}/>
}

function StandaloneConversations(props: AdminDMProps) {
  const store = useAgents()
  return <AdminConversations {...props} store={store}/>
}

function AdminConversations({
  store, dms, selectedRoom, onGo, onCloseDrawer, createAgentOpen, onCreateAgentOpenChange,
}: AdminDMProps & {store: ReturnType<typeof useAgents>}) {
  const { t } = useLocale()
  const { agentIds: activeAgentIds } = useActiveTurnsContext()
  const { confirm, notify } = useFeedback()
  const {
    agents,
    createAgent,
    updateAgent,
    fetchEngineCatalog,
    availableEngines,
  } = store
  const { agentDMs: allDMs, fetchAgentDMs, createAgentDM } = useRooms()
  const { user } = useAuth()
  const userId = user?.id

  // #237 — track which agent rows have their DM tree expanded.
  // Populated lazily from localStorage on mount so the state persists
  // across page reloads per-user (mirroring #234 topology pattern).
  const [expandedAgents, setExpandedAgents] = useState<Set<string>>(
    () => loadExpandedAgents(userId),
  )
  useEffect(() => {
    setExpandedAgents(loadExpandedAgents(userId))
  }, [userId])

  const toggleExpanded = useCallback(
    (agentId: string) => {
      setExpandedAgents(prev => {
        const next = new Set(prev)
        if (next.has(agentId)) next.delete(agentId)
        else next.add(agentId)
        saveExpandedAgents(userId, next)
        return next
      })
    },
    [userId],
  )

  const handleCreateDM = useCallback(
    async (agentId: string) => {
      try {
        const room = await createAgentDM(agentId)
        // Auto-expand the agent tree when a new DM is added so the
        // user sees the freshly created row without a second click.
        setExpandedAgents(prev => {
          const next = new Set(prev)
          next.add(agentId)
          saveExpandedAgents(userId, next)
          return next
        })
        onGo(`/rooms/${room.id}`)
      } catch (e) {
        console.warn('createAgentDM failed', e)
      }
    },
    [createAgentDM, onGo, userId],
  )

  // #241 — DM rename dialog. ``editDMRoomId`` mirrors the project
  // rooms ``editRoomId`` state in the Sidebar root; kept local here
  // because AgentDMListAdmin owns the DM tree and the root doesn't
  // thread its dialog state into this sub-tree.
  const [editDMRoomId, setEditDMRoomId] = useState<string | null>(null)

  const handleDeleteDM = useCallback(
    async (roomId: string, displayName: string) => {
      const ok = await confirm({
        title: t('chat.deleteConversationTitle', { name: displayName }),
        description: t('chat.deleteConversationDescription'),
        confirmLabel: t('chat.delete'),
        destructive: true,
      })
      if (!ok) return
      const result = await deleteRoom(roomId)
      if (result.ok) {
        // Refresh the DM list immediately; the WS ``room_deleted``
        // broadcast will also fan out, but this keeps the acting
        // user's UI snappy without waiting on the round-trip.
        fetchAgentDMs()
        // Navigate away if the deleted DM was the currently open one.
        if (selectedRoom === roomId) onGo('/')
        return
      }
      notify({ message: deleteRoomFailure(result, t('chat.failedDeleteConversation', { status: result.status }), t('chat.deleteRoomActiveExecution')), tone: 'error' })
    },
    [fetchAgentDMs, onGo, selectedRoom, t, confirm, notify],
  )

  const openCreatedAgent = useOpenCreatedAgent({ openRoomId: selectedRoom, go: onGo, onStay: onCloseDrawer })

  // Agent actions requested outside the sidebar (a chat message's sender
  // menu). Direct message reuses the agent's existing DM when there is
  // one and creates it otherwise.
  const agentActionRef = useRef<(detail: AgentActionDetail) => void>(() => {})
  const openingDM = useRef(false)
  agentActionRef.current = async ({ agentId, action }) => {
    if (action === 'settings' || openingDM.current) return
    // The agent list may not have arrived yet; the room itself names its agent.
    const find = (list: Room[]) => list.find(dm =>
      dm.representative_agent_id === agentId || findAgentForDM(dm, agents)?.id === agentId)
    // ``dms`` is empty while the agents section is collapsed; use the full list.
    let existing = find(allDMs)
    if (!existing) {
      // Creating always makes another room, so "none" has to be a fresh answer
      // and not a list that is still loading or failed to load.
      openingDM.current = true
      try {
        const fresh = await fetchAgentDMs()
        if (!fresh) return notify({ message: t('chat.conversationsLoadFailed'), tone: 'error' })
        existing = find(fresh)
        if (!existing) return await handleCreateDM(agentId)
      } finally { openingDM.current = false }
    }
    onGo(`/rooms/${existing.id}`)
  }
  useEffect(() => {
    const onAction = (e: Event) => agentActionRef.current((e as CustomEvent<AgentActionDetail>).detail)
    window.addEventListener(AGENT_ACTION_EVENT, onAction)
    return () => window.removeEventListener(AGENT_ACTION_EVENT, onAction)
  }, [])

  // #148 Part 2 — flip agent-side ambient opt-out. ``updateAgent``
  // already calls ``fetchAgents`` on success, so the next render
  // reads the fresh flag and the check mark updates without any
  // extra wiring here.
  const handleToggleContextWindowOptOut = async (
    agentId: string,
    current: boolean,
  ) => {
    try {
      await updateAgent(agentId, {
        context_window_opt_out: !current,
        context_window_opt_out_set: true,
      })
    } catch {
      // The Sidebar has no top-level error banner; swallowing keeps
      // the DM list quiet. The admin can retry by clicking again.
    }
  }

  // #237 — group DMs by agent. Each agent's DM list is sorted by
  // name so the ordering stays stable across re-renders. Orphan
  // DMs (where ``findAgentForDM`` can't resolve a matching agent
  // row) fall into a separate "unowned" bucket rendered at the end.
  const grouped = useMemo(() => {
    const byAgent = new Map<string, { agent: Agent; dms: Room[] }>()
    const orphans: Room[] = []
    for (const dm of dms) {
      const agent = findAgentForDM(dm, agents)
      if (!agent) {
        orphans.push(dm)
        continue
      }
      const bucket = byAgent.get(agent.id)
      if (bucket) bucket.dms.push(dm)
      else byAgent.set(agent.id, { agent, dms: [dm] })
    }
    for (const { dms: list } of byAgent.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name))
    }
    return { byAgent, orphans }
  }, [dms, agents])

  return (
    <div className="flex flex-col gap-0.5">
      {[...grouped.byAgent.values()].map(({ agent, dms: agentDms }) => {
        const machineOffline = agent.machine_online === false
        const online = deriveAgentOnline(agent.actual_state, { machineOffline })
        const displayState = agentStatusLabel(agent.actual_state, { machineOffline })
        // Adaptive: single-DM agents render inline without a toggle
        // chevron (plan §3.2 decision 5). Two+ DMs render a collapsible
        // tree with the DM list underneath.
        const hasMultipleDMs = agentDms.length > 1
        const agentHasUpdates = hasMultipleDMs && agentDms.some(dm => dm.has_updates)
        const isExpanded = !hasMultipleDMs || expandedAgents.has(agent.id)
        // For single-DM agents the row itself navigates to the DM so
        // the clickable area feels identical to the pre-#237 behaviour.
        // For multi-DM agents the row toggles expansion and the DM
        // children are the click targets.
        const soloDM = !hasMultipleDMs ? agentDms[0] : null
        const soloIsSelected = soloDM ? selectedRoom === soloDM.id : false
        return (
          <div key={agent.id} className="flex flex-col">
            <div
              // --presence-ring tracks the row fill so the avatar's
              // presence dot stays cut out of it on hover/selection (#869).
              className={`group relative flex w-full items-center rounded-[var(--radius-sm)] transition-colors ${
                soloIsSelected
                  ? 'bg-[var(--color-surface)] shadow-whisper [--presence-ring:var(--color-surface)]'
                  : '[--presence-ring:var(--color-surface-alt)] hover:bg-[var(--color-surface-hover)] hover:[--presence-ring:var(--color-surface-hover)]'
              }`}
            >
              <button
                onClick={() => {
                  if (soloDM) onGo(`/rooms/${soloDM.id}`)
                  else toggleExpanded(agent.id)
                }}
                data-testid={
                  soloDM
                    ? `sidebar-dm-${soloDM.id}`
                    : `sidebar-agent-${agent.id}`
                }
                className={`flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-caption font-medium transition-colors ${
                  soloIsSelected
                    ? 'text-[var(--color-foreground)]'
                    : 'text-[var(--color-foreground-muted)] group-hover:text-[var(--color-foreground)]'
                }`}
              >
                {hasMultipleDMs ? (
                  isExpanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0" />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0" />
                  )
                ) : null}
                <EntityAvatar
                  id={agent.id}
                  name={agent.name}
                  kind="agent"
                  engine={agent.engine}
                  size="xs"
                  avatarKind={
                    (agent.avatar_kind as AvatarKind | null | undefined) ?? null
                  }
                  avatarValue={agent.avatar_value ?? null}
                  presence={{ variant: 'agent', online, agentState: displayState, working: activeAgentIds.has(agent.id) }}
                />
                <span className="min-w-0 truncate" title={agent.name}>
                  {agent.name}
                </span>
                <MachineBadge placement={agent.placement} online={!machineOffline} />
                {soloDM && <RoomStatus roomId={soloDM.id} hasUpdates={soloDM.has_updates} />}
                {hasMultipleDMs && (
                  // #243 — hide the DM count on hover so the space is
                  // handed back to the name while the action buttons
                  // (``+`` new DM + ``⋯`` settings) are revealed. On
                  // mouse-out the badge fades back in; the information
                  // is never lost, only toggled with the user's intent.
                  <span className="ml-auto flex shrink-0 items-center gap-1.5 group-hover:hidden">
                    {agentHasUpdates && <UpdateDot />}
                    <span className="rounded-full bg-[var(--color-surface-hover)] px-1.5 text-badge font-semibold text-[var(--color-foreground-muted)]">
                      {agentDms.length}
                    </span>
                  </span>
                )}
              </button>
              <span
                // Mouse users reveal actions over the row; names keep the full
                // width at rest. Touch users retain visible, separate targets.
                // Background matches the row's own (hover/selected) fill so only
                // the button under the pointer is highlighted, not the whole group.
                className={`mr-1 inline-flex shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] ${soloIsSelected ? 'bg-[var(--color-surface)]' : 'bg-[var(--color-surface-hover)]'} opacity-100 transition-opacity md:pointer-fine:absolute md:pointer-fine:right-0 md:pointer-fine:pointer-events-none md:pointer-fine:opacity-0 md:group-hover:pointer-events-auto md:group-hover:opacity-100 md:group-focus-within:pointer-events-auto md:group-focus-within:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100`}
                data-testid={`sidebar-agent-actions-${agent.id}`}
              >
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    void handleCreateDM(agent.id)
                  }}
                  title={t('chat.newConversation')}
                  aria-label={t('chat.newConversation')}
                  className="inline-flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-selected)] hover:text-[var(--color-foreground)]"
                  data-testid={`sidebar-new-dm-${agent.id}`}
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <AgentSettingsMenu
                  compact
                  onOpenSettings={() => requestAgentAction(agent.id, 'settings')}
                  contextWindowOptOut={
                    agent.context_window_opt_out ?? false
                  }
                  onToggleContextWindowOptOut={() =>
                    handleToggleContextWindowOptOut(
                      agent.id,
                      agent.context_window_opt_out ?? false,
                    )
                  }
                />
              </span>
            </div>
            {hasMultipleDMs && isExpanded && (
              <div className="ml-5 flex flex-col gap-0.5 border-l border-[var(--color-border-subtle)] pl-1.5">
                {agentDms.map(dm => {
                  const isSel = selectedRoom === dm.id
                  const label = dm.name.replace(/^DM:\s*/, '')
                  return (
                    <div
                      key={dm.id}
                      className={`group relative flex min-w-0 items-center rounded-[var(--radius-sm)] ${
                        isSel
                          ? 'bg-[var(--color-surface)] shadow-whisper text-[var(--color-foreground)]'
                          : 'text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]'
                      }`}
                    >
                      <button
                        onClick={() => onGo(`/rooms/${dm.id}`)}
                        data-testid={`sidebar-dm-${dm.id}`}
                        className="flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center gap-2 px-2 py-1 text-caption font-medium transition-colors"
                      >
                        <MessageSquare className="h-3 w-3 shrink-0" />
                        <span className="min-w-0 truncate">{label}</span>
                        {dm.ephemeral && (
                          <span
                            className="shrink-0 rounded-full border border-[var(--color-border-strong)] px-1.5 text-badge font-semibold text-[var(--color-foreground-muted)]"
                            title={t('chat.temporarySession')}
                          >
                            {t('chat.temporaryShort')}
                          </span>
                        )}
                        <RoomStatus roomId={dm.id} hasUpdates={dm.has_updates} />
                      </button>
                      <SidebarRoomMenu
                        roomId={dm.id}
                        onRename={() => setEditDMRoomId(dm.id)}
                        onDelete={() => { void handleDeleteDM(dm.id, label) }}
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
      {grouped.orphans.map(dm => {
        const isSel = selectedRoom === dm.id
        const label = dm.name.replace(/^DM:\s*/, '')
        return (
          <button
            key={dm.id}
            onClick={() => onGo(`/rooms/${dm.id}`)}
            data-testid={`sidebar-dm-${dm.id}`}
            className={`flex min-h-[var(--control-sm-height)] items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-caption font-medium transition-colors ${
              isSel
                ? 'bg-[var(--color-surface)] shadow-whisper text-[var(--color-foreground)]'
                : 'text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]'
            }`}
          >
            <EntityAvatar
              id={dm.representative_agent_id ?? dm.id}
              name={label}
              kind="agent"
              size="xs"
            />
            <span className="min-w-0 truncate">{label}</span>
            <RoomStatus roomId={dm.id} hasUpdates={dm.has_updates} />
          </button>
        )
      })}

      <SidebarCreateAgentDialog
        open={createAgentOpen}
        onOpenChange={onCreateAgentOpenChange}
        createAgent={createAgent}
        fetchEngineCatalog={fetchEngineCatalog}
        availableEngines={availableEngines}
        initialRoomIds={selectedRoom ? [selectedRoom] : undefined}
        onCreated={(created, outcome) => void openCreatedAgent(created, outcome)}
      />
      {/* #241 — DM rename dialog. Reuses RoomEditDialog so DM
          rename flows through the same PATCH /rooms/{id} endpoint
          as project rooms. ``onSaved`` refetches the DM list so
          the new name shows up immediately. */}
      {editDMRoomId && (
        <RoomEditDialog
          roomId={editDMRoomId}
          open={editDMRoomId !== null}
          onOpenChange={(o) => { if (!o) setEditDMRoomId(null) }}
          onSaved={() => { fetchAgentDMs() }}
        />
      )}
    </div>
  )
}

/** One sortable project block in the sidebar (#995). The whole block,
 *  rooms included, moves while dragging; a drag starts only from the
 *  element that spreads the listeners the render prop receives. The
 *  sortable ``attributes`` are left off on purpose: that element is the
 *  project's toggle button and keeps its own role and name. */
function SortableProject({
  id,
  disabled,
  children,
}: {
  id: string
  disabled: boolean
  children: (dragListeners: Record<string, unknown>) => ReactNode
}) {
  const {
    listeners, setNodeRef, transform, transition, isDragging,
  } = useSortable({ id, disabled })
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
      }}
      className="mb-1"
    >
      {children({ ...listeners })}
    </div>
  )
}

function PinnedRoomItem({
  room,
  selectedRoom,
  onGo,
  onUnpin,
  menu,
  children,
}: {
  room: Room
  selectedRoom: string | null
  onGo: (path: string) => void
  onUnpin: () => void
  menu: ReactNode
  children: ReactNode
}) {
  const { t } = useLocale()
  const isSelected = selectedRoom === room.id
  // ``useSortable`` wires each item into the parent
  // ``SortableContext``. ``attributes`` + ``listeners`` go on the
  // drag handle so the row itself stays click-to-navigate; the
  // handle is the only DnD trigger. ``transform`` and
  // ``transition`` animate the reorder smoothly.
  const {
    attributes, listeners, setNodeRef, transform, transition, isDragging,
  } = useSortable({ id: room.id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  return (
    <div ref={setNodeRef} style={style}>
      <div
        className={`group relative flex w-full items-center rounded-[var(--radius-sm)] ${
          isSelected
            ? 'bg-[var(--color-surface)] shadow-whisper'
            : 'hover:bg-[var(--color-surface-hover)]'
        }`}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          title={t('chat.dragToReorder')}
          aria-label={t('chat.reorderRoom', { name: room.name })}
          data-testid={`sidebar-drag-${room.id}`}
          className="flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] cursor-grab touch-none items-center justify-center rounded text-[var(--color-foreground-subtle)] opacity-100 hover:bg-[var(--color-surface-hover)] focus:opacity-100 active:cursor-grabbing md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
        >
          <GripVertical className="h-3 w-3" />
        </button>
        <button
          onClick={() => onGo(`/rooms/${room.id}`)}
          className={`flex min-h-[var(--control-sm-height)] min-w-0 flex-1 items-center py-1 pr-2 text-caption font-medium transition-colors ${
            isSelected
              ? 'text-[var(--color-foreground)]'
              : 'text-[var(--color-foreground-muted)] group-hover:text-[var(--color-foreground)]'
          }`}
          data-testid={`sidebar-pinned-${room.id}`}
        >
          <Hash className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />
          <span className="min-w-0 truncate">{room.name}</span>
          <RoomStatus roomId={room.id} hasUpdates={room.has_updates} />
        </button>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onUnpin() }}
          title={t('chat.unpin')}
          aria-label={t('chat.unpinRoom', { name: room.name })}
          data-testid={`sidebar-unpin-${room.id}`}
          className="mr-1 flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] items-center justify-center rounded text-[var(--color-foreground-subtle)] opacity-100 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] transition-opacity md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
        >
          <PinOff className="h-3 w-3" />
        </button>
        {menu}
      </div>
      {children}
    </div>
  )
}
