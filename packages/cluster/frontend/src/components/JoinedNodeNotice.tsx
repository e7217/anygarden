import { ExternalLink, Link2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'

export interface JoinedServer {
  name: string
  url: string
}

/**
 * #1083 — shown instead of sign-up on a node that joined another server at
 * its first start: its agents are managed there. Creating an account here
 * is still possible for someone who also wants to use this node on its own.
 */
export default function JoinedNodeNotice({ server, onUseHere }: { server: JoinedServer; onUseHere: () => void }) {
  const { t } = useLocale()
  return (
    <div className="space-y-4 text-center">
      <Link2 className="mx-auto h-8 w-8 text-[var(--color-brand-text)]" aria-hidden="true" />
      <div className="space-y-1">
        <h2 className="text-lead text-[var(--color-foreground)]">{t('auth.joined.title', { name: server.name })}</h2>
        <p className="text-caption text-[var(--color-foreground-muted)]">{t('auth.joined.description', { name: server.name })}</p>
      </div>
      <Button asChild className="w-full">
        <a href={server.url}>
          {t('auth.joined.open', { name: server.name })}
          <ExternalLink aria-hidden="true" />
        </a>
      </Button>
      <button
        type="button"
        onClick={onUseHere}
        className="min-h-[var(--control-height)] text-caption font-medium text-[var(--color-brand-text)] underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] rounded-[var(--radius-sm)] px-1"
      >
        {t('auth.joined.useHere')}
      </button>
    </div>
  )
}
