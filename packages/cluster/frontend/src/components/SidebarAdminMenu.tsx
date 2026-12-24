import { useEffect, useId, useRef, useState } from 'react'
import {
  BookOpen, Gauge, Network, Plug, Server, Settings, Share2, Users, Waypoints,
} from 'lucide-react'
import { useLocale } from '@/i18n/LocaleProvider'
import type { MessageKey } from '@/i18n/messages'

interface SidebarAdminMenuProps {
  pathname: string
  updateAvailable: boolean
  /** #1081 — LAN machines waiting for an admin's approval. */
  pairingWaiting?: number
  onGo: (path: string) => void
}

interface Destination {
  labelKey: MessageKey
  path: string
  icon: typeof Server
  children?: boolean
  experimental?: boolean
}

const groups: { title: MessageKey; links: Destination[] }[] = [
  { title: 'navigation.org', links: [
    { labelKey: 'navigation.users', path: '/admin/users', icon: Users },
  ] },
  { title: 'navigation.infra', links: [
    { labelKey: 'navigation.machines', path: '/admin/machines', icon: Server },
    { labelKey: 'navigation.federation', path: '/admin/federation', icon: Network, children: true, experimental: true },
    { labelKey: 'navigation.topology', path: '/topology', icon: Share2, experimental: true },
  ] },
  { title: 'navigation.extensions', links: [
    { labelKey: 'navigation.skills', path: '/admin/skills', icon: BookOpen },
    { labelKey: 'navigation.mcpServers', path: '/admin/mcp-templates', icon: Plug },
  ] },
  { title: 'navigation.costs', links: [
    { labelKey: 'navigation.usage', path: '/admin/usage', icon: Waypoints, children: true },
    { labelKey: 'navigation.budgets', path: '/admin/budgets', icon: Gauge },
  ] },
]

export function isAdminDestination(path: string) {
  return groups.some(group => group.links.some(link => isCurrent(path, link)))
}

function isCurrent(path: string, link: Destination) {
  return path === link.path || (link.children && path.startsWith(link.path + '/'))
}

function ExperimentalNavBadge() {
  const { t } = useLocale()
  return (
    <span
      aria-hidden="true"
      title={t('navigation.experimentalFeature')}
      className="ml-auto shrink-0 rounded-[var(--radius-pill)] border border-[var(--color-border-subtle)] bg-[var(--color-brand-tint-bg)] px-1.5 py-[1px] text-badge font-semibold leading-4 text-[var(--color-brand-tint-text)]"
    >
      {t('navigation.experimental')}
    </span>
  )
}

export default function SidebarAdminMenu({ pathname, updateAvailable, pairingWaiting = 0, onGo }: SidebarAdminMenuProps) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector('button')?.focus()

    const onOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={pairingWaiting > 0 ? t('navigation.adminPairing') : updateAvailable ? t('navigation.adminUpdate') : t('navigation.adminSettings')}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={t('navigation.adminSettings')}
        onClick={() => setOpen(value => !value)}
        className="relative flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
      >
        <Settings className="h-4 w-4" />
        {(updateAvailable || pairingWaiting > 0) && (
          <span aria-hidden="true" className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full border border-[var(--color-surface-alt)] bg-[var(--color-brand)]" />
        )}
      </button>
      {open && (
        // Align past the Logout button (44px touch / 32px desktop) and 4px gap so the menu stays inside the sidebar.
        <div
          ref={menuRef}
          id={menuId}
          role="group"
          data-drawer-popup
          aria-label={t('navigation.adminNavigation')}
          className="absolute bottom-full -right-[calc(var(--control-icon-size)+0.25rem)] z-50 mb-1 max-h-[calc(100dvh-5rem)] w-60 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-alt)] p-2 shadow-deep"
        >
          <AdminDestinations pathname={pathname} updateAvailable={updateAvailable} pairingWaiting={pairingWaiting} onGo={path => {
            setOpen(false)
            onGo(path)
          }} />
        </div>
      )}
    </div>
  )
}

export function AdminDestinations({ pathname, updateAvailable, pairingWaiting = 0, onGo }: SidebarAdminMenuProps) {
  const { t } = useLocale()
  return (
    <div className="space-y-3">
      {groups.map(({ title, links }) => (
        <section key={title} aria-label={t(title)}>
          <h3 className="px-2 py-1 text-badge font-medium text-[var(--color-foreground-muted)]">{t(title)}</h3>
          {links.map(link => {
            const Icon = link.icon
            const active = isCurrent(pathname, link)
            return (
              <button
                key={link.path}
                type="button"
                aria-label={link.experimental ? `${t(link.labelKey)}, ${t('navigation.experimentalFeature')}` : undefined}
                aria-current={active ? 'page' : undefined}
                onClick={() => onGo(link.path)}
                className={`flex min-h-[var(--control-height)] w-full items-center rounded-[var(--radius-sm)] px-2 text-left text-caption font-medium transition-colors ${
                  active
                    ? 'bg-[var(--color-surface-selected)] font-semibold text-[var(--color-brand-text)]'
                    : 'text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-foreground)]'
                }`}
              >
                <Icon className="mr-2 h-4 w-4 shrink-0 text-[var(--color-foreground-subtle)]" />
                <span className="min-w-0 truncate">{t(link.labelKey)}</span>
                {link.path === '/admin/machines' && pairingWaiting > 0 && (
                  <span
                    className="ml-auto rounded-full bg-[var(--color-warning-soft)] px-2 py-0.5 text-badge font-semibold text-[var(--color-foreground)] tabular-nums"
                    title={t('navigation.pairingWaiting', { count: pairingWaiting })}
                  >
                    <span aria-hidden="true">{pairingWaiting}</span>
                    <span className="sr-only">{t('navigation.pairingWaiting', { count: pairingWaiting })}</span>
                  </span>
                )}
                {link.path === '/admin/machines' && updateAvailable && pairingWaiting === 0 && (
                  <span className="ml-auto rounded-full bg-[var(--color-brand-tint-bg)] px-2 py-0.5 text-badge font-semibold text-[var(--color-brand-tint-text)]" title={t('navigation.updateAvailable')}>
                    {t('navigation.update')}
                  </span>
                )}
                {link.experimental && <ExperimentalNavBadge />}
              </button>
            )
          })}
        </section>
      ))}
    </div>
  )
}
