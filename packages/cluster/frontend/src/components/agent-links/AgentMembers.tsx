import { useLayoutEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { AudioLines, CheckCircle2, ChevronRight, Hash, Network, Search, Settings2, WifiOff, X } from 'lucide-react'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import { EngineGlyph } from '@/components/EngineGlyph'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useLocale } from '@/i18n/LocaleProvider'
import { AGENT_MAP_PATH, emptyFilters, type MemberFilters } from '@/hooks/useAgentWorkspace'
import { useAgentConversations } from '@/hooks/useAgentConversations'
import { useRooms } from '@/hooks/useRooms'
import type { Agent } from '@/hooks/useAgents'
import type { AgentActivity, LinkAgent } from '@/lib/agentLinks'
import { RunHistoryLink } from './RecentRuns'
import AgentConversationsPanel from './AgentConversationsPanel'

export interface Member {
  agent: LinkAgent
  activity: AgentActivity
  admin?: Agent
}

function machine(agent?: Agent) {
  return agent?.placement?.machine_name || agent?.placement?.machine_hostname || agent?.placed_on_machine_id
}
function engineName(id: string) {
  const labels: Record<string, string> = {
    'codex-cli': 'Codex CLI',
    codex: 'Codex',
    'claude-code': 'Claude Code',
    'gemini-cli': 'Gemini CLI',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
  }
  return labels[id] ?? id
}

export function matchesMember({ agent, activity, admin }: Member, filters: MemberFilters) {
  const query = filters.query.trim().toLowerCase()
  return (
    (!filters.engine || filters.engine === agent.engine) &&
    (!filters.status || filters.status === activity.state) &&
    (!query ||
      [agent.name, admin?.model, machine(admin), admin?.placement?.machine_hostname].some((value) =>
        value?.toLowerCase().includes(query),
      ))
  )
}

function MemberStatus({ state }: { state: AgentActivity['state'] }) {
  const { t } = useLocale()
  const Icon = { busy: AudioLines, idle: CheckCircle2, unavailable: WifiOff }[state]
  return (
    <span className="inline-flex items-center gap-1.5 text-badge font-medium text-[var(--color-foreground-muted)]">
      <Icon
        aria-hidden
        size={15}
        className={
          state === 'idle'
            ? 'text-[var(--color-success)]'
            : state === 'busy'
              ? 'text-[var(--color-brand-text)]'
              : undefined
        }
      />
      {t(`agentLinks.state.${state}`)}
    </span>
  )
}

function Avatar({ member: { agent, admin }, large = false }: { member: Member; large?: boolean }) {
  return (
    <EntityAvatar
      kind="agent"
      id={agent.id}
      name={agent.name}
      size={large ? 'lg' : 'md'}
      avatarKind={admin?.avatar_kind as AvatarKind | null}
      avatarValue={admin?.avatar_value}
    />
  )
}

function Engine({ engine }: { engine?: string | null }) {
  const { t } = useLocale()
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <EngineGlyph engine={engine ?? undefined} />
      <span className="truncate">{engine ? engineName(engine) : t('agentLinks.unknownEngine')}</span>
    </span>
  )
}

interface DirectoryProps {
  rows: Member[]
  engines: string[]
  selectedId?: string
  filters: MemberFilters
  onFilter: (filters: MemberFilters) => void
  onSelect: (id: string | null) => void
  onSettings: (id: string) => void
  view: { current: { scroll: number; focus?: 'row' | 'detail' } }
  isAdmin: boolean
  retryAdmin?: () => void
}

export function AgentMembers({
  rows,
  engines,
  selectedId,
  filters,
  onFilter,
  onSelect,
  onSettings,
  view,
  isAdmin,
  retryAdmin,
}: DirectoryProps) {
  const { t } = useLocale()
  const scroll = useRef<HTMLDivElement>(null)
  const selected = useRef<HTMLButtonElement>(null)
  const initial = useRef(true)
  useLayoutEffect(() => {
    const el = scroll.current!
    el.scrollTop = view.current.scroll
    return () => {
      view.current.scroll = el.scrollTop
    }
  }, [view])
  useLayoutEffect(() => {
    if (!initial.current || view.current.scroll === 0) selected.current?.scrollIntoView?.({ block: 'nearest' })
    initial.current = false
  }, [selectedId, view])
  useLayoutEffect(() => {
    if (!view.current.focus || !selectedId) return
    const button = view.current.focus === 'detail'
      ? document.getElementById('member-detail-settings')
      : document.getElementById(`member-settings-${selectedId}`)
    if (!button) return
    view.current.focus = undefined
    if (scroll.current) scroll.current.scrollTop = view.current.scroll
    button.focus({ preventScroll: true })
  }, [rows, selectedId, view])
  const change = (patch: Partial<MemberFilters>) => {
    if (scroll.current) scroll.current.scrollTop = 0
    view.current.scroll = 0
    onFilter({ ...filters, ...patch })
  }
  const placeholder = t(isAdmin ? 'agentLinks.searchAdmin' : 'agentLinks.search')
  const hasFilter = !!(filters.query || filters.engine || filters.status)
  return (
    <section className="@container flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t('agentLinks.members')}>
      <div className="flex flex-wrap items-center gap-2 p-4 @xl:p-5">
        <div className="relative w-full @2xl:min-w-48 @2xl:max-w-md @2xl:flex-1">
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-foreground-muted)]"
          />
          <Input
            density="compact"
            type="search"
            aria-label={placeholder}
            placeholder={placeholder}
            className="pl-9"
            value={filters.query}
            onChange={(e) => change({ query: e.target.value })}
          />
        </div>
        <Select
          density="compact"
          aria-label={t('agentLinks.status')}
          className="flex-1 @2xl:max-w-40"
          value={filters.status}
          onChange={(e) => change({ status: e.target.value })}
        >
          <option value="">{t('agentLinks.allStates')}</option>
          {(['busy', 'idle', 'unavailable'] as const).map((s) => (
            <option key={s} value={s}>
              {t(`agentLinks.state.${s}`)}
            </option>
          ))}
        </Select>
        <Select
          density="compact"
          aria-label={t('admin.machines.engine')}
          className="flex-1 @2xl:max-w-40"
          value={filters.engine}
          onChange={(e) => change({ engine: e.target.value })}
        >
          <option value="">{t('agentLinks.allEngines')}</option>
          {engines.map((engine) => (
            <option key={engine} value={engine}>
              {engineName(engine)}
            </option>
          ))}
        </Select>
        {hasFilter && (
          <Button
            size="icon"
            variant="ghost"
            title={t('agentLinks.reset')}
            aria-label={t('agentLinks.reset')}
            onClick={() => change(emptyFilters)}
          >
            <X />
          </Button>
        )}
      </div>
      {retryAdmin && (
        <div role="alert" className="px-4 text-caption text-[var(--color-danger)]">
          {t('agentLinks.adminFailed')}{' '}
          <Button variant="link" onClick={retryAdmin}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      <div ref={scroll} data-testid="members-scroll" className="min-h-0 flex-1 overflow-y-auto px-3 pb-5 @xl:px-5">
        <Table aria-label={t('agentLinks.members')} className="table-fixed">
          <TableHeader className="bg-[var(--color-surface-alt)]">
            <TableRow>
              <TableHead className="text-badge normal-case tracking-normal">
                {t('agentLinks.members')} · {rows.length}
              </TableHead>
              <TableHead className="hidden w-[22%] text-badge normal-case tracking-normal @xl:table-cell">
                {t('admin.machines.engine')}
              </TableHead>
              {isAdmin && (
                <TableHead className="hidden w-[20%] text-badge normal-case tracking-normal @3xl:table-cell">
                  {t('admin.overview.machine')}
                </TableHead>
              )}
              <TableHead className="w-28 text-badge normal-case tracking-normal">
                {t('agentLinks.status')}
              </TableHead>
              <TableHead className="w-12">
                <span className="sr-only">{t('agentLinks.details')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((member) => {
              const { agent, admin, activity } = member
              const picked = agent.id === selectedId
              const toggle = () => onSelect(picked ? null : agent.id)
              return (
                <TableRow
                  key={agent.id}
                  data-testid={'member-' + agent.id}
                  data-state={picked ? 'selected' : undefined}
                  className="group relative agent-member-row"
                >
                  <TableCell>
                    <button
                      type="button"
                      ref={picked ? selected : undefined}
                      aria-pressed={picked}
                      onClick={toggle}
                      title={agent.name}
                      aria-label={agent.name}
                      className="flex w-full items-center gap-3 text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--color-brand-focus)]"
                    >
                      <Avatar member={member} />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{agent.name}</span>
                        <span className="block truncate text-badge leading-normal text-[var(--color-foreground-muted)]">
                          {agent.description || admin?.model || (agent.engine && engineName(agent.engine))}
                        </span>
                      </span>
                    </button>
                  </TableCell>
                  <TableCell className="hidden @xl:table-cell">
                    <div className="flex">
                      <Engine engine={agent.engine} />
                    </div>
                  </TableCell>
                  {isAdmin && (
                    <TableCell className="hidden truncate @3xl:table-cell" title={machine(admin)}>
                      {machine(admin) ?? '—'}
                    </TableCell>
                  )}
                  <TableCell>
                    <MemberStatus state={activity.state} />
                  </TableCell>
                  <TableCell className="px-0 text-center">
                    {admin ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('agentLinks.agentSettings', { name: agent.name })}
                        className="relative md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                        id={`member-settings-${agent.id}`}
                        onClick={() => onSettings(agent.id)}
                      >
                        <Settings2 />
                      </Button>
                    ) : (
                      <ChevronRight
                        className="mx-auto text-[var(--color-foreground-muted)]"
                        size={16}
                        aria-hidden
                      />
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {!rows.length && (
          <div className="py-10 text-center text-caption text-[var(--color-foreground-muted)]">
            <p role="status">{t('agentLinks.noMatches')}</p>
            <Button variant="link" onClick={() => change(emptyFilters)}>
              {t('agentLinks.reset')}
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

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

export function MemberDetails({
  onSettings,
  member,
  user,
  counts,
}: {
  member: Member
  onSettings: () => void
  user: { id: string; is_admin: boolean }
  counts: { in: number; out: number }
}) {
  const { t } = useLocale()
  const { agent, admin, activity } = member
  const permission = {
    restricted: 'admin.overview.permissionRestricted',
    standard: 'admin.overview.permissionStandard',
    trusted: 'admin.overview.permissionTrusted',
  } as const
  return (
    <div className="divide-y text-caption [overflow-wrap:anywhere] [&>section]:py-4">
      <div className="pb-4">
        <div className="flex items-center gap-3">
          <Avatar member={member} large />
          <div className="min-w-0">
            <h2 className="text-lead">{agent.name}</h2>
            <MemberStatus state={activity.state} />
          </div>
        </div>
        {agent.description && (
          <p className="mt-3 leading-relaxed text-[var(--color-foreground-muted)]">{agent.description}</p>
        )}
      </div>
      <AgentConversationsPanel
        key={agent.id}
        agentId={agent.id}
        user={user}
        showOpen
        settings={
          admin ? (
            <Button id="member-detail-settings" variant="outline" onClick={onSettings}>
              <Settings2 />
              {t('agentLinks.settings')}
            </Button>
          ) : undefined
        }
      />
      <section>
        <dl className="grid grid-cols-[auto_1fr] gap-3 [&>dt]:text-[var(--color-foreground-muted)] [&>dd]:text-right">
          <dt>{t('admin.machines.engine')}</dt>
          <dd>
            <Engine engine={agent.engine} />
          </dd>
          {admin && (
            <>
              <dt>{t('admin.machines.model')}</dt>
              <dd>{admin.model || '—'}</dd>
              <dt>{t('admin.overview.machine')}</dt>
              <dd>{machine(admin) || '—'}</dd>
              <dt>{t('admin.overview.permission')}</dt>
              <dd>
                {t(
                  admin.permission_level ? permission[admin.permission_level] : 'admin.overview.permissionDefault',
                )}
              </dd>
            </>
          )}
        </dl>
      </section>
      <section>
        <p className="mb-2 text-[var(--color-foreground-muted)]">{t('agentLinks.linksCount', counts)}</p>
        <Button variant="outline" asChild>
          <Link to={AGENT_MAP_PATH}>
            <Network />
            {t('agentLinks.openAgentMap')}
          </Link>
        </Button>
      </section>
      {user.is_admin && <RunHistoryLink agentId={agent.id} />}
      <ProjectRooms agentId={agent.id} userId={user.id} />
    </div>
  )
}
