import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'
import { designateMaster, fetchMasterChat, MASTER_CHAT_CHANGED_EVENT, type MasterAgent } from '@/lib/masterChat'

interface Props {
  agent: { id: string; workspace_tools?: boolean; permission_level?: string | null }
  /** The overview's own PATCH, so tool changes keep their audit log. */
  updateAgent: (
    id: string,
    patch: {
      workspace_tools?: boolean
      workspace_tools_set?: boolean
      permission_level?: 'trusted'
      permission_level_set?: boolean
    },
  ) => Promise<unknown>
}

/** Make this agent the master chat, or stop it being one (#1073, AGT-13). */
export default function MasterDesignation({ agent, updateAgent }: Props) {
  const { t } = useLocale()
  const [master, setMaster] = useState<MasterAgent | null | undefined>(undefined)
  const [reload, setReload] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [recommended, setRecommended] = useState(true)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [permissionsApplied, setPermissionsApplied] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    let revision = 0
    const load = async () => {
      const current = ++revision
      const info = await fetchMasterChat(controller.signal).catch(() => null)
      if (controller.signal.aborted || current !== revision) return
      setUnavailable(!info?.can_designate)
      if (info?.can_designate) setMaster(info.agent)
    }
    load()
    window.addEventListener(MASTER_CHAT_CHANGED_EVENT, load)
    return () => {
      controller.abort()
      window.removeEventListener(MASTER_CHAT_CHANGED_EVENT, load)
    }
  }, [reload])

  if (unavailable) return (
    <>
      <dt>{t('admin.overview.state')}</dt>
      <dd>
        <p role="alert">{t('masterChat.designation.unavailable')}</p>
        <Button size="sm" variant="link" className="px-0" onClick={() => setReload(value => value + 1)}>
          {t('common.retry')}
        </Button>
      </dd>
    </>
  )

  const isMaster = master?.id === agent.id
  const needsTools = !(agent.workspace_tools ?? false) || agent.permission_level !== 'trusted'

  const run = async (action: () => Promise<unknown>) => {
    setSaving(true)
    setFailed(false)
    setPermissionsApplied(false)
    try {
      await action()
    } catch {
      setFailed(true)
    }
    setSaving(false)
  }

  const designate = () =>
    run(async () => {
      if (recommended && needsTools) {
        await updateAgent(agent.id, {
          workspace_tools: true,
          workspace_tools_set: true,
          permission_level: 'trusted',
          permission_level_set: true,
        })
        setPermissionsApplied(true)
      }
      setMaster((await designateMaster(agent.id)).agent)
    })
  const clear = () => run(async () => setMaster((await designateMaster(null)).agent))

  const status = isMaster
    ? t('masterChat.designation.current')
    : master
      ? t('masterChat.designation.other', { name: master.name })
      : t('masterChat.designation.none')

  const needsConsent = master !== undefined && !isMaster && needsTools
  const action =
    master !== undefined &&
    (isMaster ? (
      <Button
        variant="outline"
        size="sm"
        onClick={() => void clear()}
        disabled={saving}
        data-testid="overview-master-clear"
      >
        {t('masterChat.designation.clear')}
      </Button>
    ) : (
      <Button
        variant="outline"
        size="sm"
        onClick={() => void designate()}
        disabled={saving}
        data-testid="overview-master-set"
      >
        {master ? t('masterChat.designation.replace', { name: master.name }) : t('masterChat.designation.set')}
      </Button>
    ))
  return (
    <>
      <dt className="self-start pt-1">{t('admin.overview.state')}</dt>
      <dd className="space-y-1" data-testid="overview-master-chat">
        <div className="flex flex-wrap items-center gap-2">
          <p>{master === undefined ? '…' : status}</p>
          {!needsConsent && action}
        </div>
        <p className="text-badge text-[var(--color-foreground-muted)]">{t('masterChat.designation.hint')}</p>
        {needsConsent && (
          <div className="grid justify-items-start gap-1">
            <label className="flex min-h-[var(--control-sm-height)] cursor-pointer items-center gap-2">
              <input
                id={`${agent.id}-master-recommended`}
                type="checkbox"
                checked={recommended}
                onChange={(e) => setRecommended(e.target.checked)}
                disabled={saving}
                data-testid="overview-master-recommended"
                className="size-4 shrink-0 accent-[var(--color-brand)]"
              />
              {t('masterChat.designation.recommended')}
            </label>
            {recommended && (
              <p className="mb-1 text-badge font-medium text-[var(--color-warning)]">
                {t('agentSetup.elevation')}
              </p>
            )}
            {action}
          </div>
        )}
        {failed && (
          <p role="alert" className="text-caption text-[var(--color-danger)]">
            {t(permissionsApplied ? 'agentSetup.masterPartial' : 'masterChat.designation.failed')}
          </p>
        )}
      </dd>
    </>
  )
}
