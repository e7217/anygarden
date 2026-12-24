import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, RefreshCw, Search, X } from 'lucide-react'
import PageShell from '@/components/PageShell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { InboxDetail } from '@/components/inbox/InboxDetail'
import { InboxTable } from '@/components/inbox/InboxTable'
import { useAuth } from '@/hooks/useAuth'
import { useProjectInbox } from '@/hooks/useProjectInbox'
import { useLocale } from '@/i18n/LocaleProvider'
import { inboxRow, inboxTypes, type InboxRow, type InboxType } from '@/lib/inbox'
import '@/components/inbox/inbox.css'

const draftKey = ({ item }: InboxRow) => JSON.stringify([item.id, item.question?.input_revision ?? item.input_revision])
const priority = (row: InboxRow) => (row.group === 'waiting' ? (row.action ? 0 : 1) : 2)

export default function InboxPage() {
  const { user } = useAuth()
  return <Inbox key={user?.id} userId={user?.id ?? null} />
}

function Inbox({ userId }: { userId: string | null }) {
  const { t, formatNumber } = useLocale()
  const inbox = useProjectInbox(userId)
  const loadFailed = !!inbox.error && !inbox.items.length
  const [params, setParams] = useSearchParams()
  const focused = params.get('item')
  const type = inboxTypes.find((value) => value === params.get('type')) ?? 'all'
  const [project, setProject] = useState('')
  const [state, setState] = useState('')
  const [search, setSearch] = useState('')
  const [ascending, setAscending] = useState(false)
  const [opened, setOpened] = useState<string | null>(null)
  const drafts = useRef(new Map<string, string>())
  const query = search.trim().toLowerCase()
  const items = useMemo(() => inbox.items.map(inboxRow), [inbox.items])
  const selected = items.find((row) => row.item.id === (focused ?? opened))
  const filtered = items.filter(
    ({ title, item }) =>
      (!project || project === item.project_id) &&
      (!query || [title, item.project_name, item.task_room_name].some((value) => value.toLowerCase().includes(query))),
  )
  const pool = filtered.filter((row) => (state === 'mine' ? row.action : !state || row.group === state))
  const matchesType = (row: InboxRow) => type === 'all' || row.item.type === type
  const rows = pool.filter(matchesType)
  // A direct link remains reachable when a filter would otherwise hide it.
  const pinned = selected && focused && !rows.includes(selected)
  if (pinned) rows.push(selected)
  rows.sort((a, b) => priority(a) - priority(b) || (a.updated.getTime() - b.updated.getTime()) * (ascending ? 1 : -1))
  const hasFilters = !!(state || project || search || type !== 'all')
  const returnTo = useRef<string | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const panelKey = selected && draftKey(selected)

  useEffect(() => {
    const active = new Set(items.filter((row) => row.action === 'answer').map(draftKey))
    for (const key of drafts.current.keys()) if (!active.has(key)) drafts.current.delete(key)
  }, [items])

  useEffect(() => {
    if (!selected) return
    const row = document.getElementById('inbox-' + selected.item.id)
    row?.scrollIntoView?.({ block: 'nearest' })
    document.querySelector<HTMLButtonElement>('#inbox-details button')?.focus({ preventScroll: true })
  }, [panelKey])

  useEffect(() => {
    if (!selected && returnTo.current) {
      const button = document.getElementById('inbox-' + returnTo.current)?.querySelector('button')
      ;(button ?? searchInput.current)?.focus({ preventScroll: true })
      returnTo.current = null
    }
  }, [selected])

  function select(id: string | null) {
    if (!id) returnTo.current = selected?.item.id ?? null
    if (focused) {
      const next = new URLSearchParams(params)
      next.delete('item')
      setParams(next, { replace: true })
    }
    setOpened(id)
  }
  function clearFilters() {
    setState('')
    setProject('')
    setSearch('')
    setOpened(null)
    setParams({}, { replace: true })
  }
  function tabUrl(value: InboxType) {
    const next = new URLSearchParams(params)
    next.delete('item')
    if (value === 'all') next.delete('type')
    else next.set('type', value)
    return { pathname: '/inbox', search: next.toString() }
  }
  return (
    <PageShell
      title={t('inbox.title')}
      scroll={false}
      stackNavigation
      inboxCount={items.filter((row) => row.action).length}
      navigation={
        <>
          <nav className="inbox-tabs" aria-label={t('inbox.type')}>
            {inboxTypes.map((value) => (
              <Link
                key={value}
                to={tabUrl(value)}
                replace={value === type}
                onClick={() => setOpened(null)}
                data-testid={'inbox-tab-' + value}
                aria-current={type === value ? 'page' : undefined}
              >
                {t(`inbox.tab.${value}`)}
                {!loadFailed && !inbox.loading && (
                  <span className="text-badge tabular-nums">
                    {formatNumber(value === 'all' ? pool.length : pool.filter((row) => row.item.type === value).length)}
                  </span>
                )}
              </Link>
            ))}
          </nav>
          <Button
            className="ml-auto"
            size="icon"
            variant="ghost"
            title={t('inbox.refresh')}
            aria-label={t('inbox.refresh')}
            onClick={() => void inbox.refresh()}
          >
            <RefreshCw />
          </Button>
        </>
      }
    >
      {inbox.error && (
        <div className="flex items-center gap-3 bg-[var(--color-warning-soft)] px-4 py-2 text-caption text-[var(--color-warning)]" role="alert">
          <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <p className="font-medium">{t(loadFailed ? 'inbox.loadFailed' : 'inbox.stale')}</p>
            <p className="text-badge">{inbox.error}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void inbox.refresh()}>{t('common.retry')}</Button>
        </div>
      )}
      {!inbox.loading && !inbox.error && focused && !selected && (
        <p className="p-4 text-caption" role="status">
          {t('inbox.unavailable')}
        </p>
      )}
      <div
        data-testid="project-inbox"
        className="inbox-body"
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            selected &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            !(event.target instanceof HTMLSelectElement)
          )
            select(null)
        }}
      >
        <div className="inbox-list">
          <div className="inbox-tools workspace-filters">
            <div className="inbox-search relative">
              <Search
                size={16}
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-foreground-muted)]"
              />
              <Input
                ref={searchInput}
                density="compact"
                aria-label={t('inbox.search')}
                placeholder={t('inbox.search')}
                value={search}
                className="pl-9 pr-10"
                onChange={(e) => {
                  setSearch(e.target.value)
                  setOpened(null)
                }}
              />
              {search && (
                <Button
                  className="absolute right-0 top-1/2 -translate-y-1/2"
                  variant="ghost"
                  size="icon"
                  aria-label={t('inbox.clear')}
                  onClick={() => {
                    setSearch('')
                    searchInput.current?.focus()
                  }}
                >
                  <X />
                </Button>
              )}
            </div>
            <Button
              id="inbox-mine"
              size="sm"
              variant="outline"
              aria-pressed={state === 'mine'}
              onClick={() => {
                setState(state === 'mine' ? '' : 'mine')
                setOpened(null)
              }}
            >
              {state === 'mine' ? (
                <Check />
              ) : (
                <span
                  aria-hidden
                  className="size-3.5 rounded-[var(--radius-xs)] border border-[var(--color-border-strong)]"
                />
              )}
              {t('inbox.mine')}
              <span className="font-semibold tabular-nums text-[var(--color-brand-text)]">
                {formatNumber(filtered.filter((row) => matchesType(row) && row.action).length)}
              </span>
            </Button>
            <Select
              density="compact"
              id="inbox-project"
              aria-label={t('inbox.project')}
              value={project}
              onChange={(e) => {
                setProject(e.target.value)
                setOpened(null)
              }}
            >
              <option value="">{t('inbox.allProjects')}</option>
              {inbox.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select
              density="compact"
              id="inbox-state"
              aria-label={t('inbox.state')}
              value={state === 'mine' ? '' : state}
              onChange={(e) => {
                setState(e.target.value)
                setOpened(null)
              }}
            >
              <option value="">{t('inbox.allStates')}</option>
              {(['waiting', 'progress', 'past'] as const).map((key) => (
                <option key={key} value={key}>
                  {t(`inbox.${key}`)}
                </option>
              ))}
            </Select>
          </div>
          {inbox.loading ? (
            <p role="status" className="p-4 text-caption">
              {t('common.loading')}
            </p>
          ) : rows.length ? (
            <InboxTable
              rows={rows}
              tasks={type === 'task'}
              selectedId={selected?.item.id}
              ascending={ascending}
              onSort={() => setAscending(!ascending)}
              onSelect={(id) => select(selected?.item.id === id ? null : id)}
            />
          ) : loadFailed ? null : (
            <div className="grid flex-1 content-start justify-items-center gap-3 py-12 text-caption text-[var(--color-foreground-muted)]">
              <p role="status">{t('inbox.empty')}</p>
              {hasFilters && (
                <Button variant="outline" onClick={clearFilters}>
                  {t('inbox.reset')}
                </Button>
              )}
            </div>
          )}
          <div hidden={inbox.loading || loadFailed} className="inbox-footer text-badge text-[var(--color-foreground-muted)]">
            <span role="status">{t('inbox.total', { count: formatNumber(rows.length) })}</span>
            {!!rows.length && hasFilters && (
              <Button size="sm" variant="link" onClick={clearFilters}>
                {t('inbox.reset')}
              </Button>
            )}
            <span className="ml-auto">{pinned ? t('inbox.excluded') : t('inbox.order')}</span>
          </div>
        </div>
        {selected && panelKey && (
          <InboxDetail
            key={panelKey}
            row={selected}
            inbox={inbox}
            draft={drafts.current.get(panelKey) ?? ''}
            onDraft={(value) => {
              if (value) drafts.current.set(panelKey, value)
              else drafts.current.delete(panelKey)
            }}
            onClose={() => select(null)}
          />
        )}
      </div>
    </PageShell>
  )
}
