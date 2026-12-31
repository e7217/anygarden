import { forwardRef } from 'react'
import { MessageCircle, X } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleProvider'

interface Props {
  open: boolean
  agentName: string | null
  onToggle: () => void
}

/** A single launcher for the mobile page header and floating widget (#1073). */
const MasterChatLauncher = forwardRef<HTMLButtonElement, Props>(function MasterChatLauncher({ open, agentName, onToggle }, ref) {
  const { t } = useLocale()
  const label = open
    ? t('masterChat.closeLauncher')
    : agentName ? t('masterChat.openLauncherNamed', { name: agentName }) : t('masterChat.openLauncher')
  return (
    <button
      ref={ref}
      type="button"
      onClick={onToggle}
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls="master-chat-panel"
      data-testid="master-chat-launcher"
      className="master-chat-launcher pointer-events-auto flex size-[var(--control-lg-height)] items-center justify-center rounded-full bg-[var(--color-brand)] text-[var(--color-on-brand)] shadow-card transition-[background-color,box-shadow] hover:bg-[var(--color-brand-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-background)] max-md:data-[open=true]:hidden"
      data-open={open}
    >
      {open ? <X className="size-5" aria-hidden="true" /> : <MessageCircle className="size-5" aria-hidden="true" />}
    </button>
  )
})

export default MasterChatLauncher
