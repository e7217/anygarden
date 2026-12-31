import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, MessageSquareReply } from 'lucide-react'
import { EntityAvatar } from '@/components/EntityAvatar'
import type { ThreadReplyAffordanceProps } from '@/components/ThreadReplyAffordance'
import { TaskStatusIcon } from '@/components/right-rail/WorkRow'
import TurnCancelControl from '@/components/TurnCancelControl'
import { AgentTaskRow } from '@/components/ui/agent-task-row'
import { useLocale } from '@/i18n/LocaleProvider'
import {
  currentActivity,
  MAX_THREAD_INDENT,
  primaryChain,
  questionProgress,
  questionRows,
  type PeerChain,
} from '@/lib/peerChains'
import PeerChainHoverSummary from './PeerChainHoverSummary'
import { activityText } from './PeerChainProgressCard'
import PeerChainStopButton from './PeerChainStopButton'
import PeerStateBadge from './PeerStateBadge'

type Props = ThreadReplyAffordanceProps & { chains: PeerChain[]; count: number }

/** Keep the reply action, disclosure and thread-wide stop independent. */
export default function PeerThreadSummary({
  root,
  count,
  task,
  active,
  selectedBranch,
  isMine,
  chains,
  onOpen,
  onCancelChain,
  stopTurnIds = [],
  onStop,
}: Props) {
  const { t } = useLocale()
  const hoverId = useId()
  const listId = useId()
  const [expanded, setExpanded] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const running = chains.filter((chain) => chain.state === 'active')
  const current = primaryChain(chains)!
  const busy = running.length > 0
  const wasBusy = useRef(busy)
  useEffect(() => {
    // Completed children can still be waiting on the initiating agent.
    // Collapse once per terminal transition, never on a subsequent poll.
    if (wasBusy.current && !busy) {
      if (list.current?.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true })
      setExpanded(false)
    }
    wasBusy.current = busy
  }, [busy])

  const progress = questionProgress(chains)
  const issues = progress.failed + progress.timeout + progress.cancelled
  const stopped = !busy && chains.some((chain) => chain.state === 'cancelled')
  const activity = busy ? activityText(t, currentActivity(current)) : ''
  const countText = t('peerChains.summary.count', progress)
  const outcome = stopped
    ? t('peerChains.state.cancelled')
    : issues
      ? t('peerChains.summary.issues', { count: issues })
      : ''
  const label = [t(expanded ? 'peerChains.summary.hide' : 'peerChains.summary.show'), countText, activity, outcome]
    .filter(Boolean)
    .join(' · ')

  async function stopAll() {
    if (!onCancelChain) return false
    const results = await Promise.all(running.map((chain) => onCancelChain(chain.id)))
    if (stopTurnIds.length && onStop) results.push(await onStop(stopTurnIds))
    return results.every(Boolean)
  }

  return (
    <div className={`@container mt-1.5 flex min-w-0 flex-col ${isMine ? 'items-end' : 'items-start'}`}>
      <div className="flex max-w-full items-center gap-1 text-badge font-medium">
        <div className="group/chain relative shrink-0">
          <button
            type="button"
            onClick={() => onOpen(root.id)}
            data-thread-trigger={root.id}
            aria-label={`${t(count === 1 ? 'chat.openThreadReply' : 'chat.openThreadReplies', { count })}${task ? ` · ${task.title}` : ''}`}
            aria-describedby={busy && !expanded ? hoverId : undefined}
            aria-expanded={active}
            className="flex min-h-[var(--control-sm-height)] items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 font-semibold tabular-nums text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] aria-expanded:bg-[var(--color-brand-tint-bg)] aria-expanded:text-[var(--color-brand-tint-text)]"
          >
            {task && <span className="flex [&>svg]:size-4"><TaskStatusIcon task={task} /></span>}
            <MessageSquareReply className="size-4" aria-hidden />
            {count > 0 && count}
          </button>
          {busy && !expanded && <PeerChainHoverSummary chain={current} id={hoverId} alignEnd={false} />}
        </div>
        <button
          ref={toggle}
          type="button"
          data-testid="peer-summary-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={label}
          title={label}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-h-[var(--control-sm-height)] min-w-0 items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] aria-expanded:bg-[var(--color-surface-alt)]"
        >
          <span className={`shrink-0 tabular-nums ${busy ? 'hidden @md:inline' : ''}`}>{countText}</span>
          {busy && (
            <>
              <span aria-hidden className="hidden @md:inline">
                ·
              </span>
              <span data-testid="thread-working" className="truncate">
                {activity}
              </span>
            </>
          )}
          {outcome && <span className="truncate text-[var(--color-warning)]">{outcome}</span>}
          <ChevronDown size={15} aria-hidden className={`shrink-0 ${expanded ? 'rotate-180' : ''}`} />
        </button>
        {busy
          ? onCancelChain && (
              <PeerChainStopButton
                chain={current}
                onCancel={stopAll}
                text={t('peerChains.stop')}
                label={t('peerChains.stopLabel')}
                description={t('peerChains.stopThreadDescription')}
              />
            )
          : onStop &&
            stopTurnIds.length > 0 && (
              <TurnCancelControl
                requestIds={stopTurnIds}
                label={t('chat.stopThreadLabel')}
                text={t('chat.stopThread')}
                onCancel={onStop}
              />
            )}
      </div>
      <div
        ref={list}
        id={listId}
        hidden={!expanded}
        className="mt-1 w-full max-w-lg border-y border-[var(--color-border)] py-1"
      >
        {expanded && busy && (
          <p className="px-2 py-1 text-badge text-[var(--color-foreground-muted)] @md:hidden">{countText}</p>
        )}
        {expanded &&
          chains.map((chain) => (
            <div key={chain.id}>
              {chains.length > 1 && <p className="px-2 pt-2 text-badge font-semibold">{chain.root.name}</p>}
              {questionRows(chain).map(({ node, path }) => {
                const level = Math.min(path.length - 2, MAX_THREAD_INDENT)
                return (
                  <div
                    key={node.id}
                    data-question-id={node.id}
                    className={level ? 'border-s border-[var(--color-border)] ps-1' : undefined}
                    style={{ marginInlineStart: `calc(var(--space-4) * ${level})` }}
                  >
                    <AgentTaskRow
                      label={node.target_name}
                      description={node.question}
                      icon={
                        <EntityAvatar
                          id={node.target_agent_id ?? node.target_participant_id}
                          name={node.target_name}
                          kind="agent"
                        />
                      }
                      status={<PeerStateBadge state={node.state} title={node.reason} />}
                      selected={selectedBranch?.chainId === chain.id && selectedBranch.nodeId === node.id}
                      onSelect={() => onOpen(root.id, { chainId: chain.id, nodeId: node.id })}
                    />
                  </div>
                )
              })}
            </div>
          ))}
      </div>
    </div>
  )
}
