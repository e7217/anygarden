import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  Activity,
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  Cpu,
  Database,
  Folder,
  ListChecks,
  Network,
  Settings2,
  ShieldCheck,
  Trash2,
  UserRound,
} from 'lucide-react'
import MachineBadge from '@/components/MachineBadge'
import PageShell from '@/components/PageShell'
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
import OverviewPanel from '@/components/agent-settings/OverviewPanel'
import ModelConnectionPanel, { type ConnectionState } from '@/components/agent-settings/ModelConnectionPanel'
import ManifestPanel from '@/components/agent-settings/ManifestPanel'
import AgentLinksPanel from '@/components/agent-settings/AgentLinksPanel'
import MemoryPanel from '@/components/agent-settings/MemoryPanel'
import ActivityPanel from '@/components/agent-settings/ActivityPanel'
import RecentTurnSummary from '@/components/agent-settings/RecentTurnSummary'
import TasksPanel from '@/components/agent-settings/TasksPanel'
import GoalsPanel from '@/components/agent-settings/GoalsPanel'
import WorkspacePanel from '@/components/agent-settings/WorkspacePanel'

const sections = [
  ['overview', 'agentSetup.general', UserRound],
  ['model-connection', 'admin.agentSettings.modelConnection', Cpu],
  ['permissions', 'agentSetup.permissions', ShieldCheck],
  ['links', 'agentSetup.peers', Network],
  ['workspace', 'agentSetup.workspace', Folder],
  ['memory', 'agentMemory.title', Database],
  ['goals', 'admin.agentSettings.responsibilities', CalendarClock],
  ['tasks', 'admin.agentSettings.tasks', ListChecks],
  ['activity', 'admin.agentSettings.activity', Activity],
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
export default function AgentSettingsPage() {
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

  return (
    <PageShell
      agentStore={store}
      scroll={false}
      compactTitle
      title={t('admin.agentSettings.title')}
      navigation={
        <div className="flex min-w-0 items-center gap-2 text-caption" data-testid="settings-header">
          <Button size="sm" variant="ghost" className="shrink-0 px-2" onClick={back} data-testid="settings-return">
            <ArrowLeft />
            {label}
          </Button>
          {agent && (
            <>
              <span aria-hidden className="mx-1 h-4 border-l border-[var(--color-border)]" />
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
      }
    >
      {agent ? (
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
      )}
    </PageShell>
  )
}

export function AgentSettings({ agent, store, onDeleted }: { agent: Agent; store: Store; onDeleted: () => void }) {
  const { t } = useLocale()
  const { confirm } = useFeedback()
  const { fetchAgentDMs } = useRooms()
  const [section, setSection] = useState<Section>('overview')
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
  const items = sections.filter(([id]) => id !== 'model-connection' || connected)
  const current = items.find(([id]) => id === section) ?? sections[0]
  const active = current[0]
  const identity = active === 'overview' || active === 'permissions'
  // Mount on first visit, then keep forms alive through section switches.
  const [visited, setVisited] = useState<Set<Section>>(() => new Set())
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
    links: <AgentLinksPanel agentId={agent.id} agentName={agent.name} />,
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
    tasks: <TasksPanel agentId={agent.id} />,
    activity: <ActivityPanel agentId={agent.id} active={active === 'activity'} focusRequestId={request} />,
  } as const
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row" data-testid="agent-settings-page">
      <nav
        aria-label={t('agentSetup.settingsNavigation')}
        className="shrink-0 border-b border-[var(--color-border)] p-3 lg:w-54 lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-4 lg:py-6"
      >
        <Select
          aria-label={t('agentSetup.settingsNavigation')}
          className="lg:hidden"
          value={active}
          onChange={(e) => show(e.target.value as Section)}
        >
          {items.map(([id, key]) => (
            <option key={id} value={id}>
              {t(key)}
              {id === 'workspace' && (dirty || workDirty) ? ' •' : ''}
            </option>
          ))}
        </Select>
        <div className="hidden space-y-0.5 lg:block">
          {items.map(([id, key, Icon]) => (
            <div key={id} className={id === 'manage' ? 'mt-4 border-t border-[var(--color-border)] pt-3' : ''}>
              <Button
                size="sm"
                variant="ghost"
                aria-current={id === active ? 'page' : undefined}
                onClick={() => show(id)}
                data-testid={`agent-settings-tab-${id}`}
                className="h-auto min-h-[var(--control-height)] w-full justify-start gap-3 whitespace-normal px-3 text-left aria-[current=page]:bg-[var(--color-brand-tint-bg)] aria-[current=page]:font-semibold aria-[current=page]:text-[var(--color-brand-tint-text)]"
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
      <div ref={scroll} className="min-w-0 flex-1 overflow-y-auto">
        <section
          className={active === 'workspace' ? 'min-w-0' : 'mx-auto max-w-4xl px-4 pt-6 pb-28 sm:px-8 lg:px-12 lg:pt-10'}
          aria-labelledby="section-title"
        >
          <div
            className={active === 'workspace' ? 'sr-only' : 'mb-5 flex flex-wrap items-center justify-between gap-2'}
          >
            <h2 id="section-title" className="text-lead" aria-live="polite">
              {t(current[1])}
            </h2>
            {identity && (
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
          <div hidden={!identity}>
            <OverviewPanel
              agent={agent}
              section={active === 'permissions' ? 'permissions' : 'overview'}
              updateAgent={store.updateAgent}
              fetchEngineCatalog={store.fetchEngineCatalog}
              availableEngines={store.availableEngines.map((e) => e.engine)}
              changeAgentEngine={store.changeAgentEngine}
              changeAgentMachine={store.changeAgentMachine}
              startAgent={store.startAgent}
              connectionState={connection}
              recentTurn={
                <RecentTurnSummary
                  agentId={agent.id}
                  active={active === 'overview'}
                  onShowTurn={(id) => {
                    setRequest(id)
                    show('activity')
                  }}
                />
              }
            />
            {active === 'permissions' && (
              <div className="agent-setting-row flex items-center border-b border-[var(--color-border)]">
                <label className="flex cursor-pointer items-center gap-2 text-caption">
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
            )}
          </div>
          {connected && (
            <div hidden={active !== 'model-connection'}>
              <ModelConnectionPanel
                agent={agent}
                updateAgent={store.updateAgent}
                fetchEngineCatalog={store.fetchEngineCatalog}
                onConnectionChange={setConnection}
              />
            </div>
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
            <div className="space-y-4 border-t border-[var(--color-border)] pt-5">
              <p className="text-caption break-words">{t('agentSetup.deleteHint', { name: agent.name })}</p>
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
