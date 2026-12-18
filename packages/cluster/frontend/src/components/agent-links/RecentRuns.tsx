import { ChevronRight, History } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { type Run, runQuery, runsPath, useRunResource } from '@/hooks/useAgentRuns'
import { useLocale } from '@/i18n/LocaleProvider'

export function useRecentRuns(admin: boolean, members: boolean, agentId?: string) {
  const enabled = admin && (!members || !!agentId)
  return useRunResource<Run[]>(enabled ? runQuery(members ? 1 : 3, agentId) : null)
}

export type RecentRunResource = ReturnType<typeof useRecentRuns>

export function LatestRun({ agentId, runs }: { agentId: string; runs: RecentRunResource }) {
  const { t, formatDate } = useLocale()
  const run = runs.data?.[0]
  return (
    <section data-testid="agent-latest-run">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-caption font-semibold">{t('runs.recent')}</h3>
        <Button variant="link" size="sm" className="px-0" asChild>
          <Link to={runsPath(agentId)}>{t('runs.view')}<ChevronRight /></Link>
        </Button>
      </div>
      {runs.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-1">
          {t('runs.failed')}
          <Button variant="link" size="sm" onClick={runs.refresh}>{t('common.retry')}</Button>
        </div>
      ) : run ? (
        <Link to={runsPath(agentId, run.request_id)}
          className="flex min-h-[var(--target-touch)] items-center gap-2 rounded-[var(--radius-sm)] hover:bg-[var(--color-surface-hover)]">
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 font-medium">{run.title || t('runs.untitled')}</span>
            <time className="text-badge text-[var(--color-foreground-muted)]" dateTime={run.created_at}>
              {formatDate(new Date(run.created_at), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
            </time>
          </span>
          <RunStatus state={run.state} />
          <ChevronRight size={14} aria-hidden className="shrink-0" />
        </Link>
      ) : (
        <p className="text-[var(--color-foreground-muted)]">{t(runs.data ? 'runs.empty' : 'common.loading')}</p>
      )}
    </section>
  )
}

export function RunStatus({ state }: Pick<Run, 'state'>) {
  const { t } = useLocale()
  const dot =
    state === 'completed'
      ? 'bg-[var(--color-success)]'
      : state === 'failed'
        ? 'bg-[var(--color-danger)]'
        : state === 'cancelled' || state === 'pending'
          ? 'bg-[var(--color-foreground-muted)]'
          : 'bg-[var(--color-brand-text)]'
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-badge font-medium">
      <span aria-hidden className={'size-1.5 rounded-full ' + dot} />
      {t(`runs.state.${state}`)}
    </span>
  )
}

export function RecentRuns({ agentId, runs }: { agentId?: string; runs: RecentRunResource }) {
  const { t } = useLocale()
  const { data, error, refresh } = runs
  return (
    <section
      aria-label={t('runs.recent')}
      data-testid="recent-runs"
      className="flex h-[var(--agent-run-row-height)] shrink-0 items-center gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface)] pl-3 pr-20 text-caption"
    >
      <Link
        className="inline-flex min-h-[var(--target-touch)] shrink-0 items-center gap-1.5 font-medium text-[var(--color-brand-text)]"
        to={runsPath(agentId)}
      >
        <History aria-hidden size={16} />
        {t('runs.recent')}
      </Link>
      {error ? (
        <Button size="sm" variant="ghost" onClick={refresh}>
          {t('common.retry')}
        </Button>
      ) : !data?.length ? (
        <span className="truncate text-badge text-[var(--color-foreground-muted)]">
          {t(data ? 'runs.empty' : 'common.loading')}
        </span>
      ) : (
        <div className="flex min-w-0 flex-1 snap-x overflow-x-auto">
          {data.map((run) => (
            <Link
              key={run.request_id}
              to={runsPath(agentId, run.request_id)}
              className="flex min-h-[var(--target-touch)] min-w-0 grow basis-48 shrink-0 snap-start flex-col justify-center border-l border-[var(--color-border)] px-3 hover:bg-[var(--color-surface-hover)] focus-visible:outline-offset-[-2px]"
            >
              <span className="truncate">{run.title || t('runs.untitled')}</span>
              <span className="flex items-center gap-2 text-badge text-[var(--color-foreground-muted)]">
                <span className="truncate">{run.agent_name || t('runs.removed')}</span>
                <RunStatus state={run.state} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}
