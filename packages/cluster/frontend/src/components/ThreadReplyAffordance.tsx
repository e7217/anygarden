import { MessageSquareReply } from 'lucide-react'
import BrailleSpinner from '@/components/BrailleSpinner'
import TurnCancelControl from '@/components/TurnCancelControl'
import Elapsed from '@/components/Elapsed'
import type { ChatMessage } from '@/hooks/useWebSocket'
import type { Participant } from '@/pages/ChatPage'
import { formatMessageTimestamp } from '@/lib/datetime'
import { TaskStatusIcon } from '@/components/right-rail/WorkRow'
import type { Task } from '@/hooks/useRoomTasks'
import { useLocale } from '@/i18n/LocaleProvider'
import { replyCount, lastReplyAt, type ThreadIndex } from '@/lib/threads'
import type { PeerBranch, PeerChain } from '@/lib/peerChains'
import PeerThreadSummary from '@/components/peer-chains/PeerThreadSummary'

export interface ThreadReplyAffordanceProps {
  root: ChatMessage
  index: ThreadIndex
  participants: Record<string, Participant>
  /** Mirrors the bubble's alignment so the control sits under it. */
  isMine: boolean
  /** True when this thread is the one open in the side panel. */
  active: boolean
  /** The task this message became; its status leads the pill. */
  task?: Task
  selectedBranch?: PeerBranch | null
  onOpen: (rootMessageId: string, branch?: PeerBranch) => void
  /** ENG-09 — agents answering inside this thread right now. */
  workingNames?: string[]
  /** #893 — when the longest-running of them started (browser clock, ms). */
  workingSince?: number
  /** Open turns in this thread; one stop control cancels them all. */
  stopTurnIds?: string[]
  onStop?: (requestIds: string[]) => Promise<boolean>
  /** #1013 — question chains whose questions live in this thread.
   *  The row then reports the chain's progress (including agents working
   *  outside this room) and its one stop ends the chains too. */
  chains?: PeerChain[]
  /** Stops one chain; omitted when the viewer may not stop agents. */
  onCancelChain?: (chainId: string) => Promise<boolean>
}

/**
 * The control that opens a message's thread.
 *
 * Two states. A thread with replies, or a message that became a task,
 * shows a small pill: the task's status, then how many replies. A message
 * with neither only offers a thread, on hover; touch has it in the
 * message's menu so the timeline is not a wall of buttons.
 *
 * #1013 — while agents ask agents under this message, the row is also
 * where that shows: one progress line, one stop, and on hover who asked
 * whom. A separate progress card used to repeat all three.
 */
export default function ThreadReplyAffordance(props: ThreadReplyAffordanceProps) {
  const {
    root,
    index,
    participants,
    isMine,
    active,
    onOpen,
    workingNames = [],
    workingSince,
    stopTurnIds = [],
    onStop,
    task,
  } = props
  const { locale, t } = useLocale()
  const count = replyCount(index, root.id)
  const align = isMine ? 'justify-end' : 'justify-start'
  if (props.chains?.length) {
    return <PeerThreadSummary {...props} chains={props.chains} count={count} />
  }
  const working = workingNames.length > 0
  const workingText = t('chat.threadWorking', { names: workingNames.join(', ') })
  const since = workingSince

  // A thread with work under way advertises itself even before its
  // first reply lands, so the reader can see and stop it from here.
  if (count === 0 && !working && !task) {
    return (
      <div className={`absolute top-0 hidden md:pointer-fine:flex ${isMine ? 'left-0' : 'right-0'}`}>
        <button
          type="button"
          onClick={() => onOpen(root.id)}
          data-thread-trigger={root.id}
          aria-label={t('chat.replyInThread')}
          className={`
            flex min-h-[var(--control-sm-height)] items-center gap-1 rounded-[var(--radius-sm)] px-2
            text-badge font-semibold text-[var(--color-foreground-subtle)] bg-[var(--color-surface)]
            transition-opacity hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground-muted)]
            focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--color-brand)]
            ${active ? 'opacity-100' : 'opacity-0 group-hover/message:opacity-100'}
          `}
        >
          <MessageSquareReply className="h-3 w-3" />
          {t('chat.replyInThread')}
        </button>
      </div>
    )
  }

  const last = lastReplyAt(index, root.id)
  const label = count > 0 ? t(count === 1 ? 'chat.openThreadReply' : 'chat.openThreadReplies', { count }) : t('chat.replyInThread')

  return (
    <div className={`mt-1 flex flex-wrap items-center gap-1 ${align}`}>
      <div className="relative min-w-0 max-w-full">
        <button
          type="button"
          onClick={() => onOpen(root.id)}
          data-thread-trigger={root.id}
          aria-label={task ? `${label} · ${task.title}` : label}
          title={last ? formatMessageTimestamp(last, new Date(), locale) : undefined}
          aria-expanded={active}
          className={`
            flex min-h-[var(--control-sm-height)] max-w-full items-center gap-2 rounded-[var(--radius-sm)] px-2
            text-badge font-semibold transition-colors
            focus-visible:outline-2 focus-visible:outline-[var(--color-brand)]
            ${active
              ? 'bg-[var(--color-brand-tint-bg)] text-[var(--color-brand-tint-text)]'
              : 'text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)]'}
          `}
        >
          {task && <span className="flex [&>svg]:size-4"><TaskStatusIcon task={task} /></span>}
          <span className="flex items-center gap-1 tabular-nums">
            <MessageSquareReply aria-hidden="true" className="size-4" />
            {count > 0 && count}
          </span>
          {working && (
            <span className="flex min-w-0 items-center gap-1.5 text-[var(--color-foreground-muted)]">
              <BrailleSpinner />
              <span className="truncate" data-testid="thread-working">{workingText}</span>
              {since !== undefined && !Number.isNaN(since) && (
                <span className="shrink-0 whitespace-pre">
                  {'· '}<Elapsed since={since} />
                </span>
              )}
            </span>
          )}
        </button>
      </div>
      {working && onStop && (
        <TurnCancelControl
          requestIds={stopTurnIds}
          label={t('chat.stopThreadLabel')}
          text={t('chat.stopThread')}
          onCancel={onStop}
        />
      )}
    </div>
  )
}
