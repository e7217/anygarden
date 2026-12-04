import type { KeyboardEvent, ReactNode } from 'react'
import { Maximize2, X } from 'lucide-react'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MasterAgent } from '@/lib/masterChat'

interface Props {
  agent: MasterAgent | null
  onClose: () => void
  /** Opens the DM as a normal room page; absent until the room exists. */
  onOpenFull?: () => void
  children: ReactNode
}

function avatarKind(raw: string | null): AvatarKind | null {
  return raw === 'emoji' || raw === 'lucide' ? raw : null
}

/**
 * The floating chat panel (#1073): a card above the launcher on desktop,
 * the whole screen on phones. Not modal — the page behind stays usable.
 */
export default function MasterChatPanel({ agent, onClose, onOpenFull, children }: Props) {
  const { t } = useLocale()
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Popovers inside (mentions) claim Escape with preventDefault first.
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    onClose()
  }
  return (
    <section
      id="master-chat-panel"
      role="dialog"
      aria-modal="false"
      aria-label={agent ? `${t('masterChat.title')} · ${agent.name}` : t('masterChat.title')}
      onKeyDown={onKeyDown}
      data-testid="master-chat-panel"
      className="master-chat-panel pointer-events-auto flex flex-col overflow-hidden bg-[var(--color-surface)] text-[var(--color-foreground)] max-md:fixed max-md:inset-0 md:h-[min(40rem,calc(100dvh-var(--master-chat-bottom)-3rem-var(--space-6)-var(--space-3)))] md:w-[min(26rem,calc(100vw-2*var(--space-6)))] md:rounded-[var(--radius-lg)] md:border md:border-[var(--color-border)] md:shadow-deep"
    >
      <header className="flex min-h-[var(--control-lg-height)] shrink-0 items-center gap-2 border-b border-[var(--color-border)] px-[var(--space-4)] py-2">
        {agent && (
          <EntityAvatar
            id={agent.id}
            name={agent.name}
            kind="agent"
            engine={agent.engine}
            avatarKind={avatarKind(agent.avatar_kind)}
            avatarValue={agent.avatar_value}
            size="sm"
          />
        )}
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold">
          {agent ? agent.name : t('masterChat.title')}
        </h2>
        {onOpenFull && (
          <Button variant="ghost" size="icon" onClick={onOpenFull} aria-label={t('masterChat.openFull')} title={t('masterChat.openFull')} data-testid="master-chat-open-full">
            <Maximize2 aria-hidden="true" />
          </Button>
        )}
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('masterChat.close')} title={t('masterChat.close')} data-testid="master-chat-close">
          <X aria-hidden="true" />
        </Button>
      </header>
      {children}
    </section>
  )
}
