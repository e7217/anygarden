import { useRef, useState, type ReactNode } from 'react'
import { MoreHorizontal } from 'lucide-react'
import SidebarMenuPopover from '@/components/SidebarMenuPopover'
import { useLocale } from '@/i18n/LocaleProvider'

export interface MessageAction {
  key: string
  label: string
  icon: ReactNode
  onSelect: () => void
  destructive?: boolean
}

/**
 * A message's actions behind one button, for touch. With a mouse the same
 * actions appear on hover instead, so this stays hidden there.
 */
export default function MessageActions({ messageId, actions }: { messageId: string; actions: MessageAction[] }) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  if (actions.length === 0) return null
  return (
    <div ref={root} className="relative md:pointer-fine:hidden">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('chat.messageActions')}
        data-message-actions={messageId}
        className="inline-flex size-[var(--control-icon-size)] items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-subtle)] hover:bg-[var(--color-surface-hover)] aria-expanded:bg-[var(--color-surface-hover)]"
      >
        <MoreHorizontal className="size-4" aria-hidden="true" />
      </button>
      {open && (
        <SidebarMenuPopover anchorRef={root} label={t('chat.messageActions')} onClose={() => setOpen(false)}>
          <ul className="py-1">
            {actions.map(action => (
              <li key={action.key}>
                <button
                  type="button"
                  onClick={() => { setOpen(false); action.onSelect() }}
                  data-testid={`message-action-${action.key}`}
                  className={`flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-2 text-left text-caption hover:bg-[var(--color-surface-hover)] [&_svg]:size-4 ${action.destructive ? 'text-[var(--color-destructive)]' : 'text-[var(--color-foreground)]'}`}
                >
                  {action.icon}
                  <span>{action.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </SidebarMenuPopover>
      )}
    </div>
  )
}
