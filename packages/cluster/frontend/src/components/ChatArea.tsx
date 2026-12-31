import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScrollArea, scrollToEnd } from '@/components/ui/scroll-area'
import MessageBubble from '@/components/MessageBubble'
import ConversationStarter from '@/components/ConversationStarter'
import RoomQueryBanner from '@/components/RoomQueryBanner'
import BrailleSpinner from '@/components/BrailleSpinner'
import TurnCancelControl from '@/components/TurnCancelControl'
import Elapsed from '@/components/Elapsed'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Task } from '@/hooks/useRoomTasks'
import type { ChatMessage } from '@/hooks/useWebSocket'
import type { Participant } from '@/pages/ChatPage'
import { useRooms } from '@/hooks/useRooms'
import {
  buildPendingQueries,
  seedTerminalDismissals,
} from '@/lib/pending-queries'
import { useRoomFiles } from '@/hooks/useRoomFiles'
import ThreadReplyAffordance from '@/components/ThreadReplyAffordance'
import { canHostThread, type ThreadIndex } from '@/lib/threads'
import { workLabel, type AgentStage, type AgentWorkDetail, type PeerProgress } from '@/lib/typingStage'
import { activeTurnByParticipant, placeWorkingParticipants, threadTurnIds, type OpenTurn } from '@/lib/openTurns'
import { isHiddenSystemMessage } from '@/lib/systemMessages'
import { alignsRight } from '@/lib/messageLayout'
import { useLocale } from '@/i18n/LocaleProvider'
import PeerChainProgressCard from '@/components/peer-chains/PeerChainProgressCard'
import { chainAnchorId, type PeerBranch, type PeerChain } from '@/lib/peerChains'

interface ChatAreaProps {
  messages: ChatMessage[]
  /** The room's history is still being fetched. With no messages yet,
   *  this shows a loading placeholder instead of the empty-room prompt. */
  loading?: boolean
  /** An empty 1:1 conversation: the agent's name, for the examples to start with. */
  starterName?: string
  onPickStarter?: (text: string) => void
  /** An empty room without agents: offers to add one. */
  onAddAgent?: () => void
  focusedMessageId?: string | null
  participants: Record<string, Participant>
  myParticipantId: string | null
  typingUsers?: Set<string>
  typingStages?: Record<string, AgentStage>
  typingProgress?: Record<string, PeerProgress>
  typingWork?: Record<string, AgentWorkDetail>
  /** #893 — when each agent started working (browser clock, ms). */
  typingSince?: Record<string, number>
  /** Grouped view of ``messages`` — replies are rendered in the
   *  thread panel, not inline in this timeline. Computed once by
   *  ``ChatPage`` so the panel and the timeline agree.
   *
   *  Optional on purpose: the guest room (§11.5) is a single flat
   *  surface with no thread panel to open, so it omits this and keeps
   *  the pre-thread behaviour of rendering every message inline.
   *  Grouping there would hide replies with no way to reach them. */
  threadIndex?: ThreadIndex
  /** Root id of the thread currently open in the side panel. */
  activeThreadRootId?: string | null
  selectedBranch?: PeerBranch | null
  onOpenThread?: (rootMessageId: string, branch?: PeerBranch) => void
  /** Tasks by the message they came from; marks that message's thread. */
  taskByMessage?: Record<string, Task>
  /** Resend for a failed answer, or ``undefined`` when there is none. */
  retryFor?: (message: ChatMessage) => (() => void) | undefined
  /** ENG-09 — show a stop control beside working agents. Off for guests,
   *  whom the cancel endpoint rejects. */
  canCancelTurns?: boolean
  /** ENG-09 — the room's open general turns (``useOpenTurns``). Work
   *  answering inside a thread is shown on that thread's reply row, not
   *  at the bottom of the timeline. */
  openTurns?: OpenTurn[]
  onCancelTurns?: (requestIds: string[]) => Promise<boolean>
  /** #1006 — the room's agent question chains (``usePeerChains``). A
   *  running one shows a progress card under the message it hangs off. */
  peerChains?: PeerChain[]
  onCancelPeerChain?: (chainId: string) => Promise<boolean>
}

const NO_CHAINS: PeerChain[] = []
const ANNOUNCE_EXCERPT_CHARS = 140

/** Plain text for a screen-reader announcement: mention tokens become
 *  names, markdown punctuation and extra whitespace go, and long
 *  messages are cut to an excerpt. */
function announcementExcerpt(content: string, nameOf: (pid: string) => string): string {
  const text = content
    .replace(/<@user:([^>]+)>/g, (_, id: string) => `@${nameOf(id)}`)
    .replace(/<#room:[^>]+>/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~|]+/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > ANNOUNCE_EXCERPT_CHARS ? `${text.slice(0, ANNOUNCE_EXCERPT_CHARS).trimEnd()}…` : text
}

export default function ChatArea({
  messages,
  loading = false,
  starterName,
  onPickStarter,
  onAddAgent,
  focusedMessageId,
  participants,
  myParticipantId,
  typingUsers,
  typingStages = {},
  typingProgress = {},
  typingWork = {},
  typingSince = {},
  threadIndex,
  activeThreadRootId,
  selectedBranch,
  onOpenThread,
  taskByMessage,
  retryFor,
  canCancelTurns = true,
  openTurns = [],
  onCancelTurns,
  peerChains = NO_CHAINS,
  onCancelPeerChain,
}: ChatAreaProps) {
  const { t } = useLocale()
  const bottomRef = useRef<HTMLDivElement>(null)
  // Radix ScrollArea forwards the outer ref to its Root element;
  // the actual scrolling viewport is a descendant with
  // ``data-radix-scroll-area-viewport``. IntersectionObserver
  // needs the viewport as root to correctly detect visibility.
  const scrollRootRef = useRef<HTMLDivElement>(null)
  const getViewport = useCallback((): HTMLElement | null => {
    const root = scrollRootRef.current
    if (!root) return null
    return root.querySelector('[data-radix-scroll-area-viewport]') as HTMLElement | null
  }, [])
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set())
  const { rooms, agentDMs } = useRooms()
  const timeline = threadIndex ? threadIndex.roots : messages
  // Bubbles are memoised, so they get one opener for the life of the list.
  const openThreadRef = useRef(onOpenThread)
  useEffect(() => { openThreadRef.current = onOpenThread })
  const replyTo = useCallback((id: string) => openThreadRef.current?.(id), [])

  // Room-name resolver — checks regular project rooms first, then
  // agent DMs. Mirrors the lookup ``ChatPage.currentRoom`` does.
  const resolveRoomName = useCallback(
    (id: string): string | undefined => {
      for (const projectRooms of Object.values(rooms)) {
        const found = projectRooms.find(r => r.id === id)
        if (found) return found.name
      }
      const dm = agentDMs.find(r => r.id === id)
      return dm?.name
    },
    [rooms, agentDMs],
  )

  // Derive the current room id from the latest message. This is a
  // pragmatic choice: ChatArea doesn't accept ``roomId`` as a
  // prop, but every message carries ``room_id`` and the
  // useWebSocket hook resets ``messages`` on room switch. Safer
  // than threading a new prop through every call site.
  const currentRoomId = messages.length > 0 ? messages[messages.length - 1].room_id : ''
  const { files: roomFiles } = useRoomFiles(currentRoomId || null)

  // ``new Date()`` is produced inside the factory so a fresh now is
  // read every time ``messages``/``currentRoomId``/``dismissedIds``/
  // ``resolveRoomName`` change. We deliberately do NOT list
  // ``Date.now()`` or ``new Date()`` as a dep — that would create a
  // fresh reference on every render and make this useMemo useless
  // (or, worse, loop if something else depended on its output). TTL
  // accuracy relies on re-renders from new messages, typing events,
  // presence updates, etc., which happen often enough in practice.
  const pendingQueries = useMemo(
    () =>
      buildPendingQueries(
        messages,
        currentRoomId,
        dismissedIds,
        resolveRoomName,
        new Date(),
      ),
    [messages, currentRoomId, dismissedIds, resolveRoomName],
  )

  // Surfacing query_ids of currently-pending questions so
  // ``MessageBubble`` can render a "응답 대기 중" badge next to the
  // originating question (#94).
  const pendingQueryIds = useMemo(
    () =>
      new Set(
        pendingQueries.filter(q => q.status === 'pending').map(q => q.query_id),
      ),
    [pendingQueries],
  )

  // Seed dismissedIds on room (re-)entry with the terminal chips
  // already present in history. Without this, switching into an old
  // room re-surfaces every timeout/completed/solo chip the user has
  // already seen (#94). ``seededRoomRef`` fires the seed exactly once
  // per room: first we clear so an empty-history render is safe, and
  // the first non-empty ``messages`` snapshot supplies the seed. Later
  // results arriving while the user stays in the room are NOT seeded
  // — they still render as fresh chips.
  const seededRoomRef = useRef<string | null>(null)
  useEffect(() => {
    if (seededRoomRef.current === currentRoomId) return
    if (messages.length === 0) {
      setDismissedIds(new Set())
      return
    }
    setDismissedIds(seedTerminalDismissals(messages, currentRoomId))
    seededRoomRef.current = currentRoomId
  }, [currentRoomId, messages])

  // Auto-dismiss completed chips once their result bubble scrolls
  // into view. Timeout / solo chips are NOT auto-dismissed — the
  // user needs to see partial answers consciously.
  useEffect(() => {
    const viewport = getViewport()
    if (!viewport) return
    const completedIds = pendingQueries
      .filter(q => q.status === 'completed' && q.result_message_id)
      .map(q => ({ query_id: q.query_id, msg_id: q.result_message_id! }))
    if (completedIds.length === 0) return

    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const msgId = (entry.target as HTMLElement).dataset.messageId
          const match = completedIds.find(c => c.msg_id === msgId)
          if (match) {
            setDismissedIds(prev => {
              if (prev.has(match.query_id)) return prev
              const next = new Set(prev)
              next.add(match.query_id)
              return next
            })
          }
        }
      },
      { root: viewport, threshold: 0.4 },
    )
    for (const { msg_id } of completedIds) {
      const el = viewport.querySelector(
        `[data-message-id="${msg_id}"]`,
      )
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [pendingQueries, getViewport])

  const handleDismiss = useCallback((queryId: string) => {
    setDismissedIds(prev => {
      const next = new Set(prev)
      next.add(queryId)
      return next
    })
  }, [])

  const handleScrollTo = useCallback(
    (queryId: string) => {
      const q = pendingQueries.find(p => p.query_id === queryId)
      if (!q?.result_message_id) return
      const viewport = getViewport()
      if (!viewport) return
      const el = viewport.querySelector(
        `[data-message-id="${q.result_message_id}"]`,
      )
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    },
    [pendingQueries, getViewport],
  )

  const typingIds = Array.from(typingUsers ?? []).filter(pid => pid !== myParticipantId)
  const nameOf = (pid: string) => participants[pid]?.display_name ?? pid.slice(0, 8)
  // A thread shows its own work only when its reply row is on screen.
  // Also answers "does this row host a thread" for the timeline below.
  const shownRootIds = useMemo(
    () => new Set(
      threadIndex && onOpenThread ? timeline.filter(m => canHostThread(threadIndex, m.id)).map(m => m.id) : [],
    ),
    [threadIndex, onOpenThread, timeline],
  )
  // #1006 — active and past chains grouped by the message they hang off, once per
  // change instead of a scan of every chain for every row on each render.
  const chainsByMessage = useMemo(() => {
    const byMessage = new Map<string, PeerChain[]>()
    for (const chain of peerChains) {
      if (!chain.nodes.length) continue
      const anchor = chainAnchorId(chain)
      if (!byMessage.has(anchor)) byMessage.set(anchor, [])
      byMessage.get(anchor)!.push(chain)
    }
    return byMessage
  }, [peerChains])
  const { main: mainTypingIds, byThread: threadTypingIds } = placeWorkingParticipants(
    typingIds,
    openTurns,
    rootId => shownRootIds.has(rootId),
  )
  const typingNames = mainTypingIds.map(pid => {
    const label = workLabel(t, typingStages[pid], typingWork[pid], typingProgress[pid])
    return { pid, text: label ? `${nameOf(pid)} · ${label}` : nameOf(pid), since: typingSince[pid] }
  })
  // #893 — a thread's row shows how long its longest-running worker has gone.
  const threadSince = (rootId: string) => {
    const starts = (threadTypingIds.get(rootId) ?? [])
      .map(pid => typingSince[pid])
      .filter((value): value is number => value !== undefined)
    return starts.length ? Math.min(...starts) : undefined
  }
  // #880 — the latest sentence each working agent wrote, beside the spinner.
  const narrated = mainTypingIds.filter(pid => typingWork[pid]?.narration)
  const narration = narrated
    .map(pid => (narrated.length > 1 ? `${nameOf(pid)}: ` : '') + typingWork[pid]!.narration)
    .join(' · ')

  const cancellable = canCancelTurns && onCancelTurns
  const activeTurns = activeTurnByParticipant(openTurns)
  const typingAgentIds = (cancellable ? mainTypingIds : [])
    .filter(pid => participants[pid]?.kind === 'agent')

  // A reader inspecting an older request should not be pulled to the
  // latest answer when a branch or its parent finishes.
  const followLatest = useRef(true)
  const lastTop = useRef(0)
  // Names, work traces and task marks load after the messages and make them
  // taller. Until the reader does something, a room just opened keeps to its
  // end; later growth, such as a disclosure being opened, must not scroll.
  const opening = useRef(true)
  const focusedRef = useRef(focusedMessageId)
  focusedRef.current = focusedMessageId
  useEffect(() => {
    followLatest.current = true
    opening.current = true
  }, [currentRoomId])
  const settle = () => { opening.current = false }
  const columnRef = useCallback((column: HTMLDivElement | null) => {
    if (!column || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (opening.current && followLatest.current && !focusedRef.current) scrollToEnd(column)
    })
    observer.observe(column)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (focusedMessageId || !followLatest.current) return
    scrollToEnd(bottomRef.current)
    // A message that becomes a task gains a row.
  }, [messages, typingNames.length, focusedMessageId, taskByMessage])

  // Screen readers hear each finished message that arrives while the room
  // is open — not the history loaded on entry, older pages, or one's own
  // sends. Messages land whole (work in progress is the typing row), so
  // nothing is announced token by token.
  const [announcement, setAnnouncement] = useState('')
  const announcedRef = useRef<{ roomId: string; seq: number } | null>(null)
  useEffect(() => {
    if (!currentRoomId) return
    const latestSeq = messages.reduce((max, m) => Math.max(max, m.seq || 0), 0)
    const seen = announcedRef.current
    announcedRef.current = { roomId: currentRoomId, seq: Math.max(latestSeq, seen?.roomId === currentRoomId ? seen.seq : 0) }
    // The first snapshot of a room is its history.
    if (!seen || seen.roomId !== currentRoomId || latestSeq <= seen.seq) return
    const fresh = messages.filter(m =>
      m.seq > seen.seq && m.participant_id !== myParticipantId && !isHiddenSystemMessage(m),
    )
    const latest = fresh[fresh.length - 1]
    if (!latest) return
    const sender = latest.participant_id
      ? participants[latest.participant_id]?.display_name ?? latest.participant_id.slice(0, 8)
      : t('chat.a11y.unknownSender')
    const text = announcementExcerpt(latest.content, pid => participants[pid]?.display_name ?? pid.slice(0, 8))
    setAnnouncement(text
      ? t('chat.a11y.newMessage', { name: sender, text })
      : t('chat.a11y.newMessageNoText', { name: sender }))
    // ``participants``/``t`` only shape the text; a change to them must not
    // re-announce.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, currentRoomId, myParticipantId])
  const workingAnnouncement = mainTypingIds.length > 0
    ? t('chat.threadWorking', { names: mainTypingIds.map(nameOf).join(', ') })
    : ''

  if (messages.length === 0 && loading) {
    return <ChatHistorySkeleton label={t('chat.loadingMessages')} />
  }

  if (messages.length === 0 && starterName && onPickStarter) {
    return <ConversationStarter name={starterName} onPick={onPickStarter} />
  }

  if (messages.length === 0) {
    return (
      <div className="chat-column flex flex-1 flex-col items-center justify-center bg-[var(--color-surface)] py-4 text-center">
        <p className="text-lead text-[var(--color-foreground)]">{t(onAddAgent ? 'chat.whoWorks' : 'chat.noMessages')}</p>
        {onAddAgent && (
          <Button className="mt-4" onClick={onAddAgent} data-testid="empty-room-add-agent"><Plus />{t('chat.addAgent')}</Button>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col bg-[var(--color-surface)] min-h-0">
      {/* Polite live regions, kept mounted so changes are announced. The
          visible typing row is not live itself: its timers tick every
          second. */}
      <p role="status" aria-live="polite" className="sr-only" data-testid="chat-announcer">{announcement}</p>
      <p role="status" aria-live="polite" className="sr-only" data-testid="chat-working-announcer">{workingAnnouncement}</p>
      <RoomQueryBanner
        queries={pendingQueries}
        onDismiss={handleDismiss}
        onScrollTo={handleScrollTo}
      />
      <ScrollArea
        className="flex-1 bg-[var(--color-surface)]"
        ref={scrollRootRef}
        onPointerDownCapture={settle}
        onWheelCapture={settle}
        onKeyDownCapture={settle}
        onScrollCapture={event => {
          const viewport = getViewport()
          if (viewport && event.target === viewport) {
            // Only going up means reading back; a smooth scroll to the end
            // passes through the middle too.
            if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 24) followLatest.current = true
            else if (viewport.scrollTop < lastTop.current) followLatest.current = false
            lastTop.current = viewport.scrollTop
          }
        }}
      >
        <div ref={columnRef} data-testid="chat-column" className="chat-column flex flex-col gap-5 py-4">
          {/* With a thread index, only top-level messages appear here —
              replies live in the panel. ``roots`` preserves stream order
              and keeps orphaned replies (root outside the loaded
              window) visible rather than dropping them. Without one
              (guest room) every message renders inline as before. */}
          {timeline.map((msg, i) => {
            // #313 / #762 — auto-route echoes and ask_peer result messages
            // are internal plumbing, not chat content. The cluster persists
            // them so the audit trail is complete; we just hide them.
            if (isHiddenSystemMessage(msg)) return null
            const chains = chainsByMessage.get(msg.id) ?? NO_CHAINS
            const hostsThread = shownRootIds.has(msg.id)
            return (
              <div key={msg.seq || i} data-message-id={msg.id} className="group/message relative">
                <MessageBubble
                  message={msg}
                  participants={participants}
                  isMine={msg.participant_id === myParticipantId}
                  pendingQueryIds={pendingQueryIds}
                  roomFiles={roomFiles}
                  onReply={hostsThread && onOpenThread ? replyTo : undefined}
                  onRetry={retryFor?.(msg)}
                />
                {/* An orphaned reply renders here so it isn't lost, but it
                    cannot host a thread — the server rejects a thread rooted
                    at a reply, so an affordance would be a button that always
                    fails. Its own thread is reachable once its root loads. */}
                {hostsThread && threadIndex && onOpenThread && (
                  <ThreadReplyAffordance
                    root={msg}
                    index={threadIndex}
                    participants={participants}
                    isMine={alignsRight(msg, msg.participant_id === myParticipantId)}
                    active={activeThreadRootId === msg.id}
                    task={taskByMessage?.[msg.id]}
                    selectedBranch={activeThreadRootId === msg.id ? selectedBranch : null}
                    onOpen={onOpenThread}
                    workingNames={threadTypingIds.get(msg.id)?.map(nameOf)}
                    workingSince={threadSince(msg.id)}
                    stopTurnIds={cancellable ? threadTurnIds(openTurns, msg.id) : undefined}
                    onStop={onCancelTurns}
                    chains={chains}
                    onCancelChain={canCancelTurns ? onCancelPeerChain : undefined}
                  />
                )}
                {/* #1013 — the reply row above carries a chain's progress;
                    the card is only for a message that has no such row. */}
                {!hostsThread && chains.filter(chain => chain.state === 'active').map(chain => (
                  <PeerChainProgressCard
                    key={chain.id}
                    chain={chain}
                    onCancel={canCancelTurns ? onCancelPeerChain : undefined}
                  />
                ))}
              </div>
            )
          })}
          {typingNames.length > 0 && (
            <div className="flex flex-col items-start">
              <span className="mb-1 flex max-w-full flex-wrap gap-x-1 pl-1 text-badge font-semibold text-[var(--color-foreground-muted)]">
                {typingNames.map((entry, index) => (
                  <span key={entry.pid} className="flex min-w-0 max-w-full" data-testid="typing-name">
                    <span className="truncate">{entry.text}</span>
                    {/* #893 — kept whole; the name truncates first on a narrow screen. */}
                    {entry.since !== undefined && (
                      <span className="shrink-0 whitespace-pre">
                        {' · '}<Elapsed since={entry.since} />
                      </span>
                    )}
                    {index < typingNames.length - 1 && <span className="shrink-0">,</span>}
                  </span>
                ))}
              </span>
              <div className="flex max-w-full items-center gap-2">
                {/* #856 — unboxed like the agent reply it stands in for, so
                    the row does not change shape when the answer lands. */}
                <div className="px-1 py-1">
                  <BrailleSpinner />
                </div>
                {narration && (
                  <p
                    className="min-w-0 truncate text-caption font-medium text-[var(--color-foreground-muted)]"
                    title={narration}
                    data-testid="typing-narration"
                  >
                    {narration}
                  </p>
                )}
                {/* ENG-09 — stop control per agent working in the main
                    timeline; thread work is stopped from its reply row. */}
                {onCancelTurns && typingAgentIds.map(pid => {
                  const turn = activeTurns.get(pid)
                  return (
                    <TurnCancelControl
                      key={pid}
                      requestIds={turn ? [turn.request_id] : []}
                      label={t('chat.stopAgentTurn', { name: nameOf(pid) })}
                      onCancel={onCancelTurns}
                    />
                  )
                })}
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </ScrollArea>
    </div>
  )
}

// Alternating received/sent rows with varied widths, so the placeholder
// reads as a conversation rather than a list.
const SKELETON_ROWS = [
  { mine: false, lines: ['w-48', 'w-72'] },
  { mine: true, lines: ['w-56'] },
  { mine: false, lines: ['w-64', 'w-40', 'w-52'] },
  { mine: true, lines: ['w-44', 'w-60'] },
  { mine: false, lines: ['w-56'] },
]

function ChatHistorySkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="chat-history-loading"
      className="flex flex-1 flex-col min-h-0 bg-[var(--color-surface)]"
    >
      <div className="chat-column flex flex-1 flex-col justify-end gap-5 overflow-hidden py-4" aria-hidden="true">
        {SKELETON_ROWS.map((row, i) => (
          <div key={i} className={`flex items-start gap-3 ${row.mine ? 'flex-row-reverse' : ''}`}>
            {!row.mine && <div className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-[var(--color-surface-hover)]" />}
            <div className={`flex flex-col gap-2 ${row.mine ? 'items-end' : 'items-start'}`}>
              {!row.mine && <div className="h-3 w-24 animate-pulse rounded bg-[var(--color-surface-hover)]" />}
              {row.lines.map((width, j) => (
                <div key={j} className={`h-4 max-w-full ${width} animate-pulse rounded bg-[var(--color-surface-hover)]`} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="chat-column pb-4 text-center text-caption font-medium text-[var(--color-foreground-muted)]">{label}</p>
    </div>
  )
}
