import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'

interface WorkPanelHeaderProps {
  children: ReactNode
  /** Icon buttons for the open item, before the close button. */
  actions?: ReactNode
  /** Present on a detail: returns to what it was opened from. */
  onBack?: () => void
  onClose: () => void
}

/** The one-row header shared by the work list and its details. */
export default function WorkPanelHeader({ children, actions, onBack, onClose }: WorkPanelHeaderProps) {
  const { t } = useLocale()
  const back = useRef<HTMLButtonElement>(null)
  // A detail replaces the row that opened it, so focus has to move along.
  useEffect(() => { back.current?.focus({ preventScroll: true }) }, [])
  return (
    <header data-testid="right-rail-header" className="flex h-14 shrink-0 items-center gap-1 border-b border-[var(--color-border)] px-2 lg:h-[var(--room-header-h,3.5rem)]">
      {onBack && (
        <Button ref={back} variant="ghost" size="icon" onClick={onBack} aria-label={t('roomWork.back')} title={t('roomWork.back')} data-testid="room-work-back" className="text-[var(--color-foreground-muted)]">
          <ArrowLeft />
        </Button>
      )}
      <h2 className={`flex min-w-0 flex-1 items-center gap-1.5 truncate text-caption font-semibold text-[var(--color-foreground)] ${onBack ? '' : 'pl-1'}`}>{children}</h2>
      {actions}
      <Button variant="ghost" size="icon" onClick={onClose} data-drawer-close aria-label={t('common.close')} title={t('common.close')} data-testid="room-work-close" className="text-[var(--color-foreground-muted)]">
        <X />
      </Button>
    </header>
  )
}
