/**
 * OverviewPanel — agent identity and quick-glance metadata (#158).
 *
 * First section of the unified AgentSettingsPage. Consolidates
 * information the admin previously had to hunt for across three
 * dialogs + one broken menu item:
 *
 * - Avatar — click to expand the emoji/icon picker inline.
 * - Name  — click-to-edit with blur-commit (persists via
 *   ``updateAgent({name})``).
 * - ID    — displayed as selectable text + Copy button with
 *   "Copied" feedback. Replaces the previous menu-level
 *   ``onCopyId`` handler, which silently swallowed failures in
 *   insecure contexts.
 * - Engine — read-only, with a Change button that opens
 *   ``EngineChangeDialog`` when the caller supports it (#769).
 * - State — read-only.
 *
 * The Copy ID button falls back gracefully when the clipboard API
 * rejects (insecure context, denied permissions): it selects the
 * ID text so the admin can copy it manually, and shows "Clipboard
 * unavailable" in place of "Copied".
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Copy, Check, AlertCircle } from 'lucide-react'
import { EntityAvatar, type AvatarKind } from '@/components/EntityAvatar'
import MasterDesignation from '@/components/agent-settings/MasterDesignation'
import PresenceDot from '@/components/PresenceDot'
import { agentStatusLabel, deriveAgentOnline } from '@/lib/agent-liveness'
import type { Agent, EngineCatalog } from '@/hooks/useAgents'
import type { ConnectionState } from '@/components/agent-settings/ModelConnectionPanel'
import AvatarPickerPanel from '@/components/agent-settings/AvatarPickerPanel'
import EngineChangeDialog, { type EngineChange } from '@/components/agent-settings/EngineChangeDialog'
import MachineChangeDialog from '@/components/agent-settings/MachineChangeDialog'
import { useLocale } from '@/i18n/LocaleProvider'

type CopyState = 'idle' | 'ok' | 'fallback' | 'error'

function connectionSummary(
  agent: Agent,
  state: ConnectionState | null | undefined,
  defaultModel: string | undefined,
  t: ReturnType<typeof useLocale>['t'],
): string {
  if (!state || state.agentId !== agent.id || state.status === 'loading') return t('admin.overview.loadingConnection')
  if (state.status === 'error') return t('admin.overview.connectionUnavailable')
  if (state.config.base_url)
    return t('admin.overview.directSummary', {
      provider: state.config.provider ?? t('admin.overview.noProvider'),
      model: state.config.model ?? t('admin.overview.unknownModel'),
    })
  if (agent.engine === 'pi-cli')
    return t('admin.overview.piSummary', {
      provider: state.config.provider ?? t('admin.overview.noProvider'),
      model: state.config.model ?? t('admin.overview.noModel'),
    })
  return t('admin.overview.codexSummary', {
    model: state.config.model ?? defaultModel ?? t('admin.overview.defaultModel'),
  })
}
// ``loading`` while the catalog fetch is in flight, ``unavailable``
// once it resolves with ``null`` (engine not in the static catalog or
// fetch errored) — lets us hide the dropdowns without flashing an
// empty ``<select>``.
type CatalogState = { kind: 'loading' } | { kind: 'ready'; catalog: EngineCatalog } | { kind: 'unavailable' }

const DEPRECATED_BADGE_CSS =
  'border-[color:color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color:color-mix(in_srgb,var(--color-warning)_8%,transparent)] text-[var(--color-warning)]'

// The `Agent.avatar_kind` column is typed as a loose `string` (it's
// open-ended at the DB layer), but EntityAvatar only understands
// `'emoji' | 'lucide'`. Unknown / missing values fall back to the
// seed-driven initial.
function narrowAvatarKind(raw: string | null | undefined): AvatarKind | null | undefined {
  if (raw === 'emoji' || raw === 'lucide') return raw
  return null
}

interface Props {
  agent: Agent | null
  updateAgent: (
    id: string,
    patch: {
      name?: string
      avatar_kind?: string | null
      avatar_kind_set?: boolean
      avatar_value?: string | null
      avatar_value_set?: boolean
      model?: string | null
      provider?: string | null
      provider_set?: boolean
      model_set?: boolean
      reasoning_effort?: string | null
      reasoning_effort_set?: boolean
      turn_timeout_sec?: number | null
      turn_timeout_sec_set?: boolean
      permission_level?: Agent['permission_level']
      permission_level_set?: boolean
      workspace_tools?: boolean
      workspace_tools_set?: boolean
      can_create_agents?: boolean
      can_create_agents_set?: boolean
      description?: string | null
      description_set?: boolean
    },
  ) => Promise<Agent>
  /** Issue #217 — populate the Model / Reasoning dropdowns. Optional
   *  so existing tests that don't care about config editing keep
   *  passing; when absent, the rows render in read-only fallback. */
  fetchEngineCatalog?: (engine: string) => Promise<EngineCatalog | null>
  /** #769 — both are needed for the engine Change button. */
  changeAgentEngine?: (id: string, change: EngineChange) => Promise<Agent>
  availableEngines?: string[]
  /** #907 — explicit move; the Machine row's Change button needs it. */
  changeAgentMachine?: (id: string, machineId: string, options?: { moveFiles: boolean }) => Promise<Agent>
  /** #907 — "Start again" on a crash-looped agent's reason row. */
  startAgent?: (id: string) => Promise<unknown>
  connectionState?: ConnectionState | null
  /** #716 — latest-turn health row rendered right after the process state. */
  recentTurn?: ReactNode
  section?: 'overview' | 'permissions'
}

// #907 — reasons that call for a machine decision get an action next to them.
const MOVE_REASONS = new Set(['machine_busy', 'machine_removed'])

export default function OverviewPanel({
  agent,
  updateAgent,
  fetchEngineCatalog,
  changeAgentEngine,
  availableEngines,
  changeAgentMachine,
  startAgent,
  connectionState,
  recentTurn,
  section,
}: Props) {
  const { t } = useLocale()
  const [showPicker, setShowPicker] = useState(false)
  const [engineDialogOpen, setEngineDialogOpen] = useState(false)
  const [machineDialogOpen, setMachineDialogOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState(agent?.name ?? '')
  const [nameSaving, setNameSaving] = useState(false)
  const failedName = useRef('')
  const failedDescription = useRef('')
  const retryPermission = useRef<() => void>(() => {})
  const [nameError, setNameError] = useState<string | null>(null)
  // Issue #271 — public-facing self-introduction. Same blur-commit
  // pattern as ``nameDraft`` but with a 200-char cap (mirrors the
  // server-side ``Field(max_length=200)``).
  const [descriptionDraft, setDescriptionDraft] = useState(agent?.description ?? '')
  const [descriptionSaving, setDescriptionSaving] = useState(false)
  const [descriptionError, setDescriptionError] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const idRef = useRef<HTMLSpanElement>(null)

  // #217 — engine config editing. Catalog is fetched per engine on
  // mount; ``configSaving`` gates both <select>s during an in-flight
  // updateAgent so a fat-fingered double-click can't race two PUTs.
  const [catalogState, setCatalogState] = useState<CatalogState>({ kind: 'loading' })
  const [configSaving, setConfigSaving] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)
  // Issue #493 — per-agent turn timeout (seconds). Blur-commit like
  // ``nameDraft``; empty clears back to the global default. A dedicated
  // error state keeps the range-validation message in its own row.
  const [turnTimeoutDraft, setTurnTimeoutDraft] = useState(
    agent?.turn_timeout_sec != null ? String(agent.turn_timeout_sec) : '',
  )
  const [turnTimeoutError, setTurnTimeoutError] = useState<string | null>(null)

  // Re-seed the name draft whenever the target agent changes so the
  // input reflects the new agent's current name.
  useEffect(() => {
    setNameDraft(agent?.name ?? '')
    setNameError(null)
  }, [agent?.id, agent?.name])

  // Mirror the name-draft re-seeding for description.
  useEffect(() => {
    setDescriptionDraft(agent?.description ?? '')
    setDescriptionError(null)
  }, [agent?.id, agent?.description])

  // Auto-clear copy feedback after 2 seconds. Depends on the
  // transitioning state so each new click resets the timer.
  useEffect(() => {
    if (copyState === 'idle') return
    const t = setTimeout(() => setCopyState('idle'), 2000)
    return () => clearTimeout(t)
  }, [copyState])

  // #217 — catalog fetch runs whenever we switch to a different agent
  // OR its engine changes. ``cancelled`` guards against an out-of-order
  // resolve if the admin opens the dialog, closes it, and re-opens on
  // another engine before the first fetch resolved.
  const agentEngine = agent?.engine ?? null
  useEffect(() => {
    if (!agentEngine || !fetchEngineCatalog) {
      setCatalogState({ kind: 'unavailable' })
      return
    }
    let cancelled = false
    setCatalogState({ kind: 'loading' })
    setConfigError(null)
    fetchEngineCatalog(agentEngine)
      .then((cat) => {
        if (cancelled) return
        setCatalogState(cat ? { kind: 'ready', catalog: cat } : { kind: 'unavailable' })
      })
      .catch(() => {
        if (!cancelled) setCatalogState({ kind: 'unavailable' })
      })
    return () => {
      cancelled = true
    }
  }, [agentEngine, fetchEngineCatalog])

  if (!agent) {
    return (
      <div
        className="flex h-full items-center justify-center text-caption font-medium text-[var(--color-foreground-subtle)]"
        data-testid="overview-panel-empty"
      >
        {t('admin.overview.noAgent')}
      </div>
    )
  }

  const machineOffline = agent.machine_online === false
  const canChangeEngine = !!changeAgentEngine && (availableEngines ?? []).some((engine) => engine !== agent.engine)
  const agentOnline = deriveAgentOnline(agent.actual_state, { machineOffline })
  const rawDisplayState = agentStatusLabel(agent.actual_state, { machineOffline })
  const stateLabels: Record<string, string> = {
    unreachable: t('admin.agentSettings.state.unreachable'),
    unknown: t('admin.agentSettings.state.unknown'),
    running: t('admin.agentSettings.state.running'),
    starting: t('admin.agentSettings.state.starting'),
    stopping: t('admin.agentSettings.state.stopping'),
    stopped: t('admin.agentSettings.state.stopped'),
    idle: t('admin.agentSettings.state.idle'),
    pending: t('admin.agentSettings.state.pending'),
    crashed: t('admin.agentSettings.state.crashed'),
    failed: t('admin.agentSettings.state.failed'),
  }
  const displayState = stateLabels[rawDisplayState] ?? rawDisplayState

  const commitName = async (value = nameDraft) => {
    const trimmed = value.trim()
    if (trimmed === agent.name || trimmed === '') {
      setNameDraft(agent.name)
      setNameError(null)
      return
    }
    setNameSaving(true)
    setNameError(null)
    try {
      await updateAgent(agent.id, { name: trimmed })
    } catch (e) {
      failedName.current = trimmed
      setNameError(e instanceof Error ? e.message : String(e))
      setNameDraft(agent.name) // rollback on failure
    }
    setNameSaving(false)
  }

  // #271 — description blur-commit. Empty input clears the column on
  // the server (description=null + description_set=true) so the admin
  // can remove an outdated introduction. Pre-trim so trailing
  // whitespace doesn't cause a no-op PUT loop.
  const commitDescription = async (value = descriptionDraft) => {
    const stored = agent.description ?? ''
    const trimmed = value.trim()
    if (trimmed === stored.trim()) {
      // No-op: avoid hitting the server when the user just blurred the
      // field without changing it.
      return
    }
    setDescriptionSaving(true)
    setDescriptionError(null)
    try {
      await updateAgent(agent.id, {
        description: trimmed === '' ? null : trimmed,
        description_set: true,
      })
    } catch (e) {
      failedDescription.current = trimmed
      setDescriptionError(e instanceof Error ? e.message : String(e))
      setDescriptionDraft(agent.description ?? '') // rollback on failure
    }
    setDescriptionSaving(false)
  }

  // #493 — commit the turn timeout on blur. Empty input clears the
  // override (null + _set). #892 — it is an idle limit (no activity for this
  // long stops the turn; active work runs on). The API enforces the numeric
  // range (30 .. 86400) and returns 422, surfaced via ``turnTimeoutError``.
  const handleTurnTimeoutCommit = async () => {
    const trimmed = turnTimeoutDraft.trim()
    const nextVal = trimmed === '' ? null : Number(trimmed)
    if (nextVal !== null && (!Number.isInteger(nextVal) || nextVal <= 0)) {
      setTurnTimeoutError(t('admin.overview.timeoutInvalid'))
      return
    }
    if ((agent.turn_timeout_sec ?? null) === nextVal) {
      setTurnTimeoutError(null)
      return
    }
    setConfigSaving(true)
    setTurnTimeoutError(null)
    try {
      await updateAgent(agent.id, {
        turn_timeout_sec: nextVal,
        turn_timeout_sec_set: true,
      })
    } catch (e) {
      setTurnTimeoutError(e instanceof Error ? e.message : String(e))
    }
    setConfigSaving(false)
  }

  // #309 — permission tier is a small enum: ``restricted`` | ``standard``
  // | ``trusted`` (or null = adapter default = standard). Same blur-
  // commit shape as ``handleReasoningChange``; the API layer enforces
  // admin-only mutation, so this handler stays UI-side simple.
  const handlePermissionLevelChange = async (raw: string) => {
    if (raw !== '' && raw !== 'trusted' && raw !== 'restricted' && raw !== 'standard') return
    const nextVal = raw === '' ? null : raw
    if ((agent.permission_level ?? null) === nextVal) return
    setConfigSaving(true)
    setConfigError(null)
    try {
      await updateAgent(agent.id, {
        permission_level: nextVal,
        permission_level_set: true,
      })
    } catch (e) {
      retryPermission.current = () => void handlePermissionLevelChange(raw)
      setConfigError(e instanceof Error ? e.message : String(e))
    }
    setConfigSaving(false)
  }

  // #938 — the two workspace-tool switches save on change, like the tier.
  const handleWorkspaceFlag = async (field: 'workspace_tools' | 'can_create_agents', value: boolean) => {
    setConfigSaving(true)
    setConfigError(null)
    try {
      await updateAgent(agent.id, { [field]: value, [`${field}_set`]: true })
    } catch (e) {
      retryPermission.current = () => void handleWorkspaceFlag(field, value)
      setConfigError(e instanceof Error ? e.message : String(e))
    }
    setConfigSaving(false)
  }

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(agent.id)
      setCopyState('ok')
    } catch {
      // Fallback: select the ID span so the admin can ⌘/Ctrl+C.
      const el = idRef.current
      if (el && window.getSelection) {
        const sel = window.getSelection()
        const range = document.createRange()
        range.selectNodeContents(el)
        sel?.removeAllRanges()
        sel?.addRange(range)
      }
      setCopyState('fallback')
    }
  }

  const rowsClass =
    'grid grid-cols-1 items-center gap-x-2 text-caption @lg:grid-cols-[11rem_minmax(0,1fr)] [&>dt]:pt-3 [&>dt]:font-medium [&>dd]:min-w-0 [&>dd]:border-b [&>dd]:border-[var(--color-border-subtle)] [&>dd]:py-[var(--agent-setting-inset-y)] @lg:[&>dt]:py-[var(--agent-setting-inset-y)] @lg:[&>dd]:flex-wrap @lg:[&>dd]:min-h-[var(--agent-setting-row-height)] @lg:[&>dd]:content-center'
  return (
    <div className="@container" data-testid="overview-panel">
      <div hidden={section === 'permissions'}>
        <div className="agent-setting-row grid items-center gap-2 border-b border-[var(--color-border-subtle)] py-[var(--agent-setting-inset-y)] @lg:grid-cols-[11rem_1fr]">
          <span className="text-caption font-medium">{t('agentSetup.icon')}</span>
          <button
            type="button"
            onClick={() => setShowPicker((v) => !v)}
            aria-expanded={showPicker}
            aria-label={t('admin.overview.changeAvatar')}
            data-testid="overview-avatar-trigger"
            className="w-fit rounded-full ring-offset-2 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
          >
            <EntityAvatar
              id={agent.id}
              name={agent.name}
              kind="agent"
              engine={agent.engine}
              size="lg"
              avatarKind={narrowAvatarKind(agent.avatar_kind)}
              avatarValue={agent.avatar_value}
            />
          </button>
        </div>
        <div className="agent-setting-row grid items-center gap-2 border-b border-[var(--color-border-subtle)] py-[var(--agent-setting-inset-y)] @lg:grid-cols-[11rem_1fr]">
          <label className="text-caption font-medium" htmlFor="agent-settings-name">
            {t('agentSetup.name')}
          </label>
          <div className="min-w-0 space-y-1">
            <Input
              id="agent-settings-name"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => void commitName()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  ;(e.currentTarget as HTMLInputElement).blur()
                } else if (e.key === 'Escape') {
                  setNameDraft(agent.name)
                  const input = e.currentTarget
                  queueMicrotask(() => input.blur())
                }
              }}
              disabled={nameSaving}
              aria-label={t('admin.overview.agentName')}
              data-testid="overview-name-input"
              className="text-body font-medium"
            />
            {nameError ? (
              <div
                className="flex items-center gap-1 text-caption text-[var(--color-warning)]"
                role="alert"
                data-testid="overview-name-error"
              >
                <AlertCircle className="h-3 w-3" aria-hidden="true" />
                {nameError}
                <Button variant="link" size="sm" onClick={() => void commitName(failedName.current)}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : null}

            {nameSaving && (
              <span role="status" className="text-caption">
                {t('admin.manifest.saving')}
              </span>
            )}
          </div>
        </div>
        <div className="agent-setting-row grid items-center gap-2 border-b border-[var(--color-border-subtle)] py-[var(--agent-setting-inset-y)] @lg:grid-cols-[11rem_1fr]">
          <label className="text-caption font-medium" htmlFor="agent-settings-description">
            {t('agentSetup.description')}
          </label>
          <div className="min-w-0 space-y-1">
            <Textarea
              id="agent-settings-description"
              value={descriptionDraft}
              onChange={(e) => setDescriptionDraft(e.target.value)}
              onBlur={() => void commitDescription()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDescriptionDraft(agent.description ?? '')
                  const input = e.currentTarget
                  queueMicrotask(() => input.blur())
                }
              }}
              disabled={descriptionSaving}
              maxLength={200}
              rows={2}
              placeholder={t('admin.overview.descriptionPlaceholder')}
              aria-label={t('admin.overview.agentDescription')}
              data-testid="overview-description-input"
              className="min-h-20"
            />
            <div className="flex items-start justify-between gap-3 text-badge text-[var(--color-foreground-subtle)]">
              <span>{t('admin.overview.descriptionVisibility')}</span>
              <span className="shrink-0" data-testid="overview-description-counter">
                {descriptionDraft.length}/200
              </span>
            </div>
            {/* #644 — every agent now receives the room roster, so this
              line is what teammates' models read when deciding whom to
              ask. An empty one leaves them a bare name to guess from,
              which is a misrouting risk rather than an error — hence
              caution orange (DESIGN.md §2: warning is heads-up, danger
              is destructive) and no icon, keeping it quieter than the
              error row below. */}
            {descriptionDraft.trim() === '' ? (
              <div className="text-caption text-[var(--color-warning)]" data-testid="overview-description-empty-hint">
                {t('admin.overview.descriptionEmpty')}
              </div>
            ) : null}
            {descriptionSaving && (
              <span role="status" className="text-caption">
                {t('admin.manifest.saving')}
              </span>
            )}
            {descriptionError ? (
              <div
                className="flex items-center gap-1 text-caption text-[var(--color-warning)]"
                role="alert"
                data-testid="overview-description-error"
              >
                <AlertCircle className="h-3 w-3" aria-hidden="true" />
                {descriptionError}
                <Button variant="link" size="sm" onClick={() => void commitDescription(failedDescription.current)}>
                  {t('common.retry')}
                </Button>
              </div>
            ) : null}
          </div>
        </div>

        {/* Inline avatar picker — only visible when the admin clicks
          the avatar. AvatarPickerPanel fires onDone on Save or
          Cancel; we collapse the picker afterwards. */}
        {showPicker ? (
          <AvatarPickerPanel agent={agent} updateAgent={updateAgent} onDone={() => setShowPicker(false)} />
        ) : null}

        <h3 className="mt-8 border-b border-[var(--color-border)] pb-3 text-section font-semibold">
          {t('agentSetup.environment')}
        </h3>
        <dl className={rowsClass}>
          <dt className="text-[var(--color-foreground-muted)]">ID</dt>
          <dd className="flex items-center gap-2 min-w-0">
            <span
              ref={idRef}
              className="font-mono text-badge text-[var(--color-foreground)] bg-[var(--color-surface-alt)] rounded-[var(--radius-xs)] border border-[var(--color-border)] px-2 py-1 truncate"
              data-testid="overview-id-text"
            >
              {agent.id}
            </span>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => void handleCopyId()}
              title={t('admin.overview.copyId')}
              aria-label={t('admin.overview.copyId')}
              data-testid="overview-copy-id"
            >
              {copyState === 'ok' ? (
                <Check className="h-4 w-4 text-[var(--color-success)]" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </Button>
            {copyState === 'ok' ? (
              <span className="text-badge text-[var(--color-success)]" data-testid="overview-copy-feedback">
                {t('admin.overview.copied')}
              </span>
            ) : copyState === 'fallback' ? (
              <span className="text-badge text-[var(--color-foreground-muted)]" data-testid="overview-copy-feedback">
                {t('admin.overview.clipboardUnavailable')}
              </span>
            ) : null}
          </dd>

          <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.engine')}</dt>
          <dd className="flex items-center gap-2 text-[var(--color-foreground)]">
            <span>{agent.engine}</span>
            {canChangeEngine ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEngineDialogOpen(true)}
                data-testid="overview-change-engine"
              >
                {t('admin.overview.changeEngine')}
              </Button>
            ) : null}
            {catalogState.kind === 'ready' && catalogState.catalog.deprecated ? (
              <Badge
                variant="outline"
                className={DEPRECATED_BADGE_CSS}
                title={catalogState.catalog.deprecation_note ?? undefined}
              >
                {t('admin.overview.deprecated')}
              </Badge>
            ) : null}
          </dd>

          <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.machine')}</dt>
          <dd
            className="flex flex-wrap items-center gap-2 text-[var(--color-foreground)]"
            data-testid="overview-machine"
          >
            {agent.placed_on_machine_id ? (
              <>
                <span className="min-w-0 break-words">
                  {agent.placement?.machine_name ?? agent.placed_on_machine_id}
                </span>
                <span className="text-caption font-medium text-[var(--color-foreground-muted)]">
                  · {machineOffline ? t('admin.overview.machineOffline') : t('admin.overview.machineOnline')}
                </span>
              </>
            ) : (
              <span className="text-[var(--color-foreground-muted)]">{t('admin.overview.machineNone')}</span>
            )}
            {changeAgentMachine ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setMachineDialogOpen(true)}
                data-testid="overview-change-machine"
              >
                {agent.placed_on_machine_id ? t('admin.overview.changeMachine') : t('admin.overview.chooseMachine')}
              </Button>
            ) : null}
          </dd>

          {(agent.engine === 'pi-cli' || agent.engine === 'codex-cli') && (
            <>
              <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.connection')}</dt>
              <dd data-testid="overview-connection-summary">
                {connectionSummary(
                  agent,
                  connectionState,
                  catalogState.kind === 'ready' ? catalogState.catalog.default_model : undefined,
                  t,
                )}
              </dd>
            </>
          )}

          {/* #493 — Per-agent idle limit (seconds, #892). Blank = global default.
            Engine-agnostic, so it renders for every agent (outside the
            catalog-gated Model/Reasoning block). Blur-commits; the range is
            validated server-side and a 422 surfaces in ``turnTimeoutError``. */}
          <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.turnTimeout')}</dt>
          <dd>
            <Input
              type="number"
              inputMode="numeric"
              min={30}
              step={10}
              value={turnTimeoutDraft}
              onChange={(e) => setTurnTimeoutDraft(e.target.value)}
              onBlur={() => void handleTurnTimeoutCommit()}
              disabled={configSaving}
              placeholder={t('admin.overview.default')}
              aria-label={t('admin.overview.timeoutLabel')}
              data-testid="overview-turn-timeout-input"
            />
            {turnTimeoutError ? (
              <div
                className="mt-1 flex items-center gap-1 text-caption text-[var(--color-warning)]"
                role="alert"
                data-testid="overview-turn-timeout-error"
              >
                <AlertCircle className="h-3 w-3" aria-hidden="true" />
                {turnTimeoutError}
                {turnTimeoutError !== t('admin.overview.timeoutInvalid') && (
                  <Button variant="link" size="sm" onClick={() => void handleTurnTimeoutCommit()}>
                    {t('common.retry')}
                  </Button>
                )}
              </div>
            ) : (
              <p className="mt-1 text-caption text-[var(--color-foreground-muted)]">
                {t('admin.overview.timeoutHelp')}
              </p>
            )}
          </dd>
        </dl>
      </div>
      <div hidden={section === 'overview'}>
        <dl className={rowsClass}>
          <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.permission')}</dt>
          <dd>
            <Select
              value={agent.permission_level ?? ''}
              onChange={(e) => void handlePermissionLevelChange(e.target.value)}
              disabled={configSaving}
              aria-label={t('admin.overview.permissionTier')}
              data-testid="overview-permission-select"
            >
              <option value="">{t('admin.overview.permissionDefault')}</option>
              <option value="restricted">{t('admin.overview.permissionRestricted')}</option>
              <option value="standard">
                {agent.engine === 'pi-cli'
                  ? t('agentSetup.piStandardPermission')
                  : t('admin.overview.permissionStandard')}
              </option>
              <option value="trusted">{t('admin.overview.permissionTrusted')}</option>
            </Select>
            {agent.engine === 'pi-cli' && (
              <p className="mt-1 text-caption text-[var(--color-foreground-muted)]">
                {t('agentSetup.piPermissionHint')}
              </p>
            )}
            {configError && (
              <p role="alert" data-testid="overview-config-error">
                {configError}
                <Button variant="link" size="sm" onClick={() => retryPermission.current()}>
                  {t('common.retry')}
                </Button>
              </p>
            )}
            {agent.permission_level === 'trusted' ? (
              <p
                className="mt-1 text-badge text-[var(--color-foreground-muted)]"
                data-testid="overview-permission-trusted-warning"
              >
                {t('admin.overview.trustedWarning')}
              </p>
            ) : null}
          </dd>

          {/* #938 — workspace tools act with the rights of the person who
            wrote to the agent; hiring proposals still need an admin. */}
          <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.workspaceTools')}</dt>
          <dd className="space-y-2">
            <div className="flex items-start gap-3">
              <input
                id={`${agent.id}-workspace-tools`}
                type="checkbox"
                checked={agent.workspace_tools ?? false}
                onChange={(e) => void handleWorkspaceFlag('workspace_tools', e.target.checked)}
                disabled={configSaving}
                aria-describedby={`${agent.id}-workspace-tools-hint`}
                data-testid="overview-workspace-tools"
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]"
              />
              <div className="min-w-0 space-y-1">
                <label htmlFor={`${agent.id}-workspace-tools`} className="text-[var(--color-foreground)]">
                  {t('admin.overview.workspaceToolsLabel')}
                </label>
                <p
                  id={`${agent.id}-workspace-tools-hint`}
                  className="text-caption text-[var(--color-foreground-muted)]"
                >
                  {t('admin.overview.workspaceToolsHint')}
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <input
                id={`${agent.id}-can-create-agents`}
                type="checkbox"
                checked={agent.can_create_agents ?? false}
                onChange={(e) => void handleWorkspaceFlag('can_create_agents', e.target.checked)}
                disabled={configSaving || !(agent.workspace_tools ?? false)}
                aria-describedby={`${agent.id}-can-create-agents-hint`}
                data-testid="overview-can-create-agents"
                className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]"
              />
              <div className="min-w-0 space-y-1">
                <label htmlFor={`${agent.id}-can-create-agents`} className="text-[var(--color-foreground)]">
                  {t('admin.overview.canCreateAgentsLabel')}
                </label>
                <p
                  id={`${agent.id}-can-create-agents-hint`}
                  className="text-caption text-[var(--color-foreground-muted)]"
                >
                  {t('admin.overview.canCreateAgentsHint')}
                </p>
              </div>
            </div>
          </dd>
        </dl>
      </div>
      <div hidden={section === 'permissions'}>
        <dl className={rowsClass}>
          <MasterDesignation agent={agent} updateAgent={updateAgent} />

          <dt className="text-[var(--color-foreground-muted)]">{t('admin.overview.state')}</dt>
          <dd className="flex items-center gap-2">
            <PresenceDot variant="agent" online={agentOnline} agentState={displayState} />
            <span className="text-[var(--color-foreground)]">{displayState}</span>
          </dd>
          {agent.unavailable_reason ? (
            <dd className="col-span-full" data-testid="overview-unavailable-reason">
              <div
                role="status"
                className={`flex gap-2 rounded-[var(--radius-md)] border p-3 text-caption text-[var(--color-foreground)] ${
                  agent.unavailable_reason.code === 'crash_loop'
                    ? 'border-[var(--color-danger)] bg-[var(--color-danger-soft)]'
                    : 'border-[var(--color-warning)] bg-[var(--color-warning-soft)]'
                }`}
              >
                <AlertCircle
                  className={`mt-0.5 h-4 w-4 shrink-0 ${agent.unavailable_reason.code === 'crash_loop' ? 'text-[var(--color-danger)]' : 'text-[var(--color-warning)]'}`}
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-2">
                  <p className="whitespace-pre-wrap break-words">{agent.unavailable_reason.message}</p>
                  {(agent.unavailable_reason.code === 'crash_loop' && startAgent) ||
                  (MOVE_REASONS.has(agent.unavailable_reason.code) && changeAgentMachine) ? (
                    <div className="flex flex-wrap gap-2">
                      {agent.unavailable_reason.code === 'crash_loop' && startAgent ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            void startAgent(agent.id).catch(() => {})
                          }}
                          data-testid="overview-reason-start"
                        >
                          {t('admin.overview.unavailable.crashLoopAction')}
                        </Button>
                      ) : null}
                      {MOVE_REASONS.has(agent.unavailable_reason.code) && changeAgentMachine ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setMachineDialogOpen(true)}
                          data-testid="overview-reason-move"
                        >
                          {t('admin.overview.unavailable.moveAction')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </dd>
          ) : null}
          {recentTurn}
        </dl>
      </div>
      {configSaving && (
        <p role="status" className="text-caption">
          {t('admin.manifest.saving')}
        </p>
      )}
      {canChangeEngine ? (
        <EngineChangeDialog
          open={engineDialogOpen}
          onOpenChange={setEngineDialogOpen}
          currentEngine={agent.engine}
          engines={availableEngines ?? []}
          fetchEngineCatalog={fetchEngineCatalog}
          onSubmit={async (change) => {
            await changeAgentEngine!(agent.id, change)
          }}
        />
      ) : null}
      {changeAgentMachine ? (
        <MachineChangeDialog
          open={machineDialogOpen}
          onOpenChange={setMachineDialogOpen}
          agentId={agent.id}
          agentName={agent.name}
          engine={agent.engine}
          trusted={agent.permission_level === 'trusted'}
          currentMachineId={agent.placed_on_machine_id ?? null}
          currentMachineName={
            agent.placed_on_machine_id ? (agent.placement?.machine_name ?? agent.placed_on_machine_id) : null
          }
          onSubmit={async (machineId, options) => {
            await changeAgentMachine(agent.id, machineId, options)
          }}
        />
      ) : null}
    </div>
  )
}
