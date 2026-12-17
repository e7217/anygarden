import { History } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { type Run, runQuery, runsPath, useRunResource } from '@/hooks/useAgentRuns'
import { useLocale } from '@/i18n/LocaleProvider'

export function RunHistoryLink({ agentId }: { agentId: string }) {
  const { t } = useLocale()
  return (
    <Button variant="outline" size="sm" asChild>
      <Link to={runsPath(agentId)}>
        <History aria-hidden />
        {t('runs.view')}
      </Link>
    </Button>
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

export function RecentRuns({ agentId }: { agentId?: string }) {
  const { t } = useLocale()
  const { data, error, refresh } = useRunResource<Run[]>(runQuery(3, agentId))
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
