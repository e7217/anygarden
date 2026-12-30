import type { CSSProperties, ReactNode, RefObject } from 'react'
import { History, Users, Workflow } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import PanelResizeHandle from '@/components/PanelResizeHandle'
import { DetailPanel } from '@/components/ui/detail-panel'
import { AGENT_MAP_PATH, AGENT_MEMBERS_PATH, AGENT_RUNS_PATH } from '@/hooks/useAgentWorkspace'
import type { useOverviewPanelLayout } from '@/hooks/useOverviewPanelLayout'
import { RIGHT_RAIL_WIDTH } from '@/hooks/useRightSidebarLayout'
import { useLocale } from '@/i18n/LocaleProvider'

export function WorkspaceTabs({
  admin,
  onMembers,
  focusAgent,
}: {
  admin: boolean
  onMembers?: () => void
  focusAgent?: string
}) {
  const { t } = useLocale()
  const { pathname, search, state } = useLocation()
  const items = [
    [AGENT_MAP_PATH, t('agentLinks.map'), Workflow],
    [AGENT_MEMBERS_PATH, t('agentLinks.members'), Users],
    [AGENT_RUNS_PATH, t('runs.title'), History],
  ] as const
  return (
    <nav aria-label={t('agentLinks.navLabel')} className="flex h-full min-w-0 items-stretch gap-1 overflow-x-auto sm:gap-5">
      {items.map(([path, label, Icon]) => {
        if (!admin && path === AGENT_RUNS_PATH) return null
        const current = pathname === path
        return (
          <Link
            key={path}
            to={current ? pathname + search : path}
            replace={current}
            state={current ? state : path === AGENT_RUNS_PATH ? { focusAgent } : null}
            aria-current={current ? 'page' : undefined}
            onClick={path === AGENT_MEMBERS_PATH ? onMembers : undefined}
            className="flex items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-1 text-caption font-medium text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)] aria-[current=page]:border-[var(--color-brand-text)] aria-[current=page]:font-semibold aria-[current=page]:text-[var(--color-brand-text)]"
          >
            <Icon aria-hidden size={16} className="hidden sm:block" />
            {label}
          </Link>
        )
      })}
    </nav>
  )
}

export const PANEL_ID = 'agent-links-panel'

export function DetailsPanel({
  label,
  layout,
  panelRef,
  inlineClose = false,
  onClose,
  children,
}: {
  label: string
  layout: ReturnType<typeof useOverviewPanelLayout>
  panelRef: RefObject<HTMLElement | null>
  inlineClose?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const { t } = useLocale()
  // Below lg the panel is a bottom sheet with a fixed height; folding and
  // the width apply to the desktop column only. The resize handle overhangs
  // the left border, so the scrolling happens on an inner box.
  return (
    <DetailPanel
      panelRef={panelRef}
      label={label}
      closeLabel={t('agentLinks.closeDetails')}
      onClose={onClose}
      inlineClose={inlineClose}
      id={PANEL_ID}
      data-collapsed={layout.collapsed || undefined}
      style={{ '--overview-panel-w': `${layout.width}px` } as CSSProperties}
      className={`z-20 max-h-[55%] border-l-0 border-t shadow-deep lg:max-h-none lg:w-[var(--overview-panel-w)] lg:max-w-[60%] lg:border-l lg:border-t-0 lg:shadow-none ${layout.collapsed ? 'lg:hidden' : ''}`}
      resizeHandle={
        <PanelResizeHandle
          panelRef={panelRef}
          controls={PANEL_ID}
          cssVar="--overview-panel-w"
          edge="left"
          bounds={RIGHT_RAIL_WIDTH}
          value={layout.width}
          onCommit={layout.setWidth}
          onReset={layout.resetWidth}
          label={t('agentLinks.resizePanel')}
          testId="agent-links-panel-resize-handle"
          showClassName="lg:block"
        />
      }
    >
      {children}
    </DetailPanel>
  )
}
