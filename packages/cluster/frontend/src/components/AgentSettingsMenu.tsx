import { useRef, useState } from 'react'
import SidebarMenuPopover from '@/components/SidebarMenuPopover'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'
import {
  Check,
  EyeOff,
  MoreHorizontal,
  Settings,
} from 'lucide-react'

/** Settings and context sharing are available from an agent row.
 * Destructive actions live only on the agent's management page. */
export interface AgentSettingsMenuProps {
  onOpenSettings?: () => void
  /** #148 Part 2 — current value of the opt-out flag. Paired with
   *  ``onToggleContextWindowOptOut``: the menu renders a check-mark
   *  toggle row when both are provided. */
  contextWindowOptOut?: boolean
  onToggleContextWindowOptOut?: () => void | Promise<void>
  /** Sidebar rows use a 44px touch target on phones and a compact
   *  32px trigger beside the new-conversation button on desktop. */
  compact?: boolean
}

export default function AgentSettingsMenu({
  onOpenSettings,
  contextWindowOptOut,
  onToggleContextWindowOptOut,
  compact = false,
}: AgentSettingsMenuProps) {
  const { t } = useLocale()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)



  const showContextToggle =
    typeof contextWindowOptOut === 'boolean' &&
    typeof onToggleContextWindowOptOut === 'function'

  if (!onOpenSettings && !showContextToggle) return null

  const handleSelect = (run: () => void | Promise<void>) => {
    setOpen(false)
    void run()
  }

  return (
    <div ref={rootRef} className="relative">
      {compact ? (
        <button
          type="button"
          onClick={() => setOpen(v => !v)}
          title={t('admin.agentSettings.title')}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t('admin.agentSettings.title')}
          className="flex h-[var(--control-icon-size)] w-[var(--control-icon-size)] items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-selected)] hover:text-[var(--color-foreground)] aria-expanded:bg-[var(--color-surface-selected)] aria-expanded:text-[var(--color-foreground)]"
          data-testid="agent-settings-menu-trigger"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      ) : (
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setOpen(v => !v)}
          title={t('admin.agentSettings.title')}
          aria-label={t('admin.agentSettings.title')}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid="agent-settings-menu-trigger"
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      )}
      {open && (
        <SidebarMenuPopover
          anchorRef={rootRef}
          label={t('admin.agentSettings.title')}
          onClose={() => setOpen(false)}
        >
          <ul className="py-1">
            {onOpenSettings && (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    rootRef.current?.querySelector('button')?.focus({ preventScroll: true })
                    handleSelect(onOpenSettings)
                  }}
                  data-testid="agent-menu-settings"
                  className="flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-2 text-left text-caption text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                >
                  <Settings className="h-4 w-4" />
                  <span>{t('admin.agentSettings.settingsAction')}</span>
                </button>
              </li>
            )}
            {showContextToggle && (
              <>
                {onOpenSettings && (
                  <li
                    aria-hidden="true"
                    className="my-1 border-t border-[var(--color-border)]"
                  />
                )}
                <li>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={contextWindowOptOut}
                    onClick={() =>
                      handleSelect(onToggleContextWindowOptOut!)
                    }
                    data-testid="agent-menu-context-window-opt-out"
                    className="flex min-h-[var(--control-height)] w-full items-center gap-2 px-3 py-2 text-left text-caption text-[var(--color-foreground)] hover:bg-[var(--color-surface-hover)] cursor-pointer"
                  >
                    <EyeOff className="h-4 w-4" />
                    <span className="flex-1">{t('admin.agentSettings.contextOptOut')}</span>
                    {contextWindowOptOut ? (
                      <Check
                        className="h-4 w-4 text-[var(--color-brand-text)]"
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                </li>
              </>
            )}
          </ul>
        </SidebarMenuPopover>
      )}
    </div>
  )
}
