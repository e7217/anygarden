import { useState, type ReactNode } from 'react'
import type { useAgents } from '@/hooks/useAgents'
import { HeaderLauncherDock } from './master-chat/LauncherDock'
import Sidebar from '@/components/Sidebar'
import SidebarExpandButton from '@/components/SidebarExpandButton'
import { Button } from '@/components/ui/button'
import { Menu } from 'lucide-react'
import { useLocale } from '@/i18n/LocaleProvider'

/**
 * PageShell — the shared application frame for full-page surfaces
 * (Admin Machines / Skills / MCP / LLM Gateway / Topology). It owns the
 * left rail (``Sidebar``), the mobile top bar, and the ``<main>`` column
 * so every page has the same rhythm (#435).
 *
 * Before this, each page hand-rolled
 * ``flex h-screen + Sidebar + SidebarExpandButton + main + mobile bar``,
 * which let the mobile-bar title size and content padding drift between
 * pages. Centralizing the shell here is the structural lever for the
 * "unify whitespace / layout" goal.
 *
 * The Room/Chat surface keeps its own bespoke shell (right rail, dvh
 * height, message input) and is a documented exception — see DESIGN.md
 * §5 "Layout Principles".
 */
interface PageShellProps {
  /** The room the route names, while a chat page is still resolving it. */
  selectedRoom?: string | null
  /** Mobile top-bar label. The bar is hidden ≥ md, where the rail is
   *  always visible and pages supply their own header/content. */
  title: string
  children: ReactNode
  /** When true (default) children are wrapped in a single
   *  ``flex-1 overflow-auto`` scroll region. Pages that own their inner
   *  layout — such as Topology's canvas — pass
   *  ``false`` and lay out the remaining space themselves. */
  scroll?: boolean
  /** Share the admin's existing directory and mutation state with the sidebar. */
  agentStore?: ReturnType<typeof useAgents>
  /** A workspace with its own tabs can reuse the mobile menu trigger. */
  navigation?: ReactNode
  stackNavigation?: boolean
  compactTitle?: boolean
  /** Keep the launcher away from interactive lists and resizable agent details. */
  dockLauncher?: boolean
}

export default function PageShell({
  selectedRoom = null,
  title,
  children,
  scroll = true,
  agentStore,
  navigation,
  stackNavigation,
  compactTitle,
  dockLauncher,
}: PageShellProps) {
  const { t } = useLocale()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const headerLayout = stackNavigation
    ? 'flex-wrap gap-y-0 md:h-[var(--agent-header-height)] md:flex-nowrap'
    : navigation
      ? 'h-[var(--agent-header-height)]'
      : 'h-14 md:hidden'
  const titleStyle = stackNavigation ? 'text-lead md:mr-3' : 'sr-only text-lead md:not-sr-only md:mr-5'

  return (
    <div className="flex h-dvh overflow-hidden bg-[var(--color-background)]">
      <Sidebar
        agentStore={agentStore}
        selectedRoom={selectedRoom}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />
      <SidebarExpandButton />
      <main className="workspace-ui flex min-w-0 flex-1 flex-col md:min-w-[var(--chat-min-w)] overflow-hidden bg-[var(--color-background)]">
        {/* Mobile top bar — hidden on desktop where the rail is pinned. */}
        <div
          className={`flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-3 md:px-5 ${headerLayout}`}
        >
          <Button
            className="md:hidden"
            variant="ghost"
            size="icon"
            onClick={() => setSidebarOpen(true)}
            aria-label={t('workspace.openSidebar')}
          >
            <Menu className="h-5 w-5" />
          </Button>
          {navigation ? (
            <>
              <h1 className={compactTitle ? 'sr-only' : titleStyle}>{title}</h1>
              {navigation}
            </>
          ) : (
            <span className="min-w-0 truncate text-caption font-semibold tracking-tight">{title}</span>
          )}
          <HeaderLauncherDock always={dockLauncher} />
        </div>
        {scroll ? <div className="flex-1 overflow-auto">{children}</div> : children}
      </main>
    </div>
  )
}
