import { useEffect, useMemo, useState } from 'react'
import { ChevronUp, MessageSquarePlus, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Agent, AvailableEngine, EngineCatalog, useAgents } from '@/hooks/useAgents'
import type { Room, RoomsStatus } from '@/hooks/useRooms'
import { useLocale } from '@/i18n/LocaleProvider'
import { extractEngineVersion, unsupportedEngineVersionWarning } from '@/lib/engineVersion'
import { applyEndpoint, storeEndpointCredential, type DiscoveredModel } from '@/lib/engineEndpoints'
import { uuid } from '@/lib/federationApi'
import { compatibleReasoning, reasoningLevelsFor } from '@/lib/engineReasoning'
import CodexLoginStatus from '@/components/agent-settings/CodexLoginStatus'
import EngineSetupHint from '@/components/agent-settings/EngineSetupHint'
import CreateAgentEndpointSection, { emptyEndpointDraft, endpointDraftReady, type EndpointDraft } from '@/components/CreateAgentEndpointSection'

/** What the caller needs to decide where the person goes next. */
export interface CreatedAgentOutcome {
  /** Shared rooms the agent joined, besides its own conversation. */
  roomIds: string[]
  /** The agent exists but its API key was not stored: settings has to finish it. */
  keyFailed: boolean
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  machineId: string
  machineName: string
  /** The machine is the computer this browser runs on, so call it that. */
  thisComputer?: boolean
  /** Online machines to choose from; omitted when the caller fixes the machine. */
  machineOptions?: Array<{ id: string; name: string }>
  onMachineChange?: (machineId: string) => void
  enginesLoading?: boolean
  /** The machine's engines could not be read, which is not "none installed". */
  enginesFailed?: boolean
  engines: Array<{ engine: string; version?: string | null; auth_status?: string | null }>
  availableEngines: AvailableEngine[]
  projects: Array<{ id: string; name: string }>
  roomsByProject: Record<string, Room[]>
  roomsStatus?: RoomsStatus
  onRetryRooms?: () => Promise<void>
  /** Rooms checked when the dialog opens, e.g. the room it was opened from. */
  initialRoomIds?: string[]
  /** Reads the machine's engines again: after a failure, or once "Detect again" found one (#902). */
  onReloadEngines?: () => void
  createAgent: ReturnType<typeof useAgents>['createAgent']
  fetchEngineCatalog: ReturnType<typeof useAgents>['fetchEngineCatalog']
  onCreated: (agent: Agent, outcome: CreatedAgentOutcome) => void
}

const ENGINE_LABELS: Record<string, string> = {
  'pi-cli': 'Pi', 'codex-cli': 'Codex', 'claude-code': 'Claude Code',
  'gemini-cli': 'Gemini CLI', openai: 'OpenAI API', anthropic: 'Anthropic API',
}
const PERMISSION_LABELS = {
  restricted: 'agentSetup.permissionRestrictedShort',
  standard: 'agentSetup.permissionStandardShort',
  trusted: 'agentSetup.permissionTrustedShort',
} as const
const selectCSS = 'h-[var(--control-height)]'

/** A signed-in engine first, then Codex, which needs only a sign-in, then the
 *  rest, which ask for a provider and model. Deprecated engines come last. */
export function defaultEngine(engines: Props['engines'], deprecated: ReadonlySet<string>): string {
  const rank = ({ engine, auth_status }: Props['engines'][number]) =>
    deprecated.has(engine) ? 3
      : auth_status && !['none', 'unknown'].includes(auth_status) ? 0
        : engine === 'codex-cli' ? 1 : 2
  return [...engines].sort((a, b) => rank(a) - rank(b))[0]?.engine ?? ''
}

/**
 * One screen (AGT-14): a name is all a working setup needs. The rest is a
 * summary line that "Change" opens; whatever still needs the person (sign-in,
 * a provider, a machine to choose) shows without opening it.
 */
export default function CreateAgentDialog({ open, onOpenChange, machineId, machineName, thisComputer = false, machineOptions, onMachineChange, enginesLoading = false, enginesFailed = false, engines, availableEngines, projects, roomsByProject, roomsStatus = 'ready', onRetryRooms, initialRoomIds, onReloadEngines, createAgent, fetchEngineCatalog, onCreated }: Props) {
  const { locale, t } = useLocale()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [agentName, setAgentName] = useState('')
  const [requestId, setRequestId] = useState(uuid)
  const [description, setDescription] = useState('')
  const [instructions, setInstructions] = useState('')
  const [permission, setPermission] = useState<'restricted' | 'standard' | 'trusted'>('standard')
  const [agentEngine, setAgentEngine] = useState('')
  const [agentModel, setAgentModel] = useState('')
  const [agentProvider, setAgentProvider] = useState('')
  const [agentReasoning, setAgentReasoning] = useState('')
  const [agentCatalog, setAgentCatalog] = useState<EngineCatalog | null>(null)
  const [endpointDraft, setEndpointDraft] = useState<EndpointDraft>(() => emptyEndpointDraft(''))
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[]>([])
  const [agentRooms, setAgentRooms] = useState<Set<string>>(new Set())
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createdAgent, setCreatedAgent] = useState<Agent | null>(null)
  const validPiProvider = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(agentProvider)
  const endpointActive = agentEngine === 'pi-cli' && endpointDraft.enabled
  const providerRequired = agentEngine === 'pi-cli'
  const engineMetadataById = useMemo(() => new Map(availableEngines.map(engine => [engine.engine, engine])), [availableEngines])
  const selectedAgentEngineMeta = engineMetadataById.get(agentEngine)
  const deprecatedEngines = useMemo(() => new Set(availableEngines.filter(engine => engine.deprecated).map(engine => engine.engine)), [availableEngines])
  const selectableRooms = projects.flatMap(project => (roomsByProject[project.id] ?? []).filter(room => !room.is_dm))
  // An initial room can be a DM or one that is not listed; only listed rooms are joinable.
  const joinedRooms = selectableRooms.filter(room => agentRooms.has(room.id))

  useEffect(() => {
    if (!open) return
    setDetailsOpen(false); setAgentName(''); setDescription(''); setInstructions(''); setPermission('standard')
    setAgentEngine(defaultEngine(engines, deprecatedEngines)); setAgentRooms(new Set(initialRoomIds))
    setAgentProvider(''); setAgentModel(''); setAgentReasoning('')
    setEndpointDraft(emptyEndpointDraft('')); setDiscoveredModels([])
    setCreateError(null); setCreatedAgent(null)
    setRequestId(uuid())
    // Start a fresh draft for each opening; machine refreshes and switching
    // machines in the picker must not erase edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Engines arrive per machine; keep the selection valid when the list changes.
  useEffect(() => {
    // While another machine's list is on its way (or failed), an empty list
    // says nothing; resetting here would drop the provider and model typed.
    if (!open || enginesLoading || enginesFailed) return
    setAgentEngine(current => engines.some(e => e.engine === current) ? current : defaultEngine(engines, deprecatedEngines))
  }, [open, engines, enginesLoading, enginesFailed, deprecatedEngines])

  // The room this was opened from could not be loaded: show where to retry
  // instead of quietly creating the agent outside it.
  const roomsUnavailable = roomsStatus === 'error' && agentRooms.size > 0
  useEffect(() => { if (open && roomsUnavailable) setDetailsOpen(true) }, [open, roomsUnavailable])
  // Until the list arrives, that room cannot be told from one that is gone.
  const roomsPending = (roomsStatus === 'idle' || roomsStatus === 'loading')
    && [...agentRooms].some(id => !selectableRooms.some(room => room.id === id))

  useEffect(() => {
    setAgentProvider(''); setEndpointDraft(emptyEndpointDraft(agentEngine)); setDiscoveredModels([])
    setAgentModel(''); setAgentReasoning(''); setAgentCatalog(null)
    if (!agentEngine) return
    let cancelled = false
    fetchEngineCatalog(agentEngine).then(catalog => { if (!cancelled) setAgentCatalog(catalog) })
      .catch(() => { if (!cancelled) setAgentCatalog(null) })
    return () => { cancelled = true }
  }, [agentEngine, fetchEngineCatalog])

  const agentReasoningLevels = useMemo(() => reasoningLevelsFor(agentCatalog, agentModel), [agentCatalog, agentModel])
  function changeModel(model: string) {
    setAgentModel(model)
    setAgentReasoning(current => compatibleReasoning(agentCatalog, model, current) ?? '')
  }
  const rawVersionWarning = agentCatalog?.engine === agentEngine
    ? unsupportedEngineVersionWarning(agentEngine, engines.find(e => e.engine === agentEngine)?.version, agentCatalog.supported_versions)
    : null
  const detectedVersion = extractEngineVersion(engines.find(e => e.engine === agentEngine)?.version)
  const requiredVersions = agentCatalog?.supported_versions ?? []
  const agentEngineVersionWarning = rawVersionWarning && locale === 'ko' && detectedVersion
    ? t('admin.machines.versionWarning', { engine: agentEngine, version: detectedVersion,
        required: requiredVersions.length === 1 ? requiredVersions[0] : t('admin.machines.oneOfVersions', { versions: requiredVersions.join(', ') }) })
    : rawVersionWarning
  const reasoningLabel = (level: string) => ({
    minimal: t('admin.machines.reasoning.minimal'), low: t('admin.machines.reasoning.low'),
    medium: t('admin.machines.reasoning.medium'), high: t('admin.machines.reasoning.high'),
    xhigh: t('admin.machines.reasoning.xhigh'), max: t('admin.machines.reasoning.max'), ultra: t('admin.machines.reasoning.ultra'),
  }[level] ?? level)
  const basicsReady = !!agentName.trim() && !!machineId
  const modelReady = engines.some(e => e.engine === agentEngine)
    && (!providerRequired || (validPiProvider && !!agentModel.trim()))
    && (!endpointActive || endpointDraftReady(endpointDraft, agentModel))
  const ready = basicsReady && modelReady && !roomsPending
  const signInEngine = agentEngine === 'codex-cli'
  const modelLabel = agentModel.trim()
    ? agentCatalog?.models.find(model => model.id === agentModel)?.label ?? agentModel.trim()
    : providerRequired ? null : t('agentSetup.defaultModel')
  const summary = [
    ENGINE_LABELS[agentEngine] ?? agentEngine,
    modelLabel,
    agentReasoning ? reasoningLabel(agentReasoning) : null,
    thisComputer ? t('agentSetup.thisComputer') : machineName,
    t(PERMISSION_LABELS[permission]),
    joinedRooms.length === 1 ? t('agentSetup.joinsRoom', { room: joinedRooms[0].name })
      : joinedRooms.length > 1 ? t('agentSetup.joinsRooms', { count: joinedRooms.length }) : null,
  ].filter(Boolean).join(' · ')

  const finish = (agent: Agent, keyFailed: boolean) => {
    onOpenChange(false)
    onCreated(agent, { roomIds: joinedRooms.map(room => room.id), keyFailed })
  }
  async function handleCreateAgent() {
    if (!ready || creating || createdAgent) return
    setCreating(true); setCreateError(null)
    try {
      const model = agentModel.trim()
      const created: Agent = await createAgent({
        name: agentName.trim(), engine: agentEngine, machine_id: machineId,
        request_id: requestId,
        rooms: joinedRooms.map(room => room.id),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(instructions.trim() ? { agents_md: instructions.trim() } : {}),
        ...(permission !== 'standard' ? { permission_level: permission } : {}),
        ...(providerRequired ? { provider: agentProvider } : {}),
        ...(model ? { model } : {}),
        ...(agentReasoning ? { reasoning_effort: agentReasoning } : {}),
        ...(endpointActive ? { endpoint: { base_url: endpointDraft.baseUrl, api_protocol: endpointDraft.protocol } } : {}),
      })
      setCreatedAgent(created)
      if (endpointActive && endpointDraft.auth === 'key') {
        try {
          const credentialRef = await storeEndpointCredential(created.id, endpointDraft.apiKey)
          await applyEndpoint(created.id, { provider: agentProvider, model,
            base_url: endpointDraft.baseUrl, api_protocol: endpointDraft.protocol, credential_ref: credentialRef })
        } catch (error) {
          setCreateError(t('admin.machines.agentKeyError', { error: error instanceof Error ? error.message : String(error) }))
          return
        }
      }
      finish(created, false)
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error))
      // The refused setting may be one the summary line hides.
      setDetailsOpen(true)
    } finally { setCreating(false) }
  }

  return (
    <Dialog open={open} onOpenChange={next => {
      if (creating) return
      // The agent exists: closing leads to its settings too, or it would be
      // left without a key and made a second time.
      if (createdAgent && !next) finish(createdAgent, true)
      else onOpenChange(next)
    }}>
      <DialogContent aria-describedby={undefined}
        onCloseAutoFocus={event => {
          // The new conversation may already hold the focus; do not pull it back.
          const active = document.activeElement
          if (active && active !== document.body && !(event.currentTarget as Node).contains(active)) event.preventDefault()
        }}
        className="flex max-h-[90dvh] max-w-lg flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-[var(--color-border)] px-4 py-4 pr-14 sm:px-6 sm:pr-14">
          <DialogTitle>{t('admin.machines.createAgent')}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <fieldset disabled={creating || !!createdAgent} className="form-stack disabled:opacity-60">
            <div className="form-field">
              <Label htmlFor="create-agent-name">{t('admin.machines.name')}</Label>
              <Input id="create-agent-name" placeholder={t('admin.machines.agentNamePlaceholder')} value={agentName} onChange={e => setAgentName(e.target.value)}
                onKeyDown={e => {
                  // Enter that commits a Korean syllable is not a submit.
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  void handleCreateAgent()
                }} autoFocus required />
            </div>
            {machineOptions && machineOptions.length > 1 && (
              <div className="form-field">
                <Label htmlFor="create-agent-machine">{t('agentSetup.machine')}</Label>
                <Select id="create-agent-machine" value={machineId} onChange={e => onMachineChange?.(e.target.value)} className={selectCSS}>
                  {machineOptions.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              </div>
            )}
            {engines.length === 0 ? (enginesLoading
              ? <p role="status" className="text-caption text-[var(--color-foreground-muted)]">{t('common.loading')}</p>
              : enginesFailed ? <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="min-w-0 flex-1 text-caption text-[var(--color-destructive)]">{t('admin.machines.detailFailed')}</p>
                {onReloadEngines && <Button type="button" variant="outline" size="sm" onClick={onReloadEngines}>{t('common.retry')}</Button>}
              </div>
              : <EngineSetupHint machineId={machineId} machineName={machineName} onDetected={() => onReloadEngines?.()} />
            ) : (
              <div className="flex items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface-alt)] py-1 pl-3 pr-1">
                <p data-testid="create-agent-summary" className="min-w-0 flex-1 break-words py-1 text-caption text-[var(--color-foreground-muted)]">{summary}</p>
                <Button type="button" variant="ghost" size="sm" className="shrink-0" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(value => !value)}>
                  {detailsOpen ? <ChevronUp aria-hidden="true" /> : <SlidersHorizontal aria-hidden="true" />}
                  {t(detailsOpen ? 'agentSetup.hideDetails' : 'agentSetup.changeDetails')}
                </Button>
              </div>
            )}
            {detailsOpen && engines.length > 0 && <>
              <div className="form-field">
                <Label htmlFor="create-agent-engine">{t('admin.machines.engine')}</Label>
                <Select id="create-agent-engine" value={agentEngine} onChange={e => setAgentEngine(e.target.value)} className={selectCSS}>
                  <option value="" disabled>{t('admin.machines.selectEngine')}</option>
                  {engines.map(e => {
                    const label = ENGINE_LABELS[e.engine] ?? e.engine
                    const deprecated = engineMetadataById.get(e.engine)?.deprecated === true
                    return (
                      <option key={e.engine} value={e.engine}>
                        {deprecated ? `${label} (${t('admin.machines.deprecated')})` : label}
                      </option>
                    )
                  })}
                </Select>
              </div>
              {agentEngine !== 'pi-cli' && !endpointActive && agentCatalog && agentCatalog.models.length > 0 && (
                <div className="form-field">
                  <Label htmlFor="create-agent-model">{t('admin.machines.model')}</Label>
                  <Select id="create-agent-model" value={agentModel} onChange={e => changeModel(e.target.value)} className={selectCSS}>
                    {agentCatalog.default_model && (
                      <option value="">{t('admin.machines.defaultModel', { model: agentCatalog.default_model })}</option>
                    )}
                    {agentCatalog.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </Select>
                </div>
              )}
              {agentReasoningLevels.length > 0 && (
                <div className="form-field">
                  <Label htmlFor="create-agent-reasoning">{t('admin.machines.reasoningEffort')}</Label>
                  <Select id="create-agent-reasoning" value={agentReasoning} onChange={e => setAgentReasoning(e.target.value)} className={selectCSS}>
                    <option value="">{t('admin.machines.default')}</option>
                    {agentReasoningLevels.map(level => (
                      <option key={level} value={level}>
                        {reasoningLabel(level)}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
            </>}
            {selectedAgentEngineMeta?.deprecated ? (
              <p
                className="text-caption text-[var(--color-warning)]"
                title={selectedAgentEngineMeta.deprecation_note ?? undefined}
              >
                {t('admin.machines.deprecatedEngine')}
              </p>
            ) : null}
            {agentEngineVersionWarning && (
              <p role="status" className="text-caption text-[var(--color-warning)]">
                {agentEngineVersionWarning}
              </p>
            )}
            {agentEngine === 'pi-cli' && (
              <div className="form-field">
                <Label htmlFor="create-pi-connection-type">{t('admin.modelConnection.providerSource')}</Label>
                <Select id="create-pi-connection-type" className={selectCSS}
                  value={endpointActive ? 'direct' : 'native'}
                  onChange={e => {
                    setEndpointDraft({ ...emptyEndpointDraft('pi-cli'), enabled: e.target.value === 'direct' })
                    setAgentProvider(''); setAgentModel(''); setAgentReasoning(''); setDiscoveredModels([])
                  }}>
                  <option value="native">{t('admin.modelConnection.piProviders')}</option>
                  <option value="direct">{t('admin.modelConnection.addServer')}</option>
                </Select>
              </div>
            )}
            {agentEngine === 'pi-cli' && (
              <>
                <div className="form-field">
                  <Label htmlFor="pi-provider">{t('admin.modelConnection.providerId')}</Label>
                  <Input id="pi-provider" value={agentProvider} onChange={e => setAgentProvider(e.target.value)}
                    placeholder={t('admin.machines.providerPlaceholder')} maxLength={64} required aria-invalid={!!agentProvider && !validPiProvider} />
                  <p className="text-caption text-[var(--color-foreground-muted)]">
                    {endpointActive
                      ? t('admin.machines.directProviderHint')
                      : t('admin.machines.providerHint')}
                  </p>
                </div>
                <div className="form-field">
                  <Label htmlFor="pi-model">{t('admin.machines.modelRequired')}</Label>
                  <Input id="pi-model" value={agentModel} onChange={e => changeModel(e.target.value)}
                    list="pi-models" placeholder={endpointActive ? t('admin.machines.endpointModelPlaceholder') : t('admin.machines.providerModelPlaceholder')} />
                  <datalist id="pi-models">
                    {discoveredModels.map(m => <option key={`endpoint-${m.id}`} value={m.id}>{m.max_model_len ? `${m.id} (${m.max_model_len.toLocaleString()} tokens)` : m.id}</option>)}
                    {!endpointActive && agentCatalog?.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </datalist>
                  {!endpointActive && <p className="text-caption text-[var(--color-foreground-muted)]">{t('admin.machines.providerKeyHint')}</p>}
                </div>
              </>
            )}
            {endpointActive && (
              <CreateAgentEndpointSection
                engine={agentEngine}
                draft={endpointDraft}
                onChange={next => {
                  if (next.baseUrl !== endpointDraft.baseUrl || next.auth !== endpointDraft.auth || next.apiKey !== endpointDraft.apiKey) setDiscoveredModels([])
                  setEndpointDraft(next)
                }}
                onModelsLoaded={models => {
                  setDiscoveredModels(models)
                  if (models.length === 1) setAgentModel(current => current || models[0].id)
                }}
                selectClassName={selectCSS}
              />
            )}
            {signInEngine && <CodexLoginStatus todoOnly machineId={machineId} machineName={thisComputer ? t('agentSetup.thisComputerInline') : machineName} />}
            {roomsPending && !detailsOpen && <p role="status" className="text-caption text-[var(--color-foreground-muted)]">{t('admin.rooms.loading')}</p>}
            {permission === 'trusted' && !detailsOpen && <p className="text-caption text-[var(--color-warning)]">{t('admin.overview.trustedWarning')}</p>}
            {detailsOpen && <>
              <div className="form-field">
                <Label htmlFor="create-agent-permission">{t('admin.overview.permissionTier')}</Label>
                <Select id="create-agent-permission" value={permission} onChange={e => setPermission(e.target.value as typeof permission)} className={selectCSS}>
                  <option value="restricted">{t('admin.overview.permissionRestricted')}</option>
                  <option value="standard">{agentEngine === 'pi-cli' ? t('agentSetup.piStandardPermission') : t('admin.overview.permissionStandard')}</option>
                  <option value="trusted">{t('admin.overview.permissionTrusted')}</option>
                </Select>
                {permission === 'trusted' && <p className="text-caption text-[var(--color-warning)]">{t('admin.overview.trustedWarning')}</p>}
                {permission === 'restricted' && agentEngine === 'pi-cli' && <p className="text-caption text-[var(--color-foreground-muted)]">{t('agentSetup.piPermissionHint')}</p>}
              </div>
              <div className="form-field">
                <Label htmlFor="create-agent-description">{t('admin.overview.agentDescription')}</Label>
                <Textarea id="create-agent-description" rows={2} maxLength={200} value={description} onChange={e => setDescription(e.target.value)} className="min-h-14 leading-5" placeholder={t('admin.overview.descriptionPlaceholder')} />
              </div>
              <div className="form-field">
                <Label htmlFor="create-agent-instructions">{t('agentSetup.instructions')}</Label>
                <Textarea id="create-agent-instructions" rows={4} value={instructions} onChange={e => setInstructions(e.target.value)} placeholder={t('agentSetup.instructionsPlaceholder')} />
              </div>
              {roomsStatus === 'error' ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-caption text-[var(--color-destructive)]">{t('agentSetup.roomsLoadFailed')}</p>{onRetryRooms && <Button variant="outline" size="sm" onClick={() => void onRetryRooms()}>{t('common.retry')}</Button>}</div>
                : roomsStatus === 'idle' || roomsStatus === 'loading' ? <p role="status" className="text-caption text-[var(--color-foreground-muted)]">{t('admin.rooms.loading')}</p>
                  : selectableRooms.length > 0 && <div className="form-field">
                <p id="create-agent-rooms-label" className="text-caption font-medium">{t('agentSetup.channelsRooms')}</p>
                <div role="group" aria-labelledby="create-agent-rooms-label" className="max-h-48 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-border)]">
                  {projects.map(project => {
                    const rooms = (roomsByProject[project.id] ?? []).filter(room => !room.is_dm)
                    if (!rooms.length) return null
                    return <div key={project.id} className="py-1">
                      <p className="px-3 py-2 text-badge font-medium text-[var(--color-foreground-muted)]">{project.name}</p>
                      {rooms.map(room => <label key={room.id} className="flex min-h-[var(--control-height)] cursor-pointer items-center gap-3 px-3 py-2 text-caption hover:bg-[var(--color-surface-alt)]">
                        <input type="checkbox" className="h-4 w-4 accent-[var(--color-brand)]" checked={agentRooms.has(room.id)} onChange={() => setAgentRooms(previous => {
                          const next = new Set(previous)
                          if (next.has(room.id)) next.delete(room.id); else next.add(room.id)
                          return next
                        })} />
                        <span className="min-w-0 break-words">{room.parent_room_id ? '↳ ' : '# '}{room.name}</span>
                      </label>)}
                    </div>
                  })}
                </div>
              </div>}
            </>}
          </fieldset>
        </div>
        <DialogFooter className="shrink-0 border-t border-[var(--color-border)] px-4 py-3 sm:px-6">
          {createError && <p role="alert" className="min-w-0 flex-1 text-caption text-[var(--color-destructive)]">{createError}</p>}
          {createdAgent ? <Button disabled={creating} onClick={() => finish(createdAgent, true)}>{t('agentSetup.openSettings')}</Button> : (
            <Button onClick={() => void handleCreateAgent()} disabled={!ready || creating}>
              <MessageSquarePlus aria-hidden="true" />{creating ? t('admin.machines.creating') : t('agentSetup.createAndChat')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
