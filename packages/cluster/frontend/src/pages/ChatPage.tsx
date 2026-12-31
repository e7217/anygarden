import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useOverviewLanding } from '@/hooks/useOverviewLanding'
import Sidebar from '@/components/Sidebar'
import SidebarExpandButton from '@/components/SidebarExpandButton'
import RoomHeader from '@/components/RoomHeader'
import ChatArea from '@/components/ChatArea'
import MessageInput, { type ComposerPrefill } from '@/components/MessageInput'
import RoomFilesDialog from '@/components/RoomFilesDialog'
import ManageRoomAgentsDialog from '@/components/ManageRoomAgentsDialog'
import CreateSubRoomDialog from '@/components/CreateSubRoomDialog'
import SlashFormDialog from '@/components/slash/SlashFormDialog'
import { canStartCampaign } from '@/components/campaign/campaignAccess'
import { routineAgentOptions } from '@/lib/goals'
import type { SlashCommandName, SlashFormRequest } from '@/lib/slashCommands'
import { browserTimezone, goalDrafter, requestDraft, routineDrafter, SLASH_FORM_OPEN_EVENT } from '@/lib/drafts'
import RoomEditDialog from '@/components/RoomEditDialog'
import RoomInviteDialog from '@/components/RoomInviteDialog'
import RoomWorkspaceDialog from '@/components/RoomWorkspaceDialog'
import ParticipantListPopover from '@/components/ParticipantListPopover'
import SearchDialog from '@/components/SearchDialog'
import RightContextRail from '@/components/RightContextRail'
import ThreadPanel, { type ThreadWorker } from '@/components/ThreadPanel'
import { useOpenTurns } from '@/hooks/useOpenTurns'
import type { PeerBranch } from '@/lib/peerChains'
import { usePeerChains } from '@/hooks/usePeerChains'
import { ACTIVE_TURNS_INVALIDATE_EVENT } from '@/hooks/useActiveTurns'
import { activeTurnByParticipant, threadTurnIds } from '@/lib/openTurns'
import { workLabel } from '@/lib/typingStage'
import { indexThreads, canHostThread } from '@/lib/threads'
import { clearDraft, clearRoomDrafts, threadDraftKey } from '@/lib/composerDrafts'
import { useElementHeightVar } from '@/hooks/useElementHeightVar'
import WorkspaceAttachmentBanner from '@/components/WorkspaceAttachmentBanner'
import RightRailToggle from '@/components/right-rail/RightRailToggle'
import { Button } from '@/components/ui/button'
import { useWebSocket, type ChatMessage } from '@/hooks/useWebSocket'
import { retryRequest } from '@/lib/retryMessage'
import { useParticipantPresence } from '@/hooks/useParticipantPresence'
import { useRoomParticipants } from '@/hooks/useRoomParticipants'
import { useRoomWork } from '@/hooks/useRoomWork'
import { useRoomWorkspaces } from '@/hooks/useRoomWorkspaces'
import { runsPath } from '@/hooks/useAgentRuns'
import { useRooms, type Room } from '@/hooks/useRooms'
import { useAuth } from '@/hooks/useAuth'
import type { ComposerFocusState } from '@/hooks/useOpenCreatedAgent'
import { AgentActionsContext, requestAgentAction } from '@/lib/agentActions'
import { apiFetch } from '@/lib/api'
import { deleteRoom, deleteRoomFailure } from '@/lib/roomDelete'
import { leaveRoom } from '@/lib/roomMembership'
import { MessageSquare, Menu, Plus } from 'lucide-react'
import BrandMark from '@/components/BrandMark'
import { HeaderLauncherDock } from '@/components/master-chat/LauncherDock'
import type { MentionOption } from '@/components/MentionPopover'
import { useLocale } from '@/i18n/LocaleProvider'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import SharedRoomConversation from '@/components/SharedRoomConversation'
import PageShell from '@/components/PageShell'
import { roomMembers } from '@/lib/participants'

export type { Participant } from '@/lib/participants'

export default function ChatPage() {
  const { roomId } = useParams<{ roomId: string }>()
  const { rooms, agentDMs, status, refetch } = useRooms()
  const { t } = useLocale()
  const currentRoom = Object.values(rooms).flat().find(room => room.id === roomId)
    ?? agentDMs.find(room => room.id === roomId)
  const navigate = useNavigate()
  // An already-open conversation may disappear on a sidebar refresh.
  // A direct link can precede the first list response, so require prior access.
  const listedDM = useRef<string | null>(null)
  useEffect(() => {
    if (roomId && listedDM.current === roomId && !currentRoom?.is_dm) {
      navigate('/', { replace: true })
    }
    listedDM.current = currentRoom?.is_dm ? currentRoom.id : null
  }, [roomId, currentRoom, navigate])

  if (currentRoom?.shared_channel) {
    return <SharedRoomConversation key={`${currentRoom.id}:${currentRoom.shared_channel.authority_node_id}:${currentRoom.shared_channel.channel_id}`} currentRoom={currentRoom} channel={currentRoom.shared_channel} />
  }
  // Resolve the room's transport before mounting local hooks. A shared room
  // must never briefly open the ordinary WS/files/tasks paths on first load.
  if (roomId && !currentRoom && status !== 'ready') {
    return (
      <PageShell title="Anygarden" selectedRoom={roomId}>
        <div className="p-4 text-caption">
          {status === 'error' ? <><p role="alert">{t('federation.room.discoveryFailed')}</p><Button className="mt-2" variant="outline" onClick={() => void refetch()}>{t('federation.room.retry')}</Button></> : <p role="status">{t('common.loading')}</p>}
        </div>
      </PageShell>
    )
  }
  return <LocalChatPage />
}

function LocalChatPage() {
  const { t } = useLocale()
  const { confirm, notify } = useFeedback()
  const { roomId } = useParams<{ roomId: string }>()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const focusMessageId = searchParams.get('message')
  const selectedRoom = roomId ?? null
  // ROOM-16 — with a team of agents, the overview is the home screen.
  const landing = useOverviewLanding(selectedRoom === null)
  const {
    projects,
    rooms,
    agentDMs,
    fetchRooms,
    fetchAgentDMs,
    setRoomEphemeral,
    markRoomRead,
    refetch,
  } = useRooms()
  const { user } = useAuth()
  const { messages, historyLoading, connected, typingUsers, typingStages, typingProgress, typingWork, typingSince, send, sendTyping, messageContextError } = useWebSocket(selectedRoom, focusMessageId)
  const { participants, refresh: refreshRoomParticipants } = useRoomParticipants(selectedRoom)
  const myParticipantId = user ? Object.values(participants).find(p => p.user_id === user.id)?.id ?? null : null
  // #1006 — agents pulled in only to answer through an agent link stay in
  // ``participants`` for sender names but are not listed, counted or
  // offered for mentions and assignments.
  const members = useMemo(() => roomMembers(participants), [participants])
  // Thread grouping is derived once here so the timeline and the side
  // panel can never disagree about which messages are replies.
  const threadIndex = useMemo(() => indexThreads(messages), [messages])
  const work = useRoomWork(selectedRoom)
  const { turns: openTurns, cancel: cancelTurns } = useOpenTurns(selectedRoom, typingUsers)
  // #1006 — agent question chains: progress cards and the thread's call tree.
  const { chains: peerChains, cancel: cancelPeerChain } = usePeerChains(selectedRoom, messages, typingUsers)
  // MSG-09 — the open room knows at once when an agent starts or stops;
  // nudge the sidebar so it doesn't wait for its next poll.
  const typingKey = Array.from(typingUsers).sort().join(',')
  useEffect(() => {
    window.dispatchEvent(new Event(ACTIVE_TURNS_INVALIDATE_EVENT))
  }, [selectedRoom, typingKey])
  const [thread, setThread] = useState<{ rootId: string; branch: PeerBranch | null } | null>(null)
  const threadRootId = thread?.rootId ?? null
  const branchTrigger = useRef<HTMLElement | null>(null)
  // An orphaned reply is in ``roots`` so it stays visible, but it can
  // never host a thread — the server rejects a thread rooted at a reply.
  // ChatArea already hides the affordance; this second guard keeps the
  // panel from opening one through any other path.
  const threadRoot = useMemo(
    () =>
      threadRootId && canHostThread(threadIndex, threadRootId)
        ? threadIndex.roots.find(m => m.id === threadRootId) ?? null
        : null,
    [threadRootId, threadIndex],
  )
  // Closing returns focus to the control that opened the thread.
  // Without this the caret lands back at the top of the document and a
  // keyboard user has to walk the whole timeline again to reach the
  // message they were just reading. The composer's draft is dropped —
  // an explicitly closed thread is a discarded one; a *layout switch*
  // keeps it, which is the case the draft store exists for.
  const dismissedFocusLocationRef = useRef<string | null>(null)
  const closeThread = useCallback((keepDraft = false) => {
    const id = threadRootId
    dismissedFocusLocationRef.current = location.key
    setThread(null)
    if (focusMessageId) {
      const nextSearch = new URLSearchParams(searchParams)
      nextSearch.delete('message')
      navigate({ pathname: location.pathname, search: nextSearch.toString() }, { replace: true })
    }
    if (!id) return
    if (keepDraft) return
    if (selectedRoom) clearDraft(threadDraftKey(selectedRoom, id))
    // Rendered by ChatArea, so query rather than thread a ref through
    // the timeline for a control that may not exist after a reflow.
    const opener = branchTrigger.current
    branchTrigger.current = null
    requestAnimationFrame(() => {
      // Touch hides the hover control; its message menu opened the thread.
      const trigger = [`[data-thread-trigger="${id}"]`, `[data-message-actions="${id}"]`]
        .flatMap(selector => Array.from(document.querySelectorAll<HTMLElement>(selector)))
        .find(element => element.offsetParent !== null)
      const target = opener?.isConnected && opener.closest('[data-message-id]')?.getAttribute('data-message-id') === id
        ? opener : trigger
      target?.focus({ preventScroll: true })
    })
  }, [threadRootId, selectedRoom, focusMessageId, searchParams, navigate, location.pathname, location.key])

  // Switching to the work list is not closing: the draft stays (ROOM-19).
  const leaveThread = useCallback(() => closeThread(true), [closeThread])

  // Close the panel when the room changes, and when the open root
  // leaves the loaded window (history is capped, so a long-lived
  // session can scroll it out). Without the second guard the panel
  // would stay mounted with nothing to show.
  useEffect(() => {
    setThread(null)
    branchTrigger.current = null
  }, [selectedRoom])
  useEffect(() => {
    if (threadRootId && !threadRoot) setThread(null)
  }, [threadRootId, threadRoot])
  const focusedElementRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    focusedElementRef.current = null
    return () => {
      const element = focusedElementRef.current
      if (!element) return
      delete element.dataset.messageFocused
      element.style.removeProperty('outline')
      element.style.removeProperty('outline-offset')
    }
  }, [selectedRoom, focusMessageId, location.key])
  useEffect(() => {
    if (!focusMessageId || dismissedFocusLocationRef.current === location.key) return
    const target = messages.find(message => message.id === focusMessageId && message.room_id === selectedRoom)
    if (!target) return
    const rootId = target.parent_message_id ? target.root_message_id ?? target.parent_message_id : null
    if (rootId && canHostThread(threadIndex, rootId) && threadRootId !== rootId) {
      setThread({ rootId, branch: null })
      return
    }
    const frame = requestAnimationFrame(() => {
      const element = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(focusMessageId)}"]`)
      if (!element || focusedElementRef.current === element) return
      focusedElementRef.current = element
      element.dataset.messageFocused = 'true'
      element.style.outline = '2px solid var(--color-brand-text)'
      element.style.outlineOffset = '3px'
      element.tabIndex = -1
      element.scrollIntoView({ block: 'center', behavior: 'instant' })
      element.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusMessageId, selectedRoom, messages, threadIndex, threadRootId, location.key])
  const [agentDialogOpen, setAgentDialogOpen] = useState(false)
  const [subRoomDialogOpen, setSubRoomDialogOpen] = useState(false)
  const [filesOpen, setFilesOpen] = useState(false)
  const [roomEditOpen, setRoomEditOpen] = useState(false)
  const [roomInvitesOpen, setRoomInvitesOpen] = useState(false)
  const [workspaceRoomId, setWorkspaceRoomId] = useState<string | null>(null)
  const [participantsOpen, setParticipantsOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [createProjectRequest, requestCreateProject] = useState(0)
  const [createRoomRequest, requestCreateRoom] = useState(0)
  const [createAgentRequest, requestCreateAgent] = useState(0)
  // AGT-15 — an example the person picked in an empty 1:1 conversation.
  const [starter, setStarter] = useState<ComposerPrefill | undefined>()
  // #115 — desktop collapse state + Ctrl/Cmd+B handler now live in
  // <Sidebar> + <SidebarExpandButton>, backed by <SidebarLayoutProvider>.
  // ChatPage no longer owns any sidebar-collapse state.
  const [searchOpen, setSearchOpen] = useState(false)
  // #302 — right context rail mobile drawer state. Desktop collapse
  // is owned by <RightSidebarLayoutProvider> (see App.tsx). The mobile
  // overlay (<md viewport) is local to ChatPage because only the chat
  // route hosts the rail right now.
  const [rightRailOpen, setRightRailOpen] = useState(false)
  // #760 — the right slot's header matches the room header's measured
  // height, which grows when a narrow chat column wraps it to two rows.
  const [pageEl, setPageEl] = useState<HTMLDivElement | null>(null)
  const [roomHeaderEl, setRoomHeaderEl] = useState<HTMLDivElement | null>(null)
  useElementHeightVar(roomHeaderEl, pageEl, '--room-header-h')

  // AGT-14 — an admin's first screen: ``null`` = make the first agent, an
  // agent = talk to it, ``undefined`` = members, or the check failed.
  const firstAgent = user?.is_admin && landing.agents ? landing.agents[0] ?? null : undefined

  const currentRoom = useMemo<Room | null>(() => {
    if (!selectedRoom) return null
    for (const projectRooms of Object.values(rooms)) {
      const found = projectRooms.find(r => r.id === selectedRoom)
      if (found) return found
    }
    // Also search agent DM rooms
    const dm = agentDMs.find(r => r.id === selectedRoom)
    if (dm) return dm
    return null
  }, [selectedRoom, rooms, agentDMs])
  // #940 — the form a ``/routine`` or ``/goal`` command opened.
  const [slashForm, setSlashForm] = useState<SlashFormRequest | null>(null)
  // #947/#948 — text after the command asks an agent for a draft; the
  // draft arrives as a card. Without text the empty form opens.
  const askForDraft = useCallback((request: SlashFormRequest, agentId: string | null) => {
    if (!selectedRoom) return
    requestDraft(selectedRoom, {
      kind: request.command,
      description: request.payload.text,
      agent_id: agentId,
      timezone: browserTimezone(),
    }).catch(err => notify({
      message: t('chat.slash.draftFailed', { detail: err instanceof Error ? err.message : String(err) }),
      tone: 'error',
    }))
  }, [selectedRoom, notify, t])
  const openSlashForm = useCallback((request: SlashFormRequest): string | null => {
    if (request.command === 'routine' && routineAgentOptions(members).length === 0) {
      return t('chat.slash.routineNoAgents')
    }
    if (request.command === 'goal' && !canStartCampaign(currentRoom, members, user)) {
      return t('chat.slash.goalUnavailable')
    }
    if (!request.payload.text) {
      setSlashForm(request)
      return null
    }
    if (request.command === 'routine') {
      const drafter = routineDrafter(currentRoom, members, request.payload.assignee_pid)
      if (!drafter) return t('chat.slash.routineNeedsAgent')
      askForDraft(request, request.payload.assignee_pid ? drafter.agent_id ?? null : null)
      return null
    }
    askForDraft(request, null)
    return null
  }, [members, currentRoom, user, t, askForDraft])
  // A draft that never came offers the empty form from its notice.
  useEffect(() => {
    const onOpen = (e: Event) => setSlashForm((e as CustomEvent<SlashFormRequest>).detail)
    window.addEventListener(SLASH_FORM_OPEN_EVENT, onOpen)
    return () => window.removeEventListener(SLASH_FORM_OPEN_EVENT, onOpen)
  }, [])
  // The suggestion list says who would write the draft.
  const slashDescription = useCallback((name: SlashCommandName): string | null => {
    if (name === 'goal') {
      const lead = goalDrafter(currentRoom, members)
      return lead ? t('chat.slash.goalDrafter', { name: lead.display_name }) : null
    }
    if (name === 'routine') {
      const drafter = routineDrafter(currentRoom, members, null)
      return drafter
        ? t('chat.slash.routineDrafter', { name: drafter.display_name })
        : t('chat.slash.routineNameAgent')
    }
    return null
  }, [currentRoom, members, t])

  // #116 — 1:1 agent DMs hide controls that are meaningless (agents
  // 1/1 badge, representative select with only one choice, participant
  // toggle, sub-room / edit room / manage-agents) or that break the
  // DM invariant (invite links). The guard lives here at the call
  // site because RoomHeader / RoomSettingsMenu already treat an
  // undefined handler/value as "hide", so we just flip the relevant
  // props to undefined when ``isDm`` is true. Uses ``!!`` so that a
  // null currentRoom (waiting for the room details fetch) never
  // accidentally flips the guard true.
  const isDm = !!currentRoom?.is_dm
  const dmAgentName = isDm ? Object.values(members).find(member => member.agent_id)?.display_name : undefined

  // Walk the ``parent_room_id`` chain upward and return the parent
  // breadcrumb (root → direct parent). Rooms from the same
  // project always share the same ``rooms[project_id]`` array, so
  // a single lookup table per project is enough. If the chain hits
  // a missing link (parent was deleted + cascade-detached, or the
  // user doesn't have access) we stop early and return what we
  // have — the header UI treats an empty breadcrumb as "no parent".
  const parentBreadcrumb = useMemo(() => {
    if (!currentRoom || !currentRoom.parent_room_id) return []
    const byId = new Map<string, Room>()
    // #179 — DM rooms live outside any project (``project_id === null``).
    // Their parent chain, if any, cannot be resolved through the
    // project-scoped ``rooms`` map — fall through to "no breadcrumb"
    // rather than crashing on a null index.
    if (currentRoom.project_id) {
      for (const r of (rooms[currentRoom.project_id] ?? [])) byId.set(r.id, r)
    }
    const chain: { id: string; name: string }[] = []
    let cursor: string | null | undefined = currentRoom.parent_room_id
    // Cap the walk at 32 levels as a cycle-safety belt — the
    // server also enforces a self-reference check at create time.
    let hops = 0
    while (cursor && hops < 32) {
      const node = byId.get(cursor)
      if (!node) break
      chain.unshift({ id: node.id, name: node.name })
      cursor = node.parent_room_id ?? null
      hops += 1
    }
    return chain
  }, [currentRoom, rooms])

  // Ctrl+K → open search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setSearchOpen(prev => !prev)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // #115 — Ctrl/Cmd+B now lives inside <Sidebar>'s useEffect so the
  // shortcut binds only on routes that render Sidebar.

  useEffect(() => {
    if (!selectedRoom) return
    void markRoomRead(selectedRoom)
  }, [selectedRoom, markRoomRead])

  useEffect(() => {
    if (!selectedRoom || messages.length === 0) return
    const timer = window.setTimeout(() => {
      void markRoomRead(selectedRoom)
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [selectedRoom, messages.length, markRoomRead])

  const refreshParticipants = useCallback(() => {
    void refreshRoomParticipants()
  }, [refreshRoomParticipants])

  // Agent IDs that are participants in the current room (for the manage dialog)
  const participantAgentIds = useMemo(() => {
    const ids = new Set<string>()
    for (const p of Object.values(members)) {
      if (p.agent_id) ids.add(p.agent_id)
    }
    return ids
  }, [members])

  // #179 — DMs have ``project_id === null``; collapse null→undefined so
  // downstream dialogs keyed on ``string | undefined`` (SearchDialog)
  // treat a DM room the same as "no project scope".
  const currentProjectId = currentRoom?.project_id ?? undefined

  const mentionUsers = useMemo<MentionOption[]>(
    () => Object.values(members).map(p => ({
      id: p.id,
      display: p.display_name,
      kind: (p.kind === 'agent' ? 'agent' : 'user') as 'user' | 'agent',
      // #271 — propagate the agent's public introduction so the
      // autocomplete can render a secondary line.
      description: p.description ?? null,
    })),
    [members],
  )

  // #54 — realtime presence. REST ``/rooms/{id}`` seeds the initial
  // map; WS ``presence_update`` frames keep it current. Downstream
  // consumers (agent list, popover, header) read through this so
  // they stay in sync without re-fetching.
  const presenceSeed = useMemo(
    () =>
      Object.values(participants).map(p => ({
        id: p.id,
        online: p.online,
        last_seen_at: p.last_seen_at,
      })),
    [participants],
  )
  const presence = useParticipantPresence(selectedRoom, presenceSeed)

  // #739 — in a room with two or more agents an unmentioned message
  // gets no agent reply, so the composer says so. A one-agent room
  // answers without a mention and needs no hint.
  const showMentionHint =
    Object.values(members).filter(p => p.kind === 'agent').length >= 2

  // Agents online / total — the header marks the participants button
  // only while some are offline (#54, #897).
  const { agentsOnline, agentsTotal } = useMemo(() => {
    let total = 0
    let on = 0
    for (const p of Object.values(members)) {
      if (p.kind !== 'agent') continue
      total += 1
      if (presence[p.id]?.online ?? Boolean(p.online)) on += 1
    }
    return { agentsOnline: on, agentsTotal: total }
  }, [members, presence])

  // For DM rooms, expose the partner agent so RoomHeader can swap
  // its left Hash glyph for an engine-colored avatar. Derived from
  // the participants map (not the admin-gated ``useAgents`` hook)
  // so non-admin viewers of a DM still get the avatar. Engine stays
  // unknown until we thread it through the participant payload —
  // EntityAvatar gracefully omits the corner badge in that case.
  const dmAgent = useMemo(() => {
    const agentP = Object.values(members).find(
      (p) => p.kind === 'agent',
    )
    if (!agentP) return undefined
    return {
      id: agentP.id,
      name: agentP.display_name,
      engine: agentP.engine,
      // Issue #101 — propagate the avatar so the RoomHeader of a
      // DM shows the same custom glyph the admin picked.
      avatar_kind: agentP.avatar_kind ?? null,
      avatar_value: agentP.avatar_value ?? null,
    }
  }, [members])

  // Mirror the server auth rule (api/v1/invites.py::_require_room_admin_or_owner):
  // global admin OR a room-level admin/owner Participant. The server
  // stays the sole authority; this flag only controls whether the UI
  // bothers rendering the X button.
  const canRemoveParticipants = useMemo(() => {
    if (user?.is_admin) return true
    const myRole = myParticipantId ? participants[myParticipantId]?.role : undefined
    return myRole === 'admin' || myRole === 'owner'
  }, [user, myParticipantId, participants])

  // The server refuses to let a room lose its last admin (ROOM-05), so an
  // entry that could only fail is not offered.
  const canLeave = useMemo(() => {
    if (isDm || !myParticipantId) return false
    const myRole = participants[myParticipantId]?.role
    if (myRole !== 'admin' && myRole !== 'owner') return true
    return Object.values(participants).some(p => (p.role === 'admin' || p.role === 'owner') && p.id !== myParticipantId && p.user_id !== user?.id)
  }, [isDm, myParticipantId, participants, user])
  // Everyone's roster holds at least the viewer, so an empty one is loading.
  const noAgents = !isDm && Boolean(user?.is_admin) && Object.keys(members).length > 0
    && !Object.values(members).some(p => p.kind === 'agent')
  const taskByMessage = useMemo(
    () => Object.fromEntries(work.tasks.tasks.filter(task => task.source_message_id).map(task => [task.source_message_id!, task])),
    [work.tasks.tasks],
  )
  // ROOM-24 — a failed answer names the message it was for. Only its author
  // may send that again; an agent's question is retried by the agent.
  const retryFor = useCallback((message: ChatMessage) => {
    const request = connected ? retryRequest(message, messages, myParticipantId) : null
    return request ? () => send(request.content, request.metadata, request.rootMessageId) : undefined
  }, [messages, myParticipantId, connected, send])
  const workspaces = useRoomWorkspaces(selectedRoom, !isDm && canRemoveParticipants)

  const handleRemoveParticipant = useCallback(
    async (participantId: string) => {
      if (!selectedRoom) return
      try {
        const resp = await apiFetch(
          `/api/v1/rooms/${selectedRoom}/participants/${participantId}`,
          { method: 'DELETE' },
        )
        if (resp.status === 204) {
          refreshParticipants()
          return
        }
        let detail = t('chat.failedRemoveParticipant', { status: resp.status })
        try {
          const body = await resp.json()
          if (body && typeof body.detail === 'string') detail = body.detail
        } catch { /* ignore body parse */ }
        notify({ message: detail, tone: 'error' })
      } catch (err) {
        notify({ message: err instanceof Error ? err.message : String(err), tone: 'error' })
      }
    },
    [selectedRoom, refreshParticipants, notify, t],
  )

  // ROOM-05 — leave the room yourself. The server closes this room's
  // sockets for us, so navigate away and refresh the sidebar directly.
  const handleLeaveRoom = useCallback(async () => {
    if (!selectedRoom || !currentRoom) return
    const ok = await confirm({
      title: t('chat.leaveRoomTitle', { name: currentRoom.name }),
      description: t('chat.leaveRoomDescription'),
      confirmLabel: t('chat.leaveRoomConfirm'),
      destructive: true,
    })
    if (!ok) return
    try {
      const result = await leaveRoom(selectedRoom)
      if (result.ok) {
        window.dispatchEvent(
          new CustomEvent('anygarden:rooms:invalidate', {
            detail: { type: 'room_membership_changed', action: 'removed', room_id: selectedRoom },
          }),
        )
        navigate('/')
        return
      }
      notify({
        message: result.reason === 'last_admin'
          ? t('chat.leaveRoomLastAdmin')
          : result.detail ?? t('chat.failedLeaveRoom', { status: result.status }),
        tone: 'error',
      })
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), tone: 'error' })
    }
  }, [selectedRoom, currentRoom, navigate, t, confirm, notify])

  const handleDeleteRoom = useCallback(async () => {
    if (!selectedRoom || !currentRoom) return
    const ok = await confirm({
      title: t('chat.deleteRoomTitle', { name: currentRoom.name }),
      description: t('chat.deleteRoomDescription'),
      confirmLabel: t('chat.delete'),
      destructive: true,
    })
    if (!ok) return
    try {
      const result = await deleteRoom(selectedRoom)
      if (result.ok) {
        // The server's broadcast also tells us via WS, but acting
        // immediately on the success response avoids depending on
        // the round-trip — keeps the UI snappy. Navigate away
        // first; the room-deleted event listener will repeat the
        // navigation harmlessly when the WS frame eventually lands.
        navigate('/')
        return
      }
      notify({ message: deleteRoomFailure(result, t('chat.failedDeleteRoom', { status: result.status }), t('chat.deleteRoomActiveExecution')), tone: 'error' })
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), tone: 'error' })
    }
  }, [selectedRoom, currentRoom, navigate, t, confirm, notify])

  // Listen for ``room_deleted`` WS frames pushed for OTHER sessions
  // — e.g. another tab the same user has open, or a host deleted a
  // room while we were in it. Without this we'd silently keep
  // showing the deleted room's stale content.
  useEffect(() => {
    const onDeleted = (e: Event) => {
      const detail = (e as CustomEvent).detail as { room_id?: string } | undefined
      if (detail?.room_id && detail.room_id === selectedRoom) {
        clearRoomDrafts(detail.room_id)
        navigate('/')
      }
    }
    window.addEventListener('anygarden:room:deleted', onDeleted)
    return () => window.removeEventListener('anygarden:room:deleted', onDeleted)
  }, [selectedRoom, navigate])

  // #772 — stopping every agent is disruptive, so confirm first and
  // report what actually happened (the endpoint returns partial results).
  const handleStopAllAgents = useCallback(async () => {
    if (!selectedRoom || !currentRoom) return
    const ok = await confirm({
      title: t('chat.stopAllAgentsTitle', { name: currentRoom.name }),
      description: t('chat.stopAllAgentsDescription'),
      confirmLabel: t('chat.stopAllAgents'),
      destructive: true,
    })
    if (!ok) return
    try {
      const resp = await apiFetch(`/api/v1/rooms/${selectedRoom}/stop-agents`, {
        method: 'POST',
      })
      if (!resp.ok) {
        notify({ message: t('chat.stopAllAgentsFailed', { status: resp.status }), tone: 'error' })
        return
      }
      const body = (await resp.json()) as { count: number; failed?: unknown[] }
      const failed = body.failed?.length ?? 0
      if (failed > 0) {
        notify({
          message: t('chat.stopAllAgentsPartial', { stopped: body.count, failed }),
          tone: 'error',
        })
      } else {
        notify({ message: t('chat.stopAllAgentsDone', { count: body.count }), tone: 'success' })
      }
    } catch (err) {
      notify({ message: err instanceof Error ? err.message : String(err), tone: 'error' })
    }
  }, [selectedRoom, currentRoom, confirm, notify, t])

  const handleSetRepresentative = useCallback(async (agentId: string | null) => {
    if (!selectedRoom) return
    await apiFetch(`/api/v1/rooms/${selectedRoom}/representative`, {
      method: 'PUT',
      body: JSON.stringify({ agent_id: agentId }),
    })
    // Refresh rooms to get updated representative_agent_id.
    // #179 — DMs (project_id=null) refresh via ``fetchAgentDMs`` only;
    // the project-scoped ``fetchRooms`` would need a non-null id.
    if (currentRoom) {
      if (currentRoom.project_id) await fetchRooms(currentRoom.project_id)
      if (currentRoom.is_dm) await fetchAgentDMs()
    }
  }, [selectedRoom, currentRoom, fetchRooms, fetchAgentDMs])

  const mentionRooms = useMemo<MentionOption[]>(
    () => Object.values(rooms).flat().map(r => ({
      id: r.id,
      display: r.name,
      kind: 'room' as const,
    })),
    [rooms],
  )

  // ENG-09 — agents answering inside the open thread, shown and stopped
  // there rather than at the bottom of the main timeline.
  const activeTurns = activeTurnByParticipant(openTurns)
  const threadWorkers: ThreadWorker[] = threadRoot
    ? Array.from(typingUsers)
      .filter(pid => pid !== myParticipantId && activeTurns.get(pid)?.thread_root_id === threadRoot.id)
      .map(pid => {
        return {
          participantId: pid,
          name: participants[pid]?.display_name ?? pid.slice(0, 8),
          stage: workLabel(t, typingStages[pid], typingWork[pid], typingProgress[pid]),
          narration: typingWork[pid]?.narration,
          since: typingSince[pid],
          requestIds: threadTurnIds(openTurns, threadRoot.id, pid),
        }
      })
    : []

  return (
    <AgentActionsContext.Provider value={!!user?.is_admin}>
    <div ref={setPageEl} className="flex h-dvh overflow-hidden">
      <SearchDialog
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        projectId={currentProjectId}
      />
      <Sidebar
        selectedRoom={selectedRoom}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        createProjectRequest={createProjectRequest}
        createRoomRequest={createRoomRequest}
        createAgentRequest={createAgentRequest}
      />
      <SidebarExpandButton />

      <main className="@container/chat flex min-w-0 flex-1 flex-col md:min-w-[var(--chat-min-w)]">
        {selectedRoom && currentRoom ? (
          <>
            <div ref={setRoomHeaderEl} className="relative">
              <RoomHeader
                roomName={currentRoom.name}
                connected={connected}
                // #116 — hide participant toggle and agents liveness
                // in agent DMs (fixed 1:1, no
                // meaningful variance in any of those values).
                participantCount={
                  isDm ? undefined : Object.keys(members).length
                }
                agentsOnline={isDm ? undefined : agentsOnline}
                agentsTotal={isDm ? undefined : agentsTotal}
                parentBreadcrumb={parentBreadcrumb}
                isDm={currentRoom.is_dm}
                dmAgent={currentRoom.is_dm ? dmAgent : undefined}
                // #116 — sub-rooms, editing and folder access mean nothing
                // in a 1:1 chat; an omitted handler hides its entry.
                onCreateSubRoom={
                  isDm ? undefined : () => setSubRoomDialogOpen(true)
                }
                onManageWorkspaces={workspaces.present ? () => setWorkspaceRoomId(selectedRoom) : undefined}
                onOpenMenu={workspaces.refresh}
                onEditRoom={isDm ? undefined : () => setRoomEditOpen(true)}
                onStopAllAgents={user?.is_admin ? handleStopAllAgents : undefined}
                onLeaveRoom={canLeave ? handleLeaveRoom : undefined}
                onDeleteRoom={canRemoveParticipants ? handleDeleteRoom : undefined}
                onOpenSidebar={() => setSidebarOpen(true)}
                onToggleParticipants={
                  isDm ? undefined : () => setParticipantsOpen((v) => !v)
                }
                ephemeral={currentRoom.ephemeral ?? false}
                /* #237 — only DM owners (the user participant of the
                   DM) and admins may toggle ephemeral. Non-members
                   should not see the toggle at all. ChatPage already
                   filters DM access at the participant layer, so any
                   user who lands here on a DM is by definition a
                   member; we still gate on ``isDm`` to hide the
                   toggle on non-DM rooms (admin uses RoomEditDialog
                   for those). */
                onToggleEphemeral={
                  isDm
                    ? async (next) => {
                        try {
                          await setRoomEphemeral(currentRoom.id, next)
                        } catch (e) {
                          console.warn('setRoomEphemeral failed', e)
                        }
                      }
                    : undefined
                }
                onSearch={() => setSearchOpen(true)}
                onShowFiles={() => setFilesOpen(true)}
                onShowRuns={user?.is_admin ? () => navigate(runsPath(undefined, undefined, selectedRoom)) : undefined}
                rightRailSlot={
                  <RightRailToggle
                    count={work.list.openCount}
                    waiting={work.waiting}
                    mobileOpen={rightRailOpen}
                    onMobileOpen={() => setRightRailOpen(value => !value)}
                    threadOpen={!!threadRoot}
                    onLeaveThread={leaveThread}
                  />
                }
              />
              {/* #116 — no participant toggle in DMs means the
                  popover has no entry point; skipping the mount
                  prevents stale ``participantsOpen=true`` from
                  silently reopening it after a room switch. */}
              {!isDm && (
                <ParticipantListPopover
                  participants={members}
                  presence={presence}
                  open={participantsOpen}
                  onClose={() => setParticipantsOpen(false)}
                  myParticipantId={myParticipantId}
                  onRemove={canRemoveParticipants ? handleRemoveParticipant : undefined}
                  // #897 — the representative moved here from the header;
                  // everyone sees who it is, admins may change it.
                  representativeAgentId={currentRoom.representative_agent_id}
                  onSetRepresentative={user?.is_admin ? handleSetRepresentative : undefined}
                  onManageAgents={user?.is_admin ? () => setAgentDialogOpen(true) : undefined}
                  // Same rule as invites.py: a global admin, or this room's.
                  onManageInvites={canRemoveParticipants ? () => setRoomInvitesOpen(true) : undefined}
                />
              )}
            </div>
            <WorkspaceAttachmentBanner
              attachments={currentRoom.workspace_attachments ?? []}
            />
            {messageContextError && <p role="alert" className="px-4 py-2 text-caption text-[var(--color-danger)]">{t('tasks.requestFailed', { status: messageContextError.match(/HTTP (\d+)/)?.[1] ?? '500' })}</p>}
            <ChatArea
              messages={messages}
              loading={historyLoading}
              starterName={isDm ? dmAgentName : undefined}
              onPickStarter={text => setStarter(previous => ({ text, key: (previous?.key ?? 0) + 1 }))}
              focusedMessageId={focusMessageId}
              participants={participants}
              myParticipantId={myParticipantId}
              typingUsers={typingUsers}
              typingStages={typingStages}
              typingProgress={typingProgress}
              typingWork={typingWork}
              typingSince={typingSince}
              openTurns={openTurns}
              onCancelTurns={cancelTurns}
              peerChains={peerChains}
              onCancelPeerChain={cancelPeerChain}
              threadIndex={threadIndex}
              activeThreadRootId={threadRootId}
              selectedBranch={thread?.branch}
              onAddAgent={noAgents ? () => setAgentDialogOpen(true) : undefined}
              taskByMessage={taskByMessage}
              retryFor={retryFor}
              onOpenThread={(id, branch) => {
                // Return to all replies before treating a second click as a close.
                if (!branch && id === threadRootId && !thread?.branch) return closeThread()
                branchTrigger.current = branch && document.activeElement instanceof HTMLElement
                  ? document.activeElement.closest('[data-question-id] button') : null
                setThread({ rootId: id, branch: branch ?? null })
              }}
            />
            <MessageInput
              key={`composer-${selectedRoom}`}
              prefill={starter}
              // Touch keyboards would cover the examples this conversation starts with.
              autoFocus={(location.state as ComposerFocusState | null)?.focusComposer === true && !window.matchMedia('(pointer: coarse)').matches}
              onSend={send}
              onTyping={sendTyping}
              disabled={!connected}
              mentionUsers={mentionUsers}
              mentionRooms={mentionRooms}
              roomId={selectedRoom}
              showMentionHint={showMentionHint}
              onSlashForm={openSlashForm}
              slashDescription={slashDescription}
            />
            <SlashFormDialog
              roomId={selectedRoom}
              participants={members}
              request={slashForm}
              onClose={() => setSlashForm(null)}
            />
            {user?.is_admin && (
              <ManageRoomAgentsDialog
                open={agentDialogOpen}
                onOpenChange={setAgentDialogOpen}
                roomId={selectedRoom}
                participantAgentIds={participantAgentIds}
                onChange={refreshParticipants}
              />
            )}
            <RoomFilesDialog roomId={selectedRoom} open={filesOpen} onOpenChange={setFilesOpen} />
            <CreateSubRoomDialog
              parentRoomId={selectedRoom}
              parentRoomName={currentRoom.name}
              myParticipantId={myParticipantId}
              open={subRoomDialogOpen}
              onOpenChange={setSubRoomDialogOpen}
              onCreated={async (newRoom) => {
                if (currentRoom) {
                  // #179 — DMs (project_id=null) refresh via fetchAgentDMs.
                  if (currentRoom.project_id) await fetchRooms(currentRoom.project_id)
                  if (currentRoom.is_dm) await fetchAgentDMs()
                }
                navigate(`/rooms/${newRoom.id}`)
              }}
            />
            <RoomEditDialog
              roomId={selectedRoom}
              open={roomEditOpen}
              onOpenChange={setRoomEditOpen}
              onSaved={() => {
                if (currentRoom) {
                  // #179 — DMs (project_id=null) refresh via fetchAgentDMs.
                  if (currentRoom.project_id) fetchRooms(currentRoom.project_id)
                  if (currentRoom.is_dm) fetchAgentDMs()
                }
              }}
            />
            <RoomInviteDialog
              roomId={selectedRoom}
              open={roomInvitesOpen}
              onOpenChange={setRoomInvitesOpen}
            />
            <RoomWorkspaceDialog
              key={selectedRoom}
              roomId={selectedRoom}
              roomName={currentRoom.name}
              open={workspaceRoomId === selectedRoom}
              onOpenChange={open => setWorkspaceRoomId(open ? selectedRoom : null)}
            />
          </>
        ) : landing.state === 'checking' ? (
          <div className="flex-1 bg-[var(--color-surface-alt)]" aria-busy="true" />
        ) : (
          <>
            {/* Mobile-only top bar with menu button for empty state */}
            <div className="flex h-14 items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-2 md:hidden">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setSidebarOpen(true)}
                aria-label={t('chat.openSidebar')}
              >
                <Menu className="h-5 w-5" />
              </Button>
              <span className="text-body font-semibold tracking-tight">Anygarden</span>
              <HeaderLauncherDock />
            </div>
            <div className="flex flex-1 flex-col items-center justify-center overflow-auto bg-[var(--color-surface)] px-6 text-center">
              {selectedRoom ? (
                // The list does not know this room: it was removed, or the last refresh failed.
                <div className="flex w-full max-w-sm flex-col items-center">
                  <h2 className="text-lead text-[var(--color-foreground)]">{t('chat.roomNotListed')}</h2>
                  <p className="mt-2 text-caption text-[var(--color-foreground-muted)]">{t('chat.roomNotListedDescription')}</p>
                  <Button className="mt-6" variant="outline" onClick={() => void refetch()}>{t('common.retry')}</Button>
                </div>
              ) : <div className="flex w-full max-w-sm flex-col items-center">
                <div className="mb-3"><BrandMark /></div>
                <h2 className="text-lead text-[var(--color-foreground)]">{t('chat.welcome')}</h2>
                {firstAgent === undefined && <>
                  <p className="mt-2 text-caption text-[var(--color-foreground-muted)]">
                    {projects.length === 0
                      ? t('chat.emptyProjectDescription')
                      : t('chat.emptyRoomDescription')}
                  </p>
                </>}
                {firstAgent === null ? (
                  <Button className="mt-6" onClick={() => requestCreateAgent(value => value + 1)}>
                    <Plus className="h-4 w-4" />{t('admin.machines.createAgent')}
                  </Button>
                ) : <>
                  {firstAgent && (
                    <Button className="mt-6 max-w-full" onClick={() => requestAgentAction(firstAgent.id, 'direct-message')}>
                      <MessageSquare className="h-4 w-4" /><span className="truncate">{t('chat.messageAgent', { name: firstAgent.name })}</span>
                    </Button>
                  )}
                  <Button
                    variant={firstAgent ? 'ghost' : 'default'}
                    className={firstAgent ? 'mt-2' : 'mt-6'}
                    onClick={() => {
                      if (projects.length === 0) requestCreateProject(value => value + 1)
                      else requestCreateRoom(value => value + 1)
                    }}
                  >
                    <Plus className="h-4 w-4" />
                    {projects.length === 0 ? t('chat.createProject') : t('chat.createRoom')}
                  </Button>
                  {projects.length > 0 && (
                    <Button
                      variant="ghost"
                      className="mt-2 md:hidden"
                      onClick={() => setSidebarOpen(true)}
                    >
                      {t('chat.browseRooms')}
                    </Button>
                  )}
                </>}
              </div>}
            </div>
          </>
        )}
      </main>

      {/* #302 — right context rail. Rendered as a sibling to the main
          flex column so it can either push (desktop, expanded) or
          overlay (mobile, drawer). The rail itself early-returns null
          when ``roomId`` is null, so it's safe to mount unconditionally
          on routes that may not yet have a selected room. */}
      {/* Thread panel and context rail share the right-hand slot: at
          common laptop widths a fourth column squeezes the chat to
          ~256px and the room header overflows it. An open thread takes
          the slot; closing it restores the rail in whatever state the
          user had left it, since the rail's own collapse flag is never
          touched here. */}
      {selectedRoom && threadRoot ? (
        <ThreadPanel
          focusedMessageId={focusMessageId}
          root={threadRoot}
          selectedBranch={thread?.branch ?? null}
          onBranchChange={branch => setThread({ rootId: threadRoot.id, branch })}
          replies={threadIndex.repliesByRoot.get(threadRoot.id) ?? []}
          participants={participants}
          myParticipantId={myParticipantId}
          roomId={selectedRoom}
          connected={connected}
          mentionUsers={mentionUsers}
          mentionRooms={mentionRooms}
          onSend={(content, metadata) => send(content, metadata, threadRoot.id)}
          onTyping={sendTyping}
          onClose={() => closeThread()}
          workers={threadWorkers}
          onCancelTurns={cancelTurns}
          peerChains={peerChains}
          onCancelPeerChain={cancelPeerChain}
          retryFor={retryFor}
        />
      ) : selectedRoom ? (
        <RightContextRail
          key={selectedRoom}
          roomId={selectedRoom}
          participants={participants}
          work={work}
          open={rightRailOpen}
          onClose={() => setRightRailOpen(false)}
        />
      ) : null}
    </div>
    </AgentActionsContext.Provider>
  )
}
