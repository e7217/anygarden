import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { FileText, FolderOpen, FolderPlus, History, LogOut, MoreHorizontal, OctagonX, Search, Settings, Trash2 } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleProvider'

/**
 * Overflow menu that groups the room's admin-scoped actions into a
 * single ``…`` trigger.
 *
 * The header used to display Sub-room / Edit / Invites / Agents /
 * Stop All as parallel inline buttons. That scaled poorly — on
 * admin rooms with every handler wired up, the control strip ran
 * into the participant count and the connected badge. Collapsing
 * the mutation actions here keeps the "room state" glance
 * information visible while still exposing every admin capability
 * behind one predictable entry point.
 *
 * Callers pass action handlers in; each one is only rendered when
 * its handler is provided, matching the previous "show when
 * permitted" semantics. Dangerous actions (``onStopAllAgents``)
 * are rendered in a distinct destructive row at the bottom with a
 * separator so destructive actions remain distinct.
 */

export interface RoomSettingsMenuProps {
  onCreateSubRoom?: () => void
  onEditRoom?: () => void
  /** Passed only while a folder is requested or connected here. */
  onManageWorkspaces?: () => void
  /** Phone fallback: the header has its own search button when it fits,
   *  so this entry shows only while that button is hidden. */
  onSearch?: () => void
  /** Files shared with every agent, and the ones the conversation made. */
  onShowFiles?: () => void
  /** Admins only: the run history filtered to this room. */
  onShowRuns?: () => void
  onStopAllAgents?: () => void
  /** ROOM-05 — leave the room yourself. Callers omit it when leaving is
   *  not possible; the caller confirms. */
  onLeaveRoom?: () => void
  onDeleteRoom?: () => void
  /** Called as the menu opens, to refresh what decides its entries. */
  onOpen?: () => void
}

export default function RoomSettingsMenu({
  onCreateSubRoom,
  onEditRoom,
  onManageWorkspaces,
  onSearch,
  onShowFiles,
  onShowRuns,
  onStopAllAgents,
  onLeaveRoom,
  onDeleteRoom,
  onOpen,
}: RoomSettingsMenuProps) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const safeActions = [
    onSearch && { label: t('chat.searchMessages'), icon: <Search className="h-4 w-4" />, onClick: onSearch, testId: 'room-menu-search', narrowOnly: true },
    onShowFiles && { label: t('chat.files'), icon: <FileText className="h-4 w-4" />, onClick: onShowFiles, testId: 'room-menu-files' },
    onShowRuns && { label: t('runs.title'), icon: <History className="h-4 w-4" />, onClick: onShowRuns, testId: 'room-menu-runs' },
    onCreateSubRoom && { label: t('chat.createSubRoom'), icon: <FolderPlus className="h-4 w-4" />, onClick: onCreateSubRoom, testId: 'room-menu-new-sub-room' },
    onEditRoom && { label: t('chat.editRoom'), icon: <Settings className="h-4 w-4" />, onClick: onEditRoom, testId: 'room-menu-edit' },
    onManageWorkspaces && { label: t('workspace.roomTitle'), icon: <FolderOpen className="h-4 w-4" />, onClick: onManageWorkspaces, testId: 'room-menu-workspaces' },
  ].filter(Boolean) as {
    label: string
    icon: ReactNode
    onClick: () => void
    testId: string
    narrowOnly?: boolean
  }[]

  // NOTE: hooks run BEFORE any conditional return so the call order
  // stays stable when a parent swings a handler prop in/out (e.g.
  // permissions resolve asynchronously and ``onStopAllAgents``
  // toggles from undefined → function between renders). Returning
  // null higher up would violate React's rules-of-hooks invariant.
  useEffect(() => {
    if (!open) return
    const onOutside = (e: Event) => {
      if (!rootRef.current) return
      if (!rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    // ``pointerdown`` covers both mouse and touch in one handler,
    // where ``mousedown`` alone missed iOS Safari taps and produced
    // a sticky open state on mobile.
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // No handlers at all → render nothing, mirroring the old
  // "button only appears when its callback exists" behavior.
  if (
    safeActions.length === 0 &&
    !onStopAllAgents &&
    !onLeaveRoom &&
    !onDeleteRoom
  )
    return null

  const handleSelect = (run: () => void) => {
    setOpen(false)
    run()
  }

  return (
    <div ref={rootRef} className="relative">
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon"
        onClick={() => {
          if (!open) onOpen?.()
          setOpen(!open)
        }}
        title={t('chat.roomSettings')}
        aria-label={t('chat.roomSettings')}
        // Paired with ``role="group"`` on the flyout — ``dialog``
        // is the honest haspopup value when we aren't implementing
        // full menu-role semantics.
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="room-header-settings-menu-trigger"
      >
        <MoreHorizontal className="h-4 w-4" />
      </Button>
      {open && (
        <div
          // ``role="group"`` instead of ``role="menu"``: ARIA
          // APG's menu role implies arrow-key navigation between
          // items, which we don't implement. The group role makes
          // no such promise — screen readers announce the labelled
          // group and the button children stay naturally Tab-able.
          role="group"
          aria-label={t('chat.roomSettings')}
          className="absolute right-0 top-full z-40 mt-1 w-64 max-w-[calc(100vw-2rem)] max-h-[70dvh] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-deep"
        >
          <ul className="py-1">
            {safeActions.map((a) => (
              <li key={a.testId} className={a.narrowOnly ? '@[30rem]/header:hidden' : undefined}>
                <button
                  type="button"
                  onClick={() => handleSelect(a.onClick)}
                  data-testid={a.testId}
                  className="flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-1.5 text-left text-caption text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                >
                  {a.icon}
                  <span>{a.label}</span>
                </button>
              </li>
            ))}
            {(onStopAllAgents || onLeaveRoom || onDeleteRoom) && safeActions.length > 0 && (
              <li
                aria-hidden="true"
                className="my-1 border-t border-[var(--color-border)]"
              />
            )}
            {onStopAllAgents && (
              <li>
                <button
                  type="button"
                  onClick={() => handleSelect(onStopAllAgents)}
                  data-testid="room-menu-stop-all"
                  // Destructive row — red text makes the consequence
                  // obvious. The divider above further separates it
                  // from the safe-action group so a stray click is
                  // less likely.
                  className="flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-1.5 text-left text-caption text-[var(--color-destructive)] hover:bg-[var(--color-destructive)]/10 cursor-pointer"
                >
                  <OctagonX className="h-4 w-4" />
                  <span>{t('chat.stopAllAgents')}</span>
                </button>
              </li>
            )}
            {onLeaveRoom && (
              <li>
                <button
                  type="button"
                  onClick={() => handleSelect(onLeaveRoom)}
                  data-testid="room-menu-leave"
                  className="flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-1.5 text-left text-caption text-[var(--color-destructive)] hover:bg-[var(--color-destructive)]/10 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>{t('chat.leaveRoom')}</span>
                </button>
              </li>
            )}
            {onDeleteRoom && (
              <li>
                <button
                  type="button"
                  onClick={() => handleSelect(onDeleteRoom)}
                  data-testid="room-menu-delete"
                  // Sits in the same destructive group as Stop All —
                  // shares red styling. Caller is expected to gate
                  // this prop on the same admin/owner check the
                  // server enforces, and to prompt for confirmation
                  // before actually firing the DELETE.
                  className="flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-1.5 text-left text-caption text-[var(--color-destructive)] hover:bg-[var(--color-destructive)]/10 cursor-pointer"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>{t('chat.deleteRoom')}</span>
                </button>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  )
}
