import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'
import { designateMaster, fetchMasterChat, MASTER_CHAT_CHANGED_EVENT, type MasterAgent } from '@/lib/masterChat'

interface Props {
  agent: { id: string; workspace_tools?: boolean; permission_level?: string | null }
  /** The overview's own PATCH, so tool changes keep their audit log. */
  updateAgent: (id: string, patch: {
    workspace_tools?: boolean
    workspace_tools_set?: boolean
    permission_level?: string | null
    permission_level_set?: boolean
  }) => Promise<unknown>
}

/** Make this agent the master chat, or stop it being one (#1073, AGT-13). */
export default function MasterDesignation({ agent, updateAgent }: Props) {
  const { t } = useLocale()
  const [master, setMaster] = useState<MasterAgent | null | undefined>(undefined)
  const [recommended, setRecommended] = useState(true)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const load = () => {
      fetchMasterChat(controller.signal)
        .then(info => { if (!controller.signal.aborted) setMaster(info ? info.agent : null) })
        .catch(() => { if (!controller.signal.aborted) setMaster(null) })
    }
    load()
    window.addEventListener(MASTER_CHAT_CHANGED_EVENT, load)
    return () => {
      controller.abort()
      window.removeEventListener(MASTER_CHAT_CHANGED_EVENT, load)
    }
  }, [])

  const isMaster = master?.id === agent.id
  const needsTools = !(agent.workspace_tools ?? false) || agent.permission_level !== 'trusted'

  const run = async (action: () => Promise<unknown>) => {
    setSaving(true)
    setFailed(false)
    try {
      await action()
    } catch {
      setFailed(true)
    }
    setSaving(false)
  }

  const designate = () => run(async () => {
    if (recommended && needsTools) {
      await updateAgent(agent.id, {
        workspace_tools: true,
        workspace_tools_set: true,
        permission_level: 'trusted',
        permission_level_set: true,
      })
    }
    setMaster((await designateMaster(agent.id)).agent)
  })
  const clear = () => run(async () => setMaster((await designateMaster(null)).agent))

  const status = isMaster
    ? t('masterChat.designation.current')
    : master ? t('masterChat.designation.other', { name: master.name }) : t('masterChat.designation.none')

  return (
    <>
      <dt className="text-[var(--color-foreground-muted)]">{t('masterChat.designation.label')}</dt>
      <dd className="space-y-2" data-testid="overview-master-chat">
        <p className="text-[var(--color-foreground)]">{master === undefined ? '…' : status}</p>
        <p className="text-caption text-[var(--color-foreground-muted)]">{t('masterChat.designation.hint')}</p>
        {master !== undefined && !isMaster && needsTools && (
          <div className="flex items-start gap-3">
            <input
              id={`${agent.id}-master-recommended`}
              type="checkbox"
              checked={recommended}
              onChange={e => setRecommended(e.target.checked)}
              disabled={saving}
              data-testid="overview-master-recommended"
              className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]"
            />
            <label htmlFor={`${agent.id}-master-recommended`} className="text-caption text-[var(--color-foreground)]">
              {t('masterChat.designation.recommended')}
            </label>
          </div>
        )}
        {master !== undefined && (
          isMaster ? (
            <Button variant="outline" size="sm" onClick={() => void clear()} disabled={saving} data-testid="overview-master-clear">
              {t('masterChat.designation.clear')}
            </Button>
          ) : (
            <Button size="sm" onClick={() => void designate()} disabled={saving} data-testid="overview-master-set">
              {master ? t('masterChat.designation.replace', { name: master.name }) : t('masterChat.designation.set')}
            </Button>
          )
        )}
        {failed && <p role="alert" className="text-caption text-[var(--color-danger)]">{t('masterChat.designation.failed')}</p>}
      </dd>
    </>
  )
}
