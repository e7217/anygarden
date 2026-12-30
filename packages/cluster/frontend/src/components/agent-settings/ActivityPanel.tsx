import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isPendingOutcome, isTerminalActivity, useAgentActivity, type ActivityLog } from '@/hooks/useAgentActivity'
export type { ActivityLog } from '@/hooks/useAgentActivity'
import { useLocale } from '@/i18n/LocaleProvider'

interface Props {
  agentId: string | null
  active?: boolean
  onlyRequestId?: string
  /** #716 — expand and scroll to this turn (from the Overview summary). */
  focusRequestId?: string | null
}

// A turn is the cluster's bookkeeping unit for "one user input → agent
// reaction". Its server-side fingerprint is a shared ``request_id``
// stamped on every related ActivityLog row. We group client-side
// because the API already exposes every field we need; a dedicated
// turns endpoint would duplicate that logic (#222 §3.2).
export interface Turn {
  requestId: string
  events: ActivityLog[]
  firstTs: number
  lastTs: number
  outcome: TurnOutcome
  triggerMessageId: string | null
  // #431 — the request_id of the turn that triggered this one (an
  // agent A→B handoff). Null for user-triggered / unlinked turns. The
  // room flow view resolves it to the parent agent to draw A→B.
  parentRequestId: string | null
  agentId: string | null // #429 — owning agent (for the room-level view)
  // #425 — authoritative fields the agent already reports in
  // ``details`` but the UI previously ignored (recomputing duration
  // from row timestamps and mislabelling failed turns as 'responded'
  // because the #422 error notice is itself a response_sent).
  finalOutcome: EngineOutcome | null // handler_finished details.outcome
  durationMs: number | null // handler_finished details.duration_ms (authoritative)
  engine: string | null // engine_call_* details.engine
  roomId: string | null
  error: string | null // failure reason, when the turn failed
}

type TurnOutcome = 'responded' | 'silent' | 'orphaned' | 'in_flight'
type EngineOutcome = 'ok' | 'failed' | 'timeout' | 'cancelled' | 'rejected' | 'queued' | 'retrying' | 'retry_exhausted' | 'skipped'

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}
function num(v: unknown): number | null {
  return typeof v === 'number' ? v : null
}

export function activityErrorMessage(error: string): string {
  if (error === 'AUTH_MISSING') {
    return '이 Pi 에이전트의 공급자 API 키가 없습니다. 에이전트 설정에서 키를 등록하세요.'
  }
  if (error === 'UNKNOWN_PROVIDER') {
    return 'Pi 공급자를 찾을 수 없습니다. 에이전트의 공급자와 모델을 확인하세요.'
  }
  if (error === 'AUTH_CHECK_FAILED') {
    return 'Pi 공급자 또는 모델 인증 확인에 실패했습니다. 에이전트 설정을 확인하세요.'
  }
  if (error === 'ENGINE_AUTH_ERROR') {
    return '인증 설정을 확인하세요. 실행 머신의 Codex 로그인 또는 에이전트의 공급자/API 키 설정을 확인해야 합니다.'
  }
  if (error === 'PI_PROVIDER_ERROR') {
    return 'Pi Provider 설정을 확인하세요. 에이전트에 지정한 공급자가 실제로 구성되어 있어야 합니다.'
  }
  return error
}

function deriveOutcome(events: ActivityLog[]): TurnOutcome {
  const kinds = new Set(events.map(e => e.event_type))
  if (kinds.has('handler_orphaned')) return 'orphaned'
  if (!events.some(isTerminalActivity) && events.some(e => isPendingOutcome(e.details?.outcome))) return 'in_flight'
  if (kinds.has('response_sent')) return 'responded'
  if (events.some(isTerminalActivity)) return 'silent'
  return 'in_flight'
}

// #222 — system events (start_requested / stop_requested /
// state_changed / replacement_requested) are lifecycle-independent
// so they land in a dedicated "System" section rather than forming a
// null-request_id pseudo-turn. A request whose only rows are
// ``stale_completion`` goes there too: another agent (or an earlier
// attempt) already closed it, so this agent never had a turn to finish.
export function splitLogs(
  logs: ActivityLog[],
): { turns: Turn[]; system: ActivityLog[] } {
  const byRequest = new Map<string, ActivityLog[]>()
  const system: ActivityLog[] = []
  for (const row of logs) {
    if (!row.request_id) {
      system.push(row)
      continue
    }
    const bucket = byRequest.get(row.request_id)
    if (bucket) bucket.push(row)
    else byRequest.set(row.request_id, [row])
  }
  const turns: Turn[] = []
  for (const [requestId, rawEvents] of byRequest.entries()) {
    if (rawEvents.every(e => e.event_type === 'stale_completion')) {
      system.push(...rawEvents)
      continue
    }
    const events = [...rawEvents].sort((a, b) =>
      a.timestamp === b.timestamp ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.timestamp.localeCompare(b.timestamp),
    )
    const firstTs = new Date(events[0].timestamp).getTime()
    const lastTs = new Date(events[events.length - 1].timestamp).getTime()
    const triggerRow = events.find(e => e.event_type === 'message_received')
    const triggerMessageId =
      triggerRow && typeof triggerRow.details?.trigger_message_id === 'string'
        ? (triggerRow.details.trigger_message_id as string)
        : null
    // #431 — the parent turn that triggered this one (A→B handoff).
    const parentRequestId =
      triggerRow && typeof triggerRow.details?.parent_request_id === 'string'
        ? (triggerRow.details.parent_request_id as string)
        : null
    // #425 — pull the authoritative fields the agent already reports.
    let finalOutcome: EngineOutcome | null = null
    let durationMs: number | null = null
    let engine: string | null = null
    let roomId: string | null = null
    let error: string | null = null
    for (const e of events) {
      const d = e.details ?? {}
      roomId = roomId ?? str(d.room_id)
      if (e.event_type === 'engine_call_started' || e.event_type === 'engine_call_finished') {
        engine = str(d.engine) ?? engine
      }
      if (e.event_type === 'handler_started') {
        finalOutcome = null
        durationMs = null
        error = null
      }
      if (e.event_type === 'response_failed') {
        finalOutcome = (str(d.outcome) as EngineOutcome | null) ?? 'failed'
      }
      if (e.event_type === 'handler_finished') {
        finalOutcome = (str(d.outcome) as EngineOutcome | null) ?? finalOutcome
        durationMs = isTerminalActivity(e) ? num(d.duration_ms) : null
        error = isTerminalActivity(e) ? str(d.error) : null
      }
      if (e.event_type === 'engine_call_finished') {
        error = error ?? str(d.error)
      }
    }
    const agentId =
      events.map(e => e.agent_id).find((a): a is string => !!a) ?? null
    turns.push({
      requestId,
      events,
      firstTs,
      lastTs,
      outcome: deriveOutcome(events),
      triggerMessageId,
      parentRequestId,
      agentId,
      finalOutcome,
      durationMs,
      engine,
      roomId,
      error,
    })
  }
  // Most recent turn first.
  turns.sort((a, b) => {
    const firstA = a.events[0], firstB = b.events[0]
    return firstA.timestamp === firstB.timestamp
      ? (firstA.id < firstB.id ? 1 : firstA.id > firstB.id ? -1 : 0)
      : firstB.timestamp.localeCompare(firstA.timestamp)
  })
  return { turns, system }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(ms, 0)} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`
  const m = Math.floor(s / 60)
  const rem = Math.round(s - m * 60)
  return `${m}m ${rem}s`
}

function outcomeLabel(outcome: TurnOutcome): string {
  switch (outcome) {
    case 'responded': return 'responded'
    case 'silent': return 'no response'
    case 'orphaned': return 'orphaned'
    case 'in_flight': return 'in flight'
  }
}

function outcomeDotClass(outcome: TurnOutcome): string {
  switch (outcome) {
    case 'responded': return 'bg-[var(--color-success)]'
    case 'silent': return 'bg-[var(--color-warning)]'
    case 'orphaned': return 'bg-[var(--color-destructive)]'
    case 'in_flight': return 'bg-[var(--color-foreground-muted)]'
  }
}

// #425 — the agent's reported outcome is authoritative. When present it
// wins over the event-presence heuristic (which mislabels #422 failures
// as 'responded' since the error notice is itself a response_sent).
export function turnLabel(turn: Turn): string {
  const fo = turn.finalOutcome
  if (fo) return fo === 'ok' ? 'responded' : fo
  return outcomeLabel(turn.outcome)
}

export function turnDotClass(turn: Turn): string {
  const fo = turn.finalOutcome
  if (fo) {
    if (fo === 'ok') return 'bg-[var(--color-success)]'
    // #720 — ``skipped``: the agent's policy declined the turn; not a failure.
    if (fo === 'cancelled' || fo === 'skipped' || isPendingOutcome(fo)) return 'bg-[var(--color-foreground-muted)]'
    return 'bg-[var(--color-destructive)]' // failed | timeout | rejected
  }
  return outcomeDotClass(turn.outcome)
}

// #425 — per-event one-line detail (engine / duration / outcome / error)
// pulled from the row's details JSON; '' when the row carries nothing.
function eventDetail(evt: ActivityLog, localizeError: (error: string) => string): string {
  const d = evt.details ?? {}
  const parts: string[] = []
  const engine = str(d.engine)
  if (engine) parts.push(engine)
  const dur = num(d.duration_ms)
  if (dur != null) parts.push(formatDuration(dur))
  const outcome = str(d.outcome)
  if (outcome) parts.push(outcome)
  const err = str(d.error)
  if (err) {
    const label = localizeError(err)
    parts.push(label.length > 80 ? label.slice(0, 79) + '…' : label)
  }
  return parts.join(' · ')
}

export default function ActivityPanel({ agentId, active = true, focusRequestId = null, onlyRequestId }: Props) {
  const { t, formatDate } = useLocale()
  const activity = useAgentActivity(agentId, active, onlyRequestId)
  const { logs } = activity
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())

  useEffect(() => { setExpanded(new Set()) }, [agentId])

  const { turns, system } = useMemo(() => splitLogs(logs), [logs])
  const focusLoaded = !!focusRequestId && turns.some(turn => turn.requestId === focusRequestId)
  useEffect(() => {
    if (!focusRequestId || !focusLoaded) return
    setExpanded(prev => new Set(prev).add(focusRequestId))
    const row = document.querySelector(`[data-request-id="${CSS.escape(focusRequestId)}"]`)
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [focusRequestId, focusLoaded])
  const localizeError = (error: string) => {
    const known: Record<string, string> = {
      AUTH_MISSING: t('admin.activity.authMissing'),
      UNKNOWN_PROVIDER: t('admin.activity.unknownProvider'),
      AUTH_CHECK_FAILED: t('admin.activity.authCheckFailed'),
      ENGINE_AUTH_ERROR: t('admin.activity.engineAuthError'),
      PI_PROVIDER_ERROR: t('admin.activity.piProviderError'),
    }
    return known[error] ?? error
  }
  const localizedOutcome = (outcome: string) => {
    const known: Record<string, string> = {
      responded: t('admin.activity.outcome.responded'),
      'no response': t('admin.activity.outcome.silent'),
      orphaned: t('admin.activity.outcome.orphaned'),
      'in flight': t('admin.activity.outcome.inFlight'),
      failed: t('admin.activity.outcome.failed'),
      timeout: t('admin.activity.outcome.timeout'),
      cancelled: t('admin.activity.outcome.cancelled'),
      rejected: t('admin.activity.outcome.rejected'),
      queued: t('admin.activity.outcome.queued'),
      retrying: t('admin.activity.outcome.retrying'),
      retry_exhausted: t('admin.activity.outcome.retryExhausted'),
      skipped: t('admin.activity.outcome.skipped'),
    }
    return known[outcome] ?? outcome
  }

  const toggle = (rid: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(rid)) next.delete(rid)
      else next.add(rid)
      return next
    })
  }

  return (
    <div className="space-y-3 py-2" data-testid="activity-panel" aria-busy={activity.busy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-[var(--color-foreground-muted)]">
          {activity.autoUpdating ? t('admin.activity.autoUpdating') : t(onlyRequestId ? 'runs.activity' : 'admin.activity.historyHint')}
        </p>
        <Button variant="outline" size="sm" disabled={activity.busy || !agentId} onClick={() => void activity.refresh()}>
          <RefreshCw className={activity.refreshing ? 'animate-spin' : ''} />{t('common.refresh')}
        </Button>
      </div>
      {activity.loading && <p role="status" className="text-caption text-[var(--color-foreground-muted)]">{t('admin.activity.loading')}</p>}
      {activity.error && <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-[var(--color-destructive)]">
        <p>{t(logs.length ? 'admin.activity.refreshFailed' : 'admin.activity.loadFailed')}</p>
        <Button variant="outline" size="sm" disabled={activity.busy} onClick={() => void activity.retry()}>{t('common.retry')}</Button>
      </div>}
      {!activity.loading && !activity.error && logs.length === 0 && <p className="text-caption text-[var(--color-foreground-muted)]">{t('admin.activity.none')}</p>}
      <div className="max-h-[60vh] overflow-y-auto space-y-3">
      {turns.length > 0 && (
        <section className="space-y-1.5">
          <h4 className="text-badge font-medium uppercase tracking-wide text-[var(--color-foreground-muted)]">
            {t('admin.activity.turns')}
          </h4>
          <ul className="space-y-1">
            {turns.map(turn => {
              const isOpen = expanded.has(turn.requestId)
              // #425 — prefer the agent's authoritative engine time;
              // fall back to the row interval for legacy turns.
              const duration = turn.durationMs ?? turn.lastTs - turn.firstTs
              return (
                <li
                  key={turn.requestId}
                  className="rounded border border-[var(--color-border)] bg-[var(--color-surface)]"
                  data-testid="activity-turn-row"
                  data-request-id={turn.requestId}
                >
                  <button
                    type="button"
                    onClick={() => toggle(turn.requestId)}
                    className="flex min-h-[var(--target-touch)] w-full flex-wrap items-center gap-2 px-2.5 py-1.5 text-left text-badge"
                  >
                    <ChevronRight
                      className={`h-3 w-3 shrink-0 transition-transform text-[var(--color-foreground-muted)] ${
                        isOpen ? 'rotate-90' : ''
                      }`}
                    />
                    <span
                      className={`inline-block h-1.5 w-1.5 rounded-full shrink-0 ${turnDotClass(turn)}`}
                      aria-label={localizedOutcome(turnLabel(turn))}
                    />
                    <span className="font-medium text-[var(--color-foreground)]">
                      {formatDate(new Date(turn.firstTs), { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                    <span className="text-[var(--color-foreground-muted)]">
                      · {formatDuration(duration)}
                    </span>
                    {turn.engine && (
                      <span className="text-[var(--color-foreground-muted)]">
                        · {turn.engine}
                      </span>
                    )}
                    <span className="text-[var(--color-foreground-muted)]">
                      · {localizedOutcome(turnLabel(turn))}
                    </span>
                    {turn.triggerMessageId && (
                      <span
                        className="ml-auto truncate text-badge font-normal text-[var(--color-foreground-subtle)] font-mono"
                        title={t('admin.activity.triggeredBy', { id: turn.triggerMessageId })}
                      >
                        #{turn.triggerMessageId.slice(0, 6)}
                      </span>
                    )}
                  </button>
                  {isOpen && (
                    <ol className="border-t border-[var(--color-border)] px-6 py-1.5 space-y-0.5">
                      {turn.roomId && (
                        <li className="text-badge font-normal text-[var(--color-foreground-subtle)] font-mono">
                          {t('admin.activity.room', { id: turn.roomId })}
                        </li>
                      )}
                      {turn.events.map(evt => {
                        const detail = eventDetail(evt, localizeError)
                        return (
                          <li
                            key={evt.id}
                            className="flex items-center gap-2 text-badge font-normal"
                          >
                            <span className="font-mono text-[var(--color-foreground)]">
                              {evt.event_type}
                            </span>
                            <span className="text-[var(--color-foreground-muted)]">
                              {formatDate(new Date(evt.timestamp), { timeStyle: 'medium' })}
                            </span>
                            {detail && (
                              <span className="truncate text-[var(--color-foreground-muted)]">
                                · {detail}
                              </span>
                            )}
                          </li>
                        )
                      })}
                      {turn.error && (
                        <li className="text-badge font-normal text-[var(--color-destructive)]">
                          {t('admin.activity.error', { message: localizeError(turn.error) })}
                        </li>
                      )}
                    </ol>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {system.length > 0 && (
        <section className="space-y-1">
          <h4 className="text-badge font-medium uppercase tracking-wide text-[var(--color-foreground-muted)]">
            {t('admin.activity.systemEvents')}
          </h4>
          <ul className="space-y-1">
            {system.map(evt => {
              // #309 — render permission transitions inline so admins
              // see "from → to" without expanding details JSON. Other
              // system rows keep their compact one-liner.
              const isPermChange = evt.event_type === 'agent_permission_changed'
              const fromTier =
                typeof evt.details?.from === 'string'
                  ? (evt.details.from as string)
                  : evt.details?.from === null
                  ? 'default'
                  : null
              const toTier =
                typeof evt.details?.to === 'string'
                  ? (evt.details.to as string)
                  : evt.details?.to === null
                  ? 'default'
                  : null
              return (
                <li
                  key={evt.id}
                  className="flex items-center gap-2 text-badge"
                  data-testid={
                    isPermChange ? 'activity-permission-row' : undefined
                  }
                >
                  <span className={`inline-block h-1.5 w-1.5 rounded-full shrink-0 ${
                    evt.event_type === 'start_requested'
                      ? 'bg-[var(--color-success)]'
                      : evt.event_type === 'stop_requested'
                      ? 'bg-[var(--color-foreground-subtle)]'
                      : 'bg-[var(--color-warning)]'
                  }`} />
                  <span className="font-medium text-[var(--color-foreground)]">
                    {isPermChange ? t('admin.activity.permissionChanged') : evt.event_type}
                  </span>
                  {isPermChange && fromTier && toTier && (
                    <span className="text-[var(--color-foreground-muted)] font-mono">
                      {fromTier === 'default' ? t('admin.activity.defaultTier') : fromTier} → {toTier === 'default' ? t('admin.activity.defaultTier') : toTier}
                    </span>
                  )}
                  <span className="text-[var(--color-foreground-muted)]">
                    {formatDate(new Date(evt.timestamp), { dateStyle: 'medium', timeStyle: 'short' })}
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      </div>
      {activity.hasMore && <Button variant="outline" size="sm" disabled={activity.busy} onClick={() => void activity.loadMore()}>
        {activity.loadingMore && <Loader2 className="animate-spin" />}{t('admin.activity.loadOlder')}
      </Button>}
      {logs.length > 0 && !activity.hasMore && <p className="text-badge text-[var(--color-foreground-muted)]">{t('admin.activity.historyEnd')}</p>}
    </div>
  )
}
