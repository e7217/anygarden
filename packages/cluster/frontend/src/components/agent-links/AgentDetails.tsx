import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Folder, Hash, Network, Plus, Settings2, X } from 'lucide-react'
import type { SettingsTarget } from '@/lib/agentActions'
import { AgentOperations } from './AgentOperations'
import { Button } from '@/components/ui/button'
import { AGENT_MAP_PATH } from '@/hooks/useAgentWorkspace'
import { useAgentConversations } from '@/hooks/useAgentConversations'
import { useRooms } from '@/hooks/useRooms'
import { useLocale } from '@/i18n/LocaleProvider'
import { reachableFrom, type AgentLink } from '@/lib/agentLinks'
import { Avatar, Engine, machine, MemberStatus, type Member } from './AgentMembers'
import AgentConversationsPanel from './AgentConversationsPanel'
import { LatestRun, type RecentRunResource } from './RecentRuns'

function ProjectRooms({ agentId, userId }: { agentId: string; userId: string }) {
  const { t } = useLocale()
  const { rooms, loading, errorStatus, refresh } = useAgentConversations(agentId, userId, 'project')
  const { rooms: byProject, projects } = useRooms()
  const visible = new Set(
    Object.values(byProject)
      .flat()
      .map((room) => room.id),
  )
  const joined = rooms.filter((room) => !room.is_dm && visible.has(room.id))
  return (
    <section className="space-y-2">
      <h3 className="text-caption font-semibold">{t('agentLinks.rooms')}</h3>
      {loading ? (
        <p role="status">{t('common.loading')}</p>
      ) : errorStatus !== null ? (
        <div role="alert">
          {t('agentLinks.roomsFailed')}{' '}
          <Button variant="link" onClick={() => void refresh()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : joined.length === 0 ? (
        <p className="text-caption text-[var(--color-foreground-muted)]">{t('agentLinks.noRooms')}</p>
      ) : (
        joined.map((room) => (
          <Link
            key={room.id}
            to={'/rooms/' + room.id}
            className="flex min-h-[var(--control-height)] items-center gap-2 text-caption text-[var(--color-link)] hover:underline"
          >
            <Hash size={15} className="shrink-0" aria-hidden />
            <span className="[overflow-wrap:anywhere]">
              {projects.find((p) => p.id === room.project_id)?.name} / {room.name}
            </span>
          </Link>
        ))
      )}
    </section>
  )
}

interface DetailsProps {
  member: Member
  directory: Member[]
  user: { id: string; is_admin: boolean }
  links: AgentLink[]
  runs: RecentRunResource
  mobileActivity?: ReactNode
  retryAdmin?: () => void
  members: boolean
  onSettings: (target?: SettingsTarget) => void
  onAdd: () => void
  onOpenAgent: (id: string) => void
  onDeleteLink: (link: AgentLink) => void
}

export default function AgentDetails({
  member, directory, user, links, runs, members, mobileActivity, retryAdmin, onSettings, onAdd, onOpenAgent, onDeleteLink,
}: DetailsProps) {
  const { t, formatNumber } = useLocale()
  const { agent, admin, activity } = member
  const permission = {
    restricted: 'admin.overview.permissionRestricted',
    standard: 'admin.overview.permissionStandard',
    trusted: 'admin.overview.permissionTrusted',
  } as const
  const byId = new Map(directory.map(row => [row.agent.id, row]))
  const outgoing = links.filter(link => link.from_agent_id === agent.id)
  const incoming = links.filter(link => link.to_agent_id === agent.id)
  const destinations = new Set(outgoing.map(link => link.to_agent_id))
  const canAdd = directory.some(row => row.agent.id !== agent.id && !destinations.has(row.agent.id))
  const reachable = members ? 0 : reachableFrom(agent.id, links).agents.size - 1

  function shortcut(target: SettingsTarget, label: string, value: ReactNode) {
    return (
      <button
        type="button"
        onClick={() => onSettings(target)}
        className="flex min-h-[var(--control-sm-height)] w-full items-center gap-2 rounded-[var(--radius-sm)] text-left hover:bg-[var(--color-surface-hover)] focus-visible:outline-offset-2"
      >
        <span className="shrink-0 text-[var(--color-foreground-muted)]">{label}</span>
        <span className="min-w-0 flex-1 text-right">{value}</span>
        <ChevronRight size={14} aria-hidden className="shrink-0 text-[var(--color-foreground-muted)]" />
      </button>
    )
  }

  function connections(group: AgentLink[], direction: 'incoming' | 'outgoing') {
    const asks = direction === 'outgoing'
    return (
      <section>
        <div className="flex items-center gap-2">
          <h3 className="flex-1 text-caption font-semibold">
            {t(`agentLinks.${direction}`)} <span className="ml-1 text-badge text-[var(--color-foreground-muted)]">{formatNumber(group.length)}</span>
          </h3>
          {asks && canAdd && (
            <Button variant="ghost" size="icon" aria-label={t('agentLinks.addLink')} title={t('agentLinks.addLink')} onClick={onAdd}>
              <Plus />
            </Button>
          )}
        </div>
        {group.length === 0 ? (
          <p className="mt-1 text-[var(--color-foreground-muted)]">{t('agentLinks.none')}</p>
        ) : (
          <ul className="mt-1">
            {group.map(link => {
              const other = byId.get(asks ? link.to_agent_id : link.from_agent_id)
              if (!other) return null
              const { id, name } = other.agent
              const removeLabel = asks
                ? t('agentLinks.deleteNamed', { to: name })
                : t('agentLinks.deleteIncoming', { from: name })
              return (
                <li key={link.id} className="flex items-center">
                  <button
                    type="button"
                    aria-label={name}
                    aria-describedby={`link-status-${link.id}`}
                    onClick={() => onOpenAgent(id)}
                    className="flex min-h-[var(--agent-connection-height)] min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-sm)] text-left hover:bg-[var(--color-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
                  >
                    <Avatar member={other} />
                    <span className="min-w-0 flex-1 py-1 font-medium [overflow-wrap:anywhere]">{name}</span>
                    <span id={`link-status-${link.id}`} className="shrink-0"><MemberStatus state={other.activity.state} /></span>
                    <ChevronRight size={14} className="shrink-0 text-[var(--color-foreground-muted)]" aria-hidden />
                  </button>
                  <Button variant="ghost" size="icon" className="text-[var(--color-foreground-muted)] hover:text-[var(--color-danger)]" onClick={() => onDeleteLink(link)} aria-label={removeLabel} title={removeLabel}>
                    <X />
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    )
  }

  return (
    <div data-testid="agent-reach-details" className="text-caption [overflow-wrap:anywhere] [&>section]:py-[var(--agent-rail-inset-y)]">
      <div className="mb-1 border-b pb-4">
        <div className="flex items-center gap-3">
          <Avatar member={member} large />
          <div className="min-w-0">
            <h2 className="text-lead">{agent.name}</h2>
            <MemberStatus state={activity.state} />
          </div>
        </div>
        {agent.description && <p className="mt-2 text-[var(--color-foreground-muted)]">{agent.description}</p>}
        <AgentConversationsPanel
          agentId={agent.id}
          user={user}
          settings={user.is_admin && (
            <Button id="member-detail-settings" className="px-3" variant="outline" onClick={() => onSettings()}>
              <Settings2 />{t('agentLinks.settings')}
            </Button>
          )}
        />
        {user.is_admin && (
          <div className="mt-2 flex items-center gap-1">
            <AgentOperations id={agent.id} name={agent.name} view="tasks" />
            <AgentOperations id={agent.id} name={agent.name} view="activity" />
          </div>
        )}
      </div>
      {mobileActivity && <div className="agent-rail-activity grid gap-1 py-2 lg:hidden empty:hidden">{mobileActivity}</div>}
      {user.is_admin && <LatestRun agentId={agent.id} runs={runs} />}
      <section>
        <h3 className="mb-1 text-caption font-semibold">{t('agentSetup.environment')}</h3>
        {user.is_admin && admin ? (
          <>
            {shortcut('runtime', t('admin.machines.engine'), <Engine engine={agent.engine} />)}
            {shortcut('runtime', t('admin.machines.model'), admin.model || '—')}
            {shortcut('runtime', t('admin.overview.machine'), machine(admin) || '—')}
            {shortcut('permissions', t('admin.overview.permission'), t(admin.permission_level ? permission[admin.permission_level] : 'admin.overview.permissionDefault'))}
          </>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--color-foreground-muted)]">{t('admin.machines.engine')}</span>
            <Engine engine={agent.engine} />
          </div>
        )}
        {user.is_admin && (
          <Button size="sm" className="mt-1 w-full justify-start px-0" variant="ghost" onClick={() => onSettings('workspace')}>
            <Folder />{t('agentSetup.workspace')}<ChevronRight className="ml-auto text-[var(--color-foreground-muted)]" />
          </Button>
        )}
        {retryAdmin && (
          <p role="alert" className="mt-2">
            {t('agentLinks.adminFailed')}
            <Button variant="link" size="sm" onClick={retryAdmin}>{t('common.retry')}</Button>
          </p>
        )}
      </section>
      {connections(outgoing, 'outgoing')}
      {connections(incoming, 'incoming')}
      <section className="flex items-center gap-2 text-badge text-[var(--color-foreground-muted)]">
        {members ? (
          <Button variant="link" className="px-0" asChild>
            <Link to={AGENT_MAP_PATH}><Network />{t('agentLinks.openAgentMap')}</Link>
          </Button>
        ) : (
          <>
            <Network size={16} aria-hidden className="shrink-0" />
            {reachable === 0 ? t('agentLinks.reachNone', { name: agent.name }) : t('agentLinks.reachSummary', { count: formatNumber(reachable) })}
          </>
        )}
      </section>
      <ProjectRooms agentId={agent.id} userId={user.id} />
    </div>
  )
}
