import { useEffect, useRef, useState } from 'react'
import { TriangleAlert, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useLocale } from '@/i18n/LocaleProvider'
import { designateMaster, fetchMasterChat, MASTER_CHAT_CHANGED_EVENT, type MasterAgent } from '@/lib/masterChat'

interface Props {
  agent: { id: string; name: string; workspace_tools?: boolean; permission_level?: string | null }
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

/**
 * Make this agent the master chat, or stop it being one (#1073, AGT-13).
 * What it opens up is said once, in the confirmation, where it is decided.
 */
export default function MasterDesignation({ agent, updateAgent }: Props) {
  const { t } = useLocale()
  const [master, setMaster] = useState<MasterAgent | null | undefined>(undefined)
  const [reload, setReload] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const actionRef = useRef<HTMLButtonElement>(null)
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
  const needsAccess = agent.permission_level !== 'trusted'
  const needsTools = !(agent.workspace_tools ?? false)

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
    setConfirming(false)
  }

  const designate = (raise: boolean) =>
    run(async () => {
      if (raise) {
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

  const raises = needsAccess || needsTools
  return (
    <>
      <dt className="self-start pt-1">{t('admin.overview.state')}</dt>
      <dd className="space-y-1" data-testid="overview-master-chat">
        <div className="flex flex-wrap items-center gap-2">
          <p>{master === undefined ? '…' : status}</p>
          {master !== undefined && (
            <Button
              ref={actionRef}
              variant="outline"
              size="sm"
              onClick={() => (isMaster ? void clear() : setConfirming(true))}
              disabled={saving}
              data-testid={isMaster ? 'overview-master-clear' : 'overview-master-set'}
            >
              {isMaster
                ? t('masterChat.designation.clear')
                : master
                  ? t('masterChat.designation.replace', { name: master.name })
                  : t('masterChat.designation.set')}
            </Button>
          )}
        </div>
        {failed && (
          <p role="alert" className="text-caption text-[var(--color-danger)]">
            {t(permissionsApplied ? 'agentSetup.masterPartial' : 'masterChat.designation.failed')}
          </p>
        )}
      </dd>
      <Dialog open={confirming} onOpenChange={(open) => { if (!saving) setConfirming(open) }}>
        <DialogContent
          className="max-w-md"
          data-testid="overview-master-confirm"
          onOpenAutoFocus={(event) => { event.preventDefault(); cancelRef.current?.focus() }}
          onCloseAutoFocus={(event) => { event.preventDefault(); actionRef.current?.focus() }}
        >
          <DialogHeader>
            <DialogTitle>{t('masterChat.designation.confirmTitle', { name: agent.name })}</DialogTitle>
            <DialogDescription asChild>
              <ul className="space-y-2 break-keep">
                <li className="flex gap-2">
                  <Users className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  {t('masterChat.designation.anyone')}
                </li>
                <li className="flex gap-2">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
                  {t(needsAccess ? 'masterChat.designation.raiseAccess' : 'masterChat.designation.hasAccess')}
                </li>
                {needsTools && !needsAccess && (
                  <li className="flex gap-2">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
                    {t('masterChat.designation.raiseTools')}
                  </li>
                )}
              </ul>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-wrap">
            <Button ref={cancelRef} variant="outline" disabled={saving} onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant={raises ? 'outline' : 'default'}
              disabled={saving}
              onClick={() => void designate(false)}
              data-testid="overview-master-keep"
            >
              {t(raises ? 'masterChat.designation.keep' : 'masterChat.designation.confirm')}
            </Button>
            {raises && (
              <Button disabled={saving} onClick={() => void designate(true)} data-testid="overview-master-raise">
                {t(needsAccess ? 'masterChat.designation.raise' : 'masterChat.designation.enableTools')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
