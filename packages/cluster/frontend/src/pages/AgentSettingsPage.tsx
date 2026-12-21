import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  Cpu,
  Database,
  Folder,
  Maximize2,
  Minimize2,
  X,
  Network,
  Settings2,
  ShieldCheck,
  Trash2,
  UserRound,
} from 'lucide-react'
import MachineBadge from '@/components/MachineBadge'
import PageShell from '@/components/PageShell'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import { useAgents, type Agent } from '@/hooks/useAgents'
import { useRooms } from '@/hooks/useRooms'
import { AGENT_MAP_PATH, AGENT_MEMBERS_PATH } from '@/hooks/useAgentWorkspace'
import { useLocale } from '@/i18n/LocaleProvider'
import { apiFetch } from '@/lib/api'
import { dropAgentDrafts, readDraft, readWorkDrafts } from '@/lib/agentDrafts'
import MasterDesignation from '@/components/agent-settings/MasterDesignation'
import OverviewPanel from '@/components/agent-settings/OverviewPanel'
import ModelConnectionPanel, { type ConnectionState } from '@/components/agent-settings/ModelConnectionPanel'
import ManifestPanel from '@/components/agent-settings/ManifestPanel'
import MemoryPanel from '@/components/agent-settings/MemoryPanel'
import ActivityPanel from '@/components/agent-settings/ActivityPanel'
import RecentTurnSummary from '@/components/agent-settings/RecentTurnSummary'
import GoalsPanel from '@/components/agent-settings/GoalsPanel'
import WorkspacePanel from '@/components/agent-settings/WorkspacePanel'

const sections = [
  ['overview', 'agentSetup.general', UserRound],
  ['runtime', 'agentSetup.environment', Cpu],
  ['permissions', 'agentSetup.permissions', ShieldCheck],
  ['workspace', 'agentSetup.workspace', Folder],
  ['memory', 'agentSetup.memory', Database],
  ['goals', 'admin.agentSettings.responsibilities', CalendarClock],
  ['manage', 'agentSetup.manage', Settings2],
] as const
type Section = (typeof sections)[number][0]
type Store = ReturnType<typeof useAgents>

async function loadCurrentAgent(id: string): Promise<Agent> {
  const response = await apiFetch(`/api/v1/agents/${encodeURIComponent(id)}`)
  if (!response.ok) throw new Error(response.statusText || String(response.status))
  return response.json()
}

// AdminRoute checks access before this module loads. Direct URLs fall back to Members.
export default function AgentSettingsPage({ modal = false }: { modal?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const opener = useRef<HTMLElement | null>(null)
  const { agentId } = useParams()
  const { t } = useLocale()
  const navigate = useNavigate()
  const { state } = useLocation()
  const from = state?.settingsFrom
  const back = () => (from ? navigate(-1) : navigate(AGENT_MEMBERS_PATH, { replace: true }))
  const label =
    !from || from === AGENT_MEMBERS_PATH
      ? t('agentLinks.members')
      : from === AGENT_MAP_PATH
        ? t('agentLinks.map')
        : from === '/admin/machines'
          ? t('admin.machines.title')
          : from.startsWith('/rooms/')
            ? t('agentSetup.chat')
            : t('agentSetup.back')
  const store = useAgents()
  // Recheck access and offline state when the administrator returns to this tab.
  const { fetchAgents } = store
  useEffect(() => {
    const refresh = () => void fetchAgents().catch(() => {})
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [fetchAgents])
  const agent = store.agents.find((item) => item.id === agentId)
  useEffect(() => {
    if (agentId && store.listStatus === 'ready' && !agent) dropAgentDrafts(agentId)
  }, [agentId, agent, store.listStatus])

  const header = (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-caption" data-testid="settings-header">
      {!modal && (
        <Button size="sm" variant="ghost" className="shrink-0 px-2" onClick={back} data-testid="settings-return">
          <ArrowLeft />
          {label}
        </Button>
      )}
      {agent && (
        <>
          {!modal && <span aria-hidden className="mx-1 h-4 border-l border-[var(--color-border)]" />}
          <EntityAvatar
            kind="agent"
            size="sm"
            id={agent.id}
            name={agent.name}
            avatarKind={agent.avatar_kind as AvatarKind | null}
            avatarValue={agent.avatar_value}
          />
          <strong className="truncate" title={agent.name}>
            {agent.name}
          </strong>
          <MachineBadge placement={agent.placement} online={agent.machine_online !== false} />
        </>
      )}
      <ChevronRight size={15} aria-hidden className="shrink-0 text-[var(--color-foreground-muted)]" />
      <span className="shrink-0">{t('agentLinks.settings')}</span>
    </div>
  )
  const content = agent ? (
    <AgentSettings key={agent.id} agent={agent} store={store} onDeleted={back} />
  ) : (
    <div role="status" className="m-auto space-y-3 px-4 text-center text-caption">
      <p>
        {store.listStatus === 'loading'
          ? t('common.loading')
          : store.listStatus === 'error'
            ? t('agentSetup.loadError')
            : t('agentSetup.missing')}
      </p>
      {store.listStatus !== 'loading' && (
        <Button variant="outline" onClick={() => void store.fetchAgents().catch(() => {})}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  )

  if (!modal) {
    return (
      <PageShell
        agentStore={store}
        scroll={false}
        compactTitle
        title={t('admin.agentSettings.title')}
        navigation={header}
      >
        {content}
      </PageShell>
    )
  }

  const resizeLabel = t(expanded ? 'agentSetup.restoreSize' : 'agentSetup.expand')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) back()
      }}
    >
      <DialogContent
        data-testid="agent-settings-dialog"
        data-expanded={expanded}
        showCloseButton={false}
        aria-describedby={undefined}
        className="workspace-ui settings-dialog flex flex-col gap-0 overflow-hidden p-0"
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={() => {
          if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (opener.current?.isConnected) opener.current.focus({ preventScroll: true })
        }}
        onKeyDown={(event) => {
          // The room and sidebar remain mounted behind the portal.
          if ((event.metaKey || event.ctrlKey) && ['b', 'k'].includes(event.key.toLowerCase())) {
            event.stopPropagation()
          }
        }}
        onEscapeKeyDown={(event) => {
          // The first Escape cancels the field edit (handled by OverviewPanel).
          if (
            event.isComposing ||
            (event.target instanceof Element &&
              event.target.matches('#agent-settings-name, #agent-settings-description'))
          ) {
            event.preventDefault()
          }
        }}
      >
        <DialogTitle className="sr-only">
          {t('admin.agentSettings.title')}
          {agent && ' · ' + agent.name}
        </DialogTitle>
        <header className="flex min-h-[var(--agent-header-height)] shrink-0 items-center gap-1 border-b border-[var(--color-border)] pr-2 pl-4">
          {header}
          <Button
            variant="ghost"
            size="icon"
            className="hidden lg:inline-flex"
            aria-label={resizeLabel}
            title={resizeLabel}
            data-testid="settings-expand"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={back}
            data-testid="settings-return"
          >
            <X />
          </Button>
        </header>
        {content}
      </DialogContent>
    </Dialog>
  )
}

export function AgentSettings({ agent, store, onDeleted }: { agent: Agent; store: Store; onDeleted: () => void }) {
  const { t } = useLocale()
  const { confirm } = useFeedback()
  const { fetchAgentDMs } = useRooms()
  const target = useLocation().state?.settingsTarget
  const [section, setSection] = useState<Section>(() =>
    target === 'runtime' || target === 'permissions' || target === 'workspace' ? target : 'overview',
  )
  const [dirty, setDirty] = useState(() => !!readDraft(agent.id))
  const [workDirty, setWorkDirty] = useState(() => !!readWorkDrafts(agent.id)?.size)
  const [showConnections, setShowConnections] = useState(false)
  const [connection, setConnection] = useState<ConnectionState | null>(null)
  const [request, setRequest] = useState<string | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const connected = agent.engine === 'codex-cli' || agent.engine === 'pi-cli'
  const current = sections.find(([id]) => id === section) ?? sections[0]
  const active = current[0]
  const identity = active === 'overview' || active === 'permissions' || active === 'runtime'
  // Mount on first visit, then keep forms alive through section switches.
  const [visited, setVisited] = useState<Set<Section>>(() => new Set([section]))
  function show(id: Section) {
    setError('')
    setVisited((previous) => new Set(previous).add(id))
    setSection(id)
    if (scroll.current) scroll.current.scrollTop = 0
  }

  async function remove() {
    if (
      busy ||
      !(await confirm({
        title: t('chat.deleteAgentTitle'),
        description: t('agentSetup.deleteHint', { name: agent.name }),
        confirmLabel: t('admin.agentSettings.deleteAgent'),
        destructive: true,
      }))
    )
      return
    setError('')
    setBusy(true)
    try {
      await store.deleteAgent(agent.id)
      void fetchAgentDMs()
      if (mounted.current) onDeleted()
    } catch {
      setError(t('agentSetup.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }
  async function toggleContext() {
    setBusy(true)
    setError('')
    try {
      await store.updateAgent(agent.id, {
        context_window_opt_out: !agent.context_window_opt_out,
        context_window_opt_out_set: true,
      })
    } catch {
      setError(t('agentSetup.failed'))
    } finally {
      setBusy(false)
    }
  }
  const panels = {
    workspace: (
      <>
        <ManifestPanel
          onWorkDirtyChange={setWorkDirty}
          agent={agent}
          fetchAgentFiles={store.fetchAgentFiles}
          updateAgent={store.updateAgent}
          upsertAgentFile={store.upsertAgentFile}
          deleteAgentFile={store.deleteAgentFile}
          fetchAttachedSkills={store.fetchAttachedSkills}
          fetchSkillPreview={store.fetchSkillPreview}
          fetchInstructionRevisions={store.fetchInstructionRevisions}
          restoreInstructionRevision={store.restoreInstructionRevision}
          loadCurrentAgent={loadCurrentAgent}
          onDirtyChange={setDirty}
        />
        <details
          className="mt-4 px-4 pb-8"
          onToggle={(event) => {
            if (event.currentTarget.open) setShowConnections(true)
          }}
        >
          <summary className="cursor-pointer py-3 text-caption font-medium">
            {t('agentSetup.externalWorkspaces')}
          </summary>
          {showConnections && <WorkspacePanel agentId={agent.id} />}
        </details>
      </>
    ),
    // The memory editor resets its draft on deactivation. Mount once when first visited.
    memory: <MemoryPanel agentId={agent.id} active />,
    goals: <GoalsPanel agentId={agent.id} agentName={agent.name} />,
  } as const
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row" data-testid="agent-settings-page">
      <nav
        aria-label={t('agentSetup.settingsNavigation')}
        className="shrink-0 border-b border-[var(--color-border)] bg-[var(--color-surface-alt)] p-3 lg:w-50 lg:overflow-y-auto lg:border-r lg:border-b-0 lg:py-4"
      >
        <Select
          aria-label={t('agentSetup.settingsNavigation')}
          className="lg:hidden"
          value={active}
          onChange={(e) => show(e.target.value as Section)}
        >
          {sections.map(([id, key]) => (
            <option key={id} value={id}>
              {t(key)}
              {id === 'workspace' && (dirty || workDirty) ? ' •' : ''}
            </option>
          ))}
        </Select>
        <div className="hidden space-y-0.5 lg:block">
          {sections.map(([id, key, Icon]) => (
            <div key={id} className={id === 'manage' || id === 'workspace' ? 'mt-4' : ''}>
              <Button
                size="sm"
                variant="ghost"
                aria-current={id === active ? 'page' : undefined}
                onClick={() => show(id)}
                data-testid={`agent-settings-tab-${id}`}
                className="h-auto min-h-[var(--control-height)] w-full justify-start gap-2 whitespace-normal px-3 text-left aria-[current=page]:bg-[var(--color-brand-tint-bg)] aria-[current=page]:font-semibold aria-[current=page]:text-[var(--color-brand-tint-text)]"
              >
                <Icon />
                {t(key)}
                {id === 'workspace' && (dirty || workDirty) && (
                  <span aria-label={t('agentSetup.draft')} className="ml-auto text-[var(--color-brand-text)]">
                    •
                  </span>
                )}
              </Button>
            </div>
          ))}
        </div>
      </nav>
      <div ref={scroll} className="min-w-0 flex-1 overflow-y-auto overscroll-contain [container-type:size]">
        <section
          className={active === 'workspace' ? 'min-w-0' : 'mx-auto max-w-4xl p-4 sm:px-8 sm:py-5'}
          aria-labelledby="section-title"
        >
          <div
            className={active === 'workspace' ? 'sr-only' : 'max-lg:sr-only lg:mb-4 lg:flex lg:items-center lg:justify-between lg:gap-2'}
          >
            <h2 id="section-title" className="text-lead" aria-live="polite">
              {t(current[1])}
            </h2>
            {(active === 'overview' || active === 'permissions') && (
              <span className="flex items-center gap-1.5 text-badge text-[var(--color-foreground-muted)]">
                <Check size={14} />
                {t('agentSetup.auto')}
              </span>
            )}
            {active === 'workspace' && (dirty || workDirty) && (
              <span role="status" className="text-caption text-[var(--color-brand-text)]">
                {t('agentSetup.draft')}
              </span>
            )}
          </div>
          <div hidden={!identity} className="@container">
            <OverviewPanel
              agent={agent}
              section={identity ? active : 'overview'}
              updateAgent={store.updateAgent}
              fetchEngineCatalog={visited.has('runtime') ? store.fetchEngineCatalog : undefined}
              availableEngines={store.availableEngines.map((e) => e.engine)}
              changeAgentEngine={store.changeAgentEngine}
              changeAgentMachine={store.changeAgentMachine}
              startAgent={store.startAgent}
              connectionState={connection}
              modelControls={connected && visited.has('runtime') && (
                <ModelConnectionPanel
                  agent={agent}
                  updateAgent={store.updateAgent}
                  fetchEngineCatalog={store.fetchEngineCatalog}
                  onConnectionChange={setConnection}
                />
              )}
              recentTurn={
                <RecentTurnSummary
                  agentId={agent.id}
                  active={active === 'runtime' && !request}
                  onShowTurn={setRequest}
                />
              }
            />
            {visited.has('permissions') && (
              <div hidden={active !== 'permissions'}>
                <div className="settings-field mt-4">
                  <span className="font-medium text-[var(--color-foreground-muted)]">{t('agentSetup.chat')}</span>
                  <label className="flex min-h-[var(--control-sm-height)] cursor-pointer items-center gap-3 text-caption">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={!!agent.context_window_opt_out}
                      onChange={() => void toggleContext()}
                      data-testid="agent-settings-context-window-opt-out"
                      className="size-4 accent-[var(--color-brand)]"
                    />
                    {t('admin.agentSettings.contextOptOut')}
                  </label>
                </div>
                <h3 className="settings-heading">{t('masterChat.designation.label')}</h3>
                <dl className="settings-options">
                  <MasterDesignation agent={agent} updateAgent={store.updateAgent} />
                </dl>
              </div>
            )}
            {active === 'overview' && (
              <Button variant="link" size="sm" className="mt-4 px-0" asChild>
                <Link to={AGENT_MAP_PATH} state={{ focusAgent: agent.id }}>
                  <Network />{t('agentSetup.viewLinks')}<ChevronRight />
                </Link>
              </Button>
            )}
          </div>
          {request && (
            <Dialog open onOpenChange={open => { if (!open) setRequest(null) }}>
              <DialogContent className="workspace-ui sm:max-w-2xl" aria-describedby={undefined}>
                <DialogTitle className="pr-10 [overflow-wrap:anywhere]">{agent.name} · {t('agentSetup.events')}</DialogTitle>
                <ActivityPanel agentId={agent.id} active focusRequestId={request} />
              </DialogContent>
            </Dialog>
          )}
          {(Object.keys(panels) as (keyof typeof panels)[]).map(
            (id) =>
              visited.has(id) && (
                <div key={id} hidden={active !== id} data-testid={`agent-settings-section-${id}`}>
                  {panels[id]}
                </div>
              ),
          )}
          {active === 'manage' && (
            <div className="settings-option flex-wrap gap-3">
              <p className="min-w-0 flex-1 basis-64 text-caption break-words">{t('agentSetup.deleteHint', { name: agent.name })}</p>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => void remove()}
                data-testid="agent-settings-delete"
              >
                <Trash2 />
                {t('admin.agentSettings.deleteAgent')}
              </Button>
            </div>
          )}
          {error && (
            <p role="alert" className="mt-3 text-caption text-[var(--color-danger)]">
              {error}
            </p>
          )}
        </section>
      </div>
    </div>
  )
}
