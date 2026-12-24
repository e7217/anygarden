import { useState, useMemo, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import {
  createGoal,
  updateGoal,
  type Goal,
  type GoalCreateInput,
  type GoalUpdateInput,
  type GoalMaterialize,
  type GoalTriggerType,
} from '@/lib/goals'
import { browserTimezone } from '@/lib/drafts'
import { cronText, DEFAULT_TIMEZONE, scheduleTimezone } from '@/lib/schedule'
import { useLocale } from '@/i18n/LocaleProvider'

/** #312 — minimal shape needed to render the Agent picker. We only
 *  need ``id`` for the value and ``name`` for the label; any
 *  ``Agent`` from ``useAgents()`` satisfies this. Keeping the type
 *  narrow lets callers in the right rail pass a derived list (room
 *  agent participants) without resolving full ``Agent`` rows. */
export interface GoalFormAgentOption {
  id: string
  name: string
}

interface GoalFormProps {
  /** #312 — explicit candidate list. Always required so the form is
   *  forced to render an Agent picker; callers that only have one
   *  candidate (AgentSettingsPage single-agent context) pass a
   *  one-element array. The form renders a select but disables it
   *  in the single-candidate case so the UI is informative without
   *  asking for a redundant click. */
  roomAgents: GoalFormAgentOption[]
  /** Existing responsibility; assignee and owner stay unchanged. */
  goal?: Goal
  /** Pre-selected agent id. Defaults to the first ``roomAgents``
   *  entry if omitted — matches the implicit "first-agent" behaviour
   *  pre-#312, but the field is now visible and editable. */
  defaultAgentId?: string | null
  /** Pre-fill the report room (current room when launched from the
   *  right rail). User can change. */
  defaultReportRoomId?: string | null
  /** #940 — title typed after ``/routine``. */
  defaultTitle?: string
  /** #948 — an agent's draft to edit before creating it. */
  initial?: GoalDraftValues | null
  /** #948 — create through something else (approving the draft) instead of the API. */
  onSubmit?: (agentId: string, input: GoalCreateInput) => Promise<unknown>
  onCreated: (goal?: Goal) => void
  onCancel: () => void
}

export interface GoalDraftValues extends GoalCreateInput {
  agent_id: string
}

/**
 * Compact create-goal form (#302). MVP scope:
 * - cron / interval / manual trigger picker
 * - spec textarea
 * - materialize radio (interesting_only default)
 * - report_room input (pre-filled from caller, plain UUID for now —
 *   a room picker can come later)
 *
 * Server validates trigger config + agent room membership; we surface
 * the 422 ``detail`` message inline.
 */
export default function GoalForm({
  roomAgents,
  goal,
  defaultAgentId = null,
  defaultReportRoomId = null,
  defaultTitle = '',
  initial = null,
  onSubmit,
  onCreated,
  onCancel,
}: GoalFormProps) {
  const { t } = useLocale()
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  // An existing routine and a draft fill the same fields.
  const source = goal ?? initial
  const [title, setTitle] = useState(source?.title ?? defaultTitle)
  const [spec, setSpec] = useState(source?.spec ?? '')
  // #312 — explicit assignee field. Defaults to ``defaultAgentId`` if
  // the caller pre-picked one (e.g. AgentSettingsPage has a fixed
  // agent); otherwise the first candidate so the implicit pre-#312
  // behaviour is preserved when ``roomAgents.length >= 1``. Empty
  // ``roomAgents`` is a degenerate state — the caller should not
  // open this form when no agents are available, but we render the
  // disabled select rather than crashing.
  const [assigneeAgentId, setAssigneeAgentId] = useState<string>(
    goal?.assignee_agent_id ?? initial?.agent_id ?? defaultAgentId ?? roomAgents[0]?.id ?? '',
  )
  const [reportRoomId, setReportRoomId] = useState<string>(
    source ? source.report_room_id ?? '' : defaultReportRoomId ?? '',
  )
  const [triggerType, setTriggerType] = useState<GoalTriggerType>(source?.trigger_type ?? 'cron')
  const [cronExpr, setCronExpr] = useState(String(source?.trigger_config.cron ?? '0 9 * * *'))
  const [intervalSecs, setIntervalSecs] = useState<number>(Number(source?.trigger_config.interval_seconds ?? 600))
  // "9 o'clock" means the person's 9. A schedule that already exists keeps
  // the zone it runs in, so opening the form never moves it.
  const myTimezone = useMemo(() => browserTimezone(), [])
  const [timezone, setTimezone] = useState(
    source?.trigger_type === 'cron' ? scheduleTimezone(source.trigger_config) : myTimezone ?? DEFAULT_TIMEZONE,
  )
  const [materialize, setMaterialize] =
    useState<GoalMaterialize>(source?.materialize ?? 'interesting_only')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const triggerConfig = useMemo<Record<string, unknown>>(() => {
    // Keeps settings the form has no field for.
    const preserved: Record<string, unknown> = source?.trigger_type === triggerType ? source.trigger_config : {}
    if (triggerType === 'cron') {
      const next = { ...preserved, cron: cronExpr.trim() }
      // Leave out a zone the schedule already implies: writing it down would
      // count as a schedule change and reset the next run.
      return source?.trigger_type === 'cron' && scheduleTimezone(preserved) === timezone ? next : { ...next, timezone }
    }
    if (triggerType === 'interval')
      return { ...preserved, interval_seconds: Number(intervalSecs) }
    return { ...preserved }
  }, [source, triggerType, cronExpr, intervalSecs, timezone])

  const submit = async () => {
    setError(null)
    if (!title.trim() || !spec.trim()) {
      setError(t('goals.required'))
      return
    }
    if (!assigneeAgentId) {
      // Goals require a non-null assignee at the schema level
      // (``agent_goals.assignee_agent_id`` is NOT NULL). Catch the
      // empty case here so the error is actionable rather than a
      // server 422.
      setError(t('goals.agentRequired'))
      return
    }
    setSubmitting(true)
    try {
      const input: GoalCreateInput = {
        title: title.trim(),
        spec: spec.trim(),
        trigger_type: triggerType,
        trigger_config: triggerConfig,
        materialize,
        report_room_id: reportRoomId.trim() || null,
      }
      const patch: GoalUpdateInput = {}
      if (goal) {
        // Sending an unchanged schedule would reset next_run_at on the server.
        if (input.title !== goal.title) patch.title = input.title
        if (input.spec !== goal.spec) patch.spec = input.spec
        if (input.materialize !== goal.materialize) patch.materialize = input.materialize
        if (input.report_room_id !== goal.report_room_id) patch.report_room_id = input.report_room_id
        if (triggerType !== goal.trigger_type) {
          patch.trigger_type = triggerType
          patch.trigger_config = triggerConfig
        } else if (JSON.stringify(triggerConfig) !== JSON.stringify(goal.trigger_config)) {
          patch.trigger_config = triggerConfig
        }
      }
      if (onSubmit && !goal) {
        await onSubmit(assigneeAgentId, input)
        if (active.current) onCreated()
        return
      }
      const saved = goal ? await updateGoal(goal.id, patch) : await createGoal(assigneeAgentId, input)
      if (active.current) onCreated(saved)
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (active.current) setSubmitting(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex flex-col gap-1">
        <label htmlFor="goal-title" className="text-caption font-medium text-[var(--color-foreground-muted)]">
          {t('goals.title')}
        </label>
        <Input
          id="goal-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('goals.titlePlaceholder')}
        />
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="goal-assignee" className="text-caption font-medium text-[var(--color-foreground-muted)]">
          {t('goals.agent')}
        </label>
        <Select
          id="goal-assignee"
          value={assigneeAgentId}
          onChange={(e) => setAssigneeAgentId(e.target.value)}
          disabled={Boolean(goal) || roomAgents.length <= 1}
          aria-label={t('goals.pickAgent')}
          aria-required="true"
          data-testid="goal-form-assignee-select"
        >
          {roomAgents.length === 0 && (
            <option value="" disabled>
              {t('goals.noAgents')}
            </option>
          )}
          {roomAgents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
        {roomAgents.length === 1 && (
          <p className="text-caption text-[var(--color-foreground-muted)]">
            {t('goals.singleAgent')}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="goal-spec" className="text-caption font-medium text-[var(--color-foreground-muted)]">
          {t('goals.instructions')}
        </label>
        <Textarea
          id="goal-spec"
          value={spec}
          onChange={(e) => setSpec(e.target.value)}
          placeholder={t('goals.instructionsPlaceholder')}
          rows={4}
        />
      </div>

      <fieldset className="flex flex-col gap-1">
        <legend className="text-badge font-medium text-[var(--color-foreground-muted)]">
          {t('goals.schedule')}
        </legend>
        <div className="flex flex-wrap gap-3 text-caption">
          {(['cron', 'interval', 'manual'] as const).map((choice) => (
            <label key={choice} className="flex min-h-[var(--control-height)] items-center gap-2">
              <input
                type="radio"
                name="trigger"
                value={choice}
                checked={triggerType === choice}
                onChange={() => setTriggerType(choice)}
              />
              {t(choice === 'cron' ? 'goals.cron' : choice === 'interval' ? 'goals.interval' : 'goals.manual')}
            </label>
          ))}
        </div>
        {triggerType === 'cron' && (
          <>
            <Input
              aria-label={t('goals.cron')}
              aria-describedby="goal-schedule-text"
              value={cronExpr}
              onChange={(e) => setCronExpr(e.target.value)}
              placeholder="0 9 * * *"
              className="mt-1 font-mono"
            />
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <p id="goal-schedule-text" className="text-caption text-[var(--color-foreground-muted)]">
                {cronText(t, { cron: cronExpr, timezone })}
              </p>
              {myTimezone && timezone !== myTimezone && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setTimezone(myTimezone)}>
                  {t('goals.useMyTimezone', { timezone: myTimezone })}
                </Button>
              )}
            </div>
          </>
        )}
        {triggerType === 'interval' && (
          <Input
            aria-label={t('goals.interval')}
            type="number"
            value={intervalSecs}
            onChange={(e) => setIntervalSecs(Number(e.target.value))}
            min={60}
            placeholder="600"
            className="mt-1 font-mono"
          />
        )}
      </fieldset>

      <details className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-alt)] p-3">
        <summary className="min-h-[var(--control-sm-height)] cursor-pointer content-center text-caption font-medium text-[var(--color-foreground)]">{t('goals.advanced')}</summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="goal-report-room" className="text-caption font-medium text-[var(--color-foreground-muted)]">{t('goals.reportRoom')}</label>
            <Input
              id="goal-report-room"
              value={reportRoomId}
              onChange={(e) => setReportRoomId(e.target.value)}
              placeholder={t('goals.reportRoomPlaceholder')}
              className="font-mono"
            />
            <p className="text-caption text-[var(--color-foreground-muted)]">{t('goals.reportRoomHelp')}</p>
          </div>
          <fieldset className="flex flex-col gap-1">
            <legend className="text-badge font-medium text-[var(--color-foreground-muted)]">{t('goals.recording')}</legend>
            <label className="flex min-h-[var(--control-height)] items-start gap-2 py-1 text-caption">
              <input type="radio" name="materialize" value="interesting_only" checked={materialize === 'interesting_only'} onChange={() => setMaterialize('interesting_only')} />
              <span><span className="block font-medium">{t('goals.interestingOnly')}</span><span className="text-caption font-normal text-[var(--color-foreground-muted)]">{t('goals.interestingOnlyDescription')}</span></span>
            </label>
            <label className="flex min-h-[var(--control-height)] items-start gap-2 py-1 text-caption">
              <input type="radio" name="materialize" value="full" checked={materialize === 'full'} onChange={() => setMaterialize('full')} />
              <span><span className="block font-medium">{t('goals.full')}</span><span className="text-caption font-normal text-[var(--color-foreground-muted)]">{t('goals.fullDescription')}</span></span>
            </label>
          </fieldset>
        </div>
      </details>

      {error && (
        <p role="alert" className="text-caption font-normal text-[var(--color-destructive)]">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2 border-t border-[var(--color-border)] pt-2">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
          {t('common.cancel')}
        </Button>
        <Button size="sm" onClick={submit} disabled={submitting}>
          {submitting ? t('goals.saving') : goal ? t('common.save') : t('goals.add')}
        </Button>
      </div>
    </div>
  )
}
