import { useState } from 'react'
import { ChevronRight, KeyRound, LockKeyhole, SlidersHorizontal } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import ApiKeysDialog from '@/components/ApiKeysDialog'
import ChangePasswordDialog from '@/components/ChangePasswordDialog'
import { useLocale } from '@/i18n/LocaleProvider'
import { LocaleToggle } from '@/i18n/LocaleToggle'
import { ThemeToggle } from '@/theme/ThemeToggle'

interface SidebarPreferencesMenuProps {
  email?: string
  serverVersion: string | null
  isAdmin?: boolean
}

/** Account preferences share a single, stable home beneath navigation. */
export default function SidebarPreferencesMenu({ email, serverVersion, isAdmin = false }: SidebarPreferencesMenuProps) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const [apiKeysOpen, setApiKeysOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          title={t('common.personalSettings')}
          aria-label={t('common.personalSettings')}
          className="flex min-h-[var(--control-height)] min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-sm)] px-1 text-left text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)]"
        >
          <SlidersHorizontal className="size-4 shrink-0" aria-hidden />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-badge" title={email}>{email}</span>
            {serverVersion && (
              <span className="truncate text-badge text-[var(--color-foreground-subtle)]" title={t('chat.serverVersion')}>
                v{serverVersion}
              </span>
            )}
          </span>
        </button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="workspace-ui max-w-md gap-5 text-caption"
        onOpenAutoFocus={event => {
          const active = event.currentTarget instanceof HTMLElement
            ? event.currentTarget.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
            : null
          if (active) {
            event.preventDefault()
            active.focus()
          }
        }}
      >
        <div className="pr-10">
          <DialogTitle>{t('common.personalSettings')}</DialogTitle>
          <p className="mt-1 text-caption text-[var(--color-foreground-muted)] [overflow-wrap:anywhere]">{email}</p>
        </div>
        <section className="space-y-2">
          <h3 className="text-caption font-semibold">{t('navigation.appearance')}</h3>
          <div className="settings-option flex-wrap">
            <span>{t('common.language')}</span>
            <LocaleToggle />
          </div>
          <div className="settings-option flex-wrap">
            <span>{t('common.theme')}</span>
            <ThemeToggle showLabel className="aria-pressed:bg-[var(--color-brand-tint-bg)] aria-pressed:text-[var(--color-brand-tint-text)]" />
          </div>
        </section>
        <section>
          <h3 className="mb-1 text-caption font-semibold">{t('navigation.security')}</h3>
          <Button variant="ghost" className="w-full justify-start px-0" onClick={() => setPasswordOpen(true)}>
            <LockKeyhole />{t('account.changePassword')}<ChevronRight className="ml-auto" />
          </Button>
          <Button variant="ghost" className="w-full justify-start px-0" onClick={() => setApiKeysOpen(true)}>
            <KeyRound />{t('apiKeys.menuItem')}<ChevronRight className="ml-auto" />
          </Button>
        </section>
        <ApiKeysDialog open={apiKeysOpen} onOpenChange={setApiKeysOpen} isAdmin={isAdmin} />
        <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
      </DialogContent>
    </Dialog>
  )
}
