import { useEffect, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  PanelRightClose,
  PanelRightOpen,
  RefreshCcw,
  Search,
  X,
} from 'lucide-react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import PageShell from '@/components/PageShell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { DetailsPanel, PANEL_ID, WorkspaceTabs } from '@/components/agent-links/WorkspaceNavigation'
import { RunStatus } from '@/components/agent-links/RecentRuns'
import { ApprovalCard } from '@/components/right-rail/ExecutionApprovalsSection'
import ActivityPanel from '@/components/agent-settings/ActivityPanel'
import { useExecutionApprovals } from '@/hooks/useExecutionApprovals'
import {
  runQuery,
  runsPath,
  states,
  useRunResource,
  type Run,
  type RunCursor,
  type RunDetail,
} from '@/hooks/useAgentRuns'
import { useOverviewPanelLayout } from '@/hooks/useOverviewPanelLayout'
import { useLocale } from '@/i18n/LocaleProvider'

const PAGE_SIZE = 25
type Filters = { q: string; status: string; pages: RunCursor[] }
const empty: Filters = { q: '', status: '', pages: [] }

function Retry({ retry, missing }: { retry: () => void; missing?: boolean }) {
  const { t } = useLocale()
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 p-3 text-caption">
      {t(missing ? 'runs.missing' : 'runs.failed')}
      <Button size="sm" variant="outline" onClick={retry}>
        {t('common.retry')}
      </Button>
    </div>
  )
}

function Approvals({ run }: { run: RunDetail }) {
  const { t } = useLocale()
  const { approvals, error, decide, refresh, loading } = useExecutionApprovals(run.approval_room_id, run.request_id)
  const linked = approvals.filter(
    (a) => a.operating_room_id === run.approval_room_id && run.approval_ids.includes(a.id),
  )
  return (
    <section className="space-y-2">
      <h3 className="text-caption font-semibold">{t('runs.approval')}</h3>
      {error ? (
        <Retry retry={refresh} />
      ) : (
        linked.map((approval) => (
          <ApprovalCard
            key={approval.id}
            approval={
              approval.operating_room_id === run.room_id && approval.source_message_id === run.source_message_id
                ? { ...approval, source_message_id: null }
                : approval
            }
            decide={decide}
            expanded
          />
        ))
      )}
      {!error && !linked.length && (
        <p role="status" className="text-[var(--color-foreground-muted)]">
          {t(loading ? 'common.loading' : 'runs.noApproval')}
        </p>
      )}
    </section>
  )
}

function Detail({ run, agent, room, filters }: { run: RunDetail; agent?: string; room?: string; filters: Filters }) {
  const { t, formatDate } = useLocale()
  return (
    <div
      className="space-y-[var(--agent-section-gap)] text-caption [overflow-wrap:anywhere]"
      data-testid="run-detail"
    >
      <div className="space-y-2">
        <RunStatus state={run.state} />
        <h2 className="text-body font-semibold">{run.title || t('runs.untitled')}</h2>
        <p className="text-[var(--color-foreground-muted)]">
          {[run.agent_name || t('runs.removed'), run.room_name].filter(Boolean).join(' · ')}
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 tabular-nums text-badge [&>dt]:text-[var(--color-foreground-muted)]">
          <dt>{t('runs.created')}</dt>
          <dd>{formatDate(new Date(run.created_at), { dateStyle: 'medium', timeStyle: 'medium' })}</dd>
          {run.completed_at && (
            <>
              <dt>{t('runs.ended')}</dt>
              <dd>{formatDate(new Date(run.completed_at), { dateStyle: 'medium', timeStyle: 'medium' })}</dd>
            </>
          )}
          {run.retry_count > 0 && (
            <>
              <dt>{t('runs.retries')}</dt>
              <dd>{run.retry_count}</dd>
            </>
          )}
        </dl>
        {run.terminal_reason && run.state !== 'completed' && <p>{run.terminal_reason}</p>}
        {run.source_message_id ? (
          <Button asChild size="sm" variant="outline">
            <Link
              to={`/rooms/${encodeURIComponent(run.room_id)}?message=${encodeURIComponent(run.source_message_id)}`}
            >
              <ExternalLink aria-hidden />
              {t('runs.source')}
            </Link>
          </Button>
        ) : (
          <p className="text-[var(--color-foreground-muted)]">{t('runs.noSource')}</p>
        )}
      </div>
      {run.approval_room_id && run.approval_ids.length > 0 && <Approvals run={run} />}
      {(['parents', 'children'] as const).map(
        (direction) =>
          run[direction].length > 0 && (
            <section key={direction}>
              <h3 className="text-caption font-semibold">{t(`runs.${direction}`)}</h3>
              {run[direction].map((item) => (
                <Link
                  key={item.request_id}
                  to={runsPath(agent, item.request_id, room)}
                  state={{ filters }}
                  className="flex min-h-[var(--target-touch)] items-center gap-2 border-b border-[var(--color-border)] py-2 hover:text-[var(--color-brand-text)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.title || t('runs.untitled')}</span>
                    <span className="block truncate text-badge text-[var(--color-foreground-muted)]">
                      {item.agent_name || t('runs.removed')}
                    </span>
                  </span>
                  <RunStatus state={item.state} />
                  <ChevronRight size={16} aria-hidden />
                </Link>
              ))}
            </section>
          ),
      )}
      {run.room_name && run.agent_id && <ActivityPanel agentId={run.agent_id} onlyRequestId={run.request_id} />}
    </div>
  )
}

export default function AgentRunsPage() {
  const { t, formatDate } = useLocale()
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const agent = params.get('agent') || undefined
  const room = params.get('room') || undefined
  const selected = params.get('run') || undefined
  const filters: Filters = location.state?.filters ?? empty
  const { q, status, pages } = filters
  const [draft, setDraft] = useState(q)
  useEffect(() => setDraft(q), [q])
  const panel = useOverviewPanelLayout()
  const panelRef = useRef<HTMLElement>(null)
  const { setCollapsed } = panel
  useEffect(() => {
    if (selected) setCollapsed(false)
  }, [selected, setCollapsed])

  // The tab opens the whole history, focusing the agent's last run even
  // when it falls outside page one. "View runs" applies a persistent filter.
  const focus = !selected && !agent && location.state?.focusAgent
  const latest = useRunResource<Run[]>(focus ? runQuery(1, focus) : null, false)
  useEffect(() => {
    if (!focus || !latest.data) return
    navigate(runsPath(undefined, latest.data?.[0]?.request_id), { replace: true })
  }, [focus, latest.data, latest.error, navigate])

  const list = useRunResource<Run[]>(runQuery(PAGE_SIZE + 1, agent, q, status, pages.at(-1), room))
  const detail = useRunResource<RunDetail>(selected ? '/api/v1/turns/' + encodeURIComponent(selected) : null)
  if ([list.error, detail.error, latest.error].some((code) => code === 401 || code === 403))
    return <Navigate to="/" replace />
  const rows = list.data?.slice(0, PAGE_SIZE)
  const next = (list.data?.length ?? 0) > PAGE_SIZE
  const last = rows?.at(-1)
  const filtered = !!(q || status || agent || room)
  function apply(changes: Partial<Filters>, target = agent, targetRoom = room) {
    navigate(runsPath(target, undefined, targetRoom), { replace: true, state: { filters: { ...filters, pages: [], ...changes } } })
  }
  function page(cursor?: RunCursor) {
    apply({ pages: cursor ? [...pages, cursor] : pages.slice(0, -1) })
  }
  const open = (id?: string) => navigate(runsPath(agent, id, room), { state: { filters }, replace: !id })

  return (
    <PageShell
      dockLauncher
      scroll={false}
      title={t('agentLinks.title')}
      navigation={
        <>
          <WorkspaceTabs admin />
          <div className="ml-auto flex shrink-0 items-center">
            {selected && (
              <Button
                size="icon"
                variant="ghost"
                className="hidden lg:inline-flex"
                aria-controls={PANEL_ID}
                aria-expanded={!panel.collapsed}
                onClick={panel.toggleCollapsed}
                aria-label={t(panel.collapsed ? 'agentLinks.showPanel' : 'agentLinks.hidePanel')}
              >
                {panel.collapsed ? <PanelRightOpen /> : <PanelRightClose />}
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('common.refresh')}
              onClick={() => {
                list.refresh()
                detail.refresh()
                latest.refresh()
              }}
            >
              <RefreshCcw />
            </Button>
          </div>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section
          aria-label={t('runs.title')}
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-surface)]"
        >
          <form
            className="workspace-filters flex-wrap border-b"
            onSubmit={(event) => {
              event.preventDefault()
              apply({ q: draft.trim() })
            }}
          >
            <div className="relative min-w-0 flex-1 basis-44 max-w-md">
              <Input
                density="compact"
                type="search"
                maxLength={200}
                placeholder={t('runs.search')}
                aria-label={t('runs.search')}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="pl-10"
              />
              <Button
                type="submit"
                variant="ghost"
                size="icon"
                className="absolute left-0 top-0"
                aria-label={t('runs.submit')}
              >
                <Search />
              </Button>
            </div>
            <Select
              density="compact"
              className="w-auto max-w-full"
              aria-label={t('agentLinks.status')}
              value={status}
              onChange={(event) => apply({ status: event.target.value, q: draft.trim() })}
            >
              <option value="">{t('agentLinks.allStates')}</option>
              {states.map((s) => (
                <option key={s} value={s}>
                  {t(`runs.state.${s}`)}
                </option>
              ))}
            </Select>
            {filtered && (
              <Button
                variant="ghost"
                type="button"
                size="sm"
                className="max-w-full"
                aria-label={t('agentLinks.reset')}
                onClick={() => {
                  setDraft('')
                  apply(empty, '', '')
                }}
              >
                <span className="truncate">
                  {agent ? rows?.[0]?.agent_name || t('runs.agent') : room ? rows?.[0]?.room_name || t('runs.room') : t('agentLinks.reset')}
                </span>
                <X />
              </Button>
            )}
          </form>
          <div className="min-h-0 flex-1 overflow-y-auto" key={JSON.stringify([agent, room, q, status, pages.length])}>
            {latest.error && <Retry retry={latest.refresh} />}
            {list.error ? (
              <Retry retry={list.refresh} />
            ) : !rows ? (
              <p role="status" className="p-4 text-caption">
                {t('common.loading')}
              </p>
            ) : !rows.length ? (
              <p role="status" className="p-4 text-caption text-[var(--color-foreground-muted)]">
                {t(filtered ? 'runs.noMatches' : 'runs.empty')}
              </p>
            ) : (
              <Table aria-label={t('runs.title')} className="table-fixed">
                <TableBody>
                  {rows.map((run) => (
                    <TableRow
                      key={run.request_id}
                      data-state={selected === run.request_id ? 'selected' : undefined}
                      className="agent-run-row border-0"
                    >
                      <TableCell className="p-0">
                        <button
                          type="button"
                          aria-pressed={selected === run.request_id}
                          onClick={() => open(run.request_id)}
                          className="flex min-h-[var(--agent-run-row-height)] w-full items-center gap-3 border-b border-[var(--color-border-subtle)] px-[var(--layout-panel-padding)] text-left focus-visible:outline-offset-[-2px]"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{run.title || t('runs.untitled')}</span>
                            <span className="block truncate text-badge text-[var(--color-foreground-muted)]">
                              {[run.agent_name || t('runs.removed'), run.room_name].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                          <span className="flex flex-col items-end gap-0.5">
                            <RunStatus state={run.state} />
                            <time
                              className="text-badge tabular-nums text-[var(--color-foreground-muted)]"
                              dateTime={run.created_at}
                            >
                              {formatDate(new Date(run.created_at), {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </time>
                          </span>
                          <ChevronRight
                            size={16}
                            aria-hidden
                            className="hidden shrink-0 text-[var(--color-foreground-muted)] sm:block"
                          />
                        </button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {(next || pages.length > 0) && (
              <div className="flex justify-between border-t border-[var(--color-border)] p-2 pb-20">
                <Button size="sm" variant="ghost" disabled={!pages.length} onClick={() => page()}>
                  <ChevronLeft />
                  {t('runs.newer')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!next}
                  onClick={() => last && page({ request_id: last.request_id, created_at: last.created_at })}
                >
                  {t('runs.older')}
                  <ChevronRight />
                </Button>
              </div>
            )}
          </div>
        </section>
        {selected && (
          <DetailsPanel
            key={selected}
            layout={panel}
            panelRef={panelRef}
            label={t('runs.detail')}
            onClose={() => open()}
          >
            {detail.error ? (
              <Retry retry={detail.refresh} missing={detail.error === 404} />
            ) : detail.data ? (
              <Detail run={detail.data} agent={agent} room={room} filters={filters} />
            ) : (
              <p role="status">{t('common.loading')}</p>
            )}
          </DetailsPanel>
        )}
      </div>
    </PageShell>
  )
}
