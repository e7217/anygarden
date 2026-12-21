import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MessageKey } from '@/i18n/messages'
import type { ActivePeerEdge } from '@/lib/agentLinks'

export interface SummaryRoom { id: string; name: string }
export interface SummaryTask { id: string; title: string; roomName: string; href: string }

interface Props {
  /** Inbox items waiting on the person, newest first. */
  needsYou: SummaryTask[]
  /** Rooms with an agent answering now, and who. */
  running: { room: SummaryRoom; agentIds: string[] }[]
  activeEdges: readonly ActivePeerEdge[]
  roomsWithNews: SummaryRoom[]
  nameOf: (agentId: string) => string
}

type Section = 'needsYou' | 'running' | 'news'
const CHIP_LABELS: Record<Section, MessageKey> = {
  needsYou: 'agentLinks.chip.needsYou', running: 'agentLinks.chip.running', news: 'agentLinks.chip.news',
}
const TITLES: Record<Section, MessageKey> = {
  needsYou: 'agentLinks.needsYou', running: 'agentLinks.runningNow', news: 'agentLinks.roomsWithNews',
}
const LIMIT_TASKS = 3
const LIMIT_ROOMS = 5

/**
 * COL-19, #1067 — what needs the person, what is running and where there is
 * news, as a row of counts at the map's top left. Each count opens its list;
 * a section with nothing in it has no count, and a quiet overview shows none.
 */
export default function AgentOverviewChips({ needsYou, running, activeEdges, roomsWithNews, nameOf }: Props) {
  const { t } = useLocale()
  const [open, setOpen] = useState<Section | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const counts: Record<Section, number> = { needsYou: needsYou.length, running: running.length, news: roomsWithNews.length }
  const sections = (['needsYou', 'running', 'news'] as const).filter(section => counts[section] > 0)
  const shown = open && counts[open] > 0 ? open : null

  useEffect(() => {
    if (!shown) return
    const onDown = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(null) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(null) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [shown])

  if (!sections.length) return null
  const rowClass = 'block rounded-[var(--radius-sm)] px-2 py-1.5 hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]'
  const lists: Record<Section, () => ReactNode> = {
    needsYou: () => <>
      <ul className="space-y-1">
        {needsYou.slice(0, LIMIT_TASKS).map(task => (
          <li key={task.id}>
            <Link to={task.href} className={`${rowClass} border border-[var(--color-warning)] bg-[var(--color-warning-soft)]`}>
              <span className="block break-words text-caption font-medium text-[var(--color-foreground)]">{task.title}</span>
              <span className="block text-badge font-semibold text-[var(--color-foreground-muted)]">#{task.roomName}</span>
            </Link>
          </li>
        ))}
      </ul>
      <Link to="/inbox" className="mt-2 inline-block px-2 text-caption font-medium text-[var(--color-brand-text)] hover:underline">{t('agentLinks.openInbox')}</Link>
    </>,
    running: () => <ul className="space-y-1">
      {running.map(({ room, agentIds }) => {
        const asks = activeEdges.filter(edge => edge.room_id === room.id)
        return (
          <li key={room.id}>
            <Link to={`/rooms/${room.id}`} className={rowClass}>
              <span className="block break-words text-caption font-medium text-[var(--color-foreground)]">#{room.name}</span>
              <span className="block break-words text-badge font-semibold text-[var(--color-foreground-muted)]">
                {asks.length > 0
                  ? asks.map(edge => t('agentLinks.asking', { from: nameOf(edge.from_agent_id), to: nameOf(edge.to_agent_id) })).join(' · ')
                  : agentIds.map(nameOf).join(', ')}
              </span>
            </Link>
          </li>
        )
      })}
    </ul>,
    news: () => <ul className="space-y-0.5">
      {roomsWithNews.slice(0, LIMIT_ROOMS).map(room => (
        <li key={room.id}>
          <Link to={`/rooms/${room.id}`} className={`${rowClass} break-words text-caption font-medium text-[var(--color-foreground)]`}>#{room.name}</Link>
        </li>
      ))}
    </ul>,
  }
  return (
    <div ref={rootRef} className="relative">
      <div className="flex flex-wrap gap-2" data-testid="agent-overview-chips">
        {sections.map(section => (
          <button
            key={section}
            type="button"
            aria-expanded={shown === section}
            aria-controls={shown === section ? popoverId : undefined}
            onClick={() => setOpen(previous => previous === section ? null : section)}
            className={`inline-flex h-[var(--control-sm-height)] items-center rounded-[var(--radius-sm)] border bg-[var(--color-surface-elevated)] px-3 text-caption font-medium text-[var(--color-foreground)] shadow-whisper hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] aria-expanded:bg-[var(--color-surface-hover)] ${section === 'needsYou' ? 'border-[var(--color-warning)]/30 text-[var(--color-warning)]' : 'border-[var(--color-border)]'}`}
          >
            {t(CHIP_LABELS[section], { count: counts[section] })}
          </button>
        ))}
      </div>
      {shown && (
        <div
          id={popoverId}
          role="region"
          aria-label={t(TITLES[shown])}
          className="absolute left-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-2 shadow-deep"
        >
          <h3 className="mb-1 px-2 text-caption font-semibold text-[var(--color-foreground)]">{t(TITLES[shown])}</h3>
          {lists[shown]()}
        </div>
      )}
    </div>
  )
}
