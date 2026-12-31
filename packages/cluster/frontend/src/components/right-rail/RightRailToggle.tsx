import { useEffect, useState } from 'react'
import { SquareCheck } from 'lucide-react'
import { useRightSidebarLayout } from '@/hooks/useRightSidebarLayout'
import { useLocale } from '@/i18n/LocaleProvider'

interface RightRailToggleProps {
  /** Unfinished tasks; hidden at zero. */
  count: number
  /** Questions and approvals this person can settle now. */
  waiting: number
  /** Below 1024px the panel is an overlay the host opens. */
  onMobileOpen?: () => void
  mobileOpen?: boolean
  /** An open thread sits in the same slot; pressing swaps it for the list. */
  threadOpen?: boolean
  onLeaveThread?: () => void
}

/**
 * Opens the room's work list from the header (ROOM-19). The count says how
 * much is under way; an amber dot says something waits for this person.
 */
export default function RightRailToggle({ count, waiting, onMobileOpen, mobileOpen = false, threadOpen = false, onLeaveThread }: RightRailToggleProps) {
  const { t } = useLocale()
  const { collapsed, setCollapsed } = useRightSidebarLayout()
  const [compact, setCompact] = useState(() =>
    typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 1023px)').matches : true,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(max-width: 1023px)')
    const update = () => setCompact(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const isOpen = !threadOpen && (compact ? mobileOpen : !collapsed)
  const handleClick = () => {
    if (threadOpen) onLeaveThread?.()
    if (compact) onMobileOpen?.()
    else setCollapsed(isOpen)
  }

  const name = count > 0 ? t('roomWork.openCount', { count }) : t('chat.tasks')
  const label = waiting > 0 ? `${name}, ${t('roomWork.waiting', { count: waiting })}` : name
  return (
    <button
      type="button"
      onClick={handleClick}
      data-testid="right-rail-toggle"
      aria-controls="room-context-rail"
      aria-expanded={isOpen}
      aria-label={label}
      title={label}
      className={`relative inline-flex h-[var(--control-icon-size)] min-w-[var(--control-icon-size)] shrink-0 items-center justify-center gap-1 rounded-[var(--radius-sm)] px-1.5 text-caption font-medium transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] ${isOpen ? 'bg-[var(--color-surface-hover)] text-[var(--color-foreground)]' : 'text-[var(--color-foreground-muted)]'}`}
    >
      <SquareCheck aria-hidden="true" className="size-4" />
      {count > 0 && <span className="tabular-nums">{count}</span>}
      {waiting > 0 && (
        <span aria-hidden="true" data-testid="right-rail-waiting-dot" className="absolute right-0.5 top-0.5 size-2 rounded-full bg-[var(--color-warning)] ring-2 ring-[var(--color-surface)]" />
      )}
    </button>
  )
}
