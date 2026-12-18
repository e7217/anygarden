import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2, RefreshCw, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useLocale } from '@/i18n/LocaleProvider'
import { formatPairingCode } from '@/hooks/useMachinePairing'
import type { JoinJob, NearbyServer } from '@/hooks/useMachineLinks'

const POLL_MS = 2000

interface JoinServerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  findNearby: () => Promise<NearbyServer[]>
  startJoin: (baseUrl: string) => Promise<JoinJob>
  readJoin: (id: string) => Promise<JoinJob>
  cancelJoin: (id: string) => Promise<void>
}

type Step =
  | { kind: 'searching' }
  | { kind: 'choose'; servers: NearbyServer[] }
  | { kind: 'job'; job: JoinJob }

/**
 * #1083 — join a server on this network from a running node: pick it, wait
 * for its admin to approve, and this computer starts running its agents.
 * This node keeps its own agents and rooms.
 */
export default function JoinServerDialog({ open, onOpenChange, findNearby, startJoin, readJoin, cancelJoin }: JoinServerDialogProps) {
  const { t } = useLocale()
  const [step, setStep] = useState<Step>({ kind: 'searching' })
  const [address, setAddress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const jobRef = useRef<JoinJob | null>(null)

  const search = useCallback(async () => {
    setStep({ kind: 'searching' })
    setError(null)
    try {
      setStep({ kind: 'choose', servers: await findNearby() })
    } catch {
      setStep({ kind: 'choose', servers: [] })
    }
  }, [findNearby])

  useEffect(() => {
    if (open) void search()
  }, [open, search])

  const job = step.kind === 'job' ? step.job : null
  jobRef.current = job
  const waiting = job?.status === 'starting' || job?.status === 'waiting'

  useEffect(() => {
    if (!job || !waiting) return
    const timer = window.setInterval(() => {
      void readJoin(job.id).then(next => setStep({ kind: 'job', job: next })).catch(() => {})
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [job, waiting, readJoin])

  async function join(baseUrl: string) {
    setError(null)
    try {
      setStep({ kind: 'job', job: await startJoin(baseUrl) })
    } catch {
      setError(t('admin.machineLinks.join.startFailed'))
    }
  }

  function close(next: boolean) {
    if (!next) {
      const current = jobRef.current
      if (current && (current.status === 'starting' || current.status === 'waiting')) void cancelJoin(current.id)
      setAddress('')
    }
    onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('admin.machineLinks.join.title')}</DialogTitle>
          <DialogDescription>{t('admin.machineLinks.join.description')}</DialogDescription>
        </DialogHeader>

        {step.kind === 'searching' && (
          <p role="status" className="flex items-center gap-2 text-caption text-[var(--color-foreground-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t('admin.machineLinks.join.searching')}
          </p>
        )}

        {step.kind === 'choose' && (
          <div className="form-stack">
            {step.servers.length === 0 ? (
              <p className="text-caption text-[var(--color-foreground-muted)]">{t('admin.machineLinks.join.none')}</p>
            ) : (
              <ul className="space-y-2" aria-label={t('admin.machineLinks.join.listLabel')}>
                {step.servers.map(server => (
                  <li key={server.base_url}>
                    <button
                      type="button"
                      onClick={() => void join(server.base_url)}
                      className="flex min-h-[var(--control-lg-height)] w-full items-center gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2 text-left transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)]"
                    >
                      <Server className="h-4 w-4 shrink-0 text-[var(--color-foreground-subtle)]" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-caption font-medium text-[var(--color-foreground)]">{server.name}</span>
                        <span className="block truncate text-badge text-[var(--color-foreground-muted)]">{server.address}:{server.port}</span>
                      </span>
                      <span className="text-caption font-medium text-[var(--color-brand-text)]">{t('admin.machineLinks.join.joinAction')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="form-field"
              onSubmit={event => { event.preventDefault(); if (address.trim()) void join(address.trim()) }}
            >
              <Label htmlFor="join-server-address">{t('admin.machineLinks.join.addressLabel')}</Label>
              <div className="flex gap-2">
                <Input
                  id="join-server-address"
                  value={address}
                  onChange={event => setAddress(event.target.value)}
                  placeholder="http://192.168.0.10:8000"
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby="join-server-address-hint"
                />
                <Button type="submit" variant="outline" disabled={!address.trim()}>{t('admin.machineLinks.join.joinAction')}</Button>
              </div>
              <p id="join-server-address-hint" className="text-caption text-[var(--color-foreground-muted)]">{t('admin.machineLinks.join.addressHint')}</p>
            </form>
            {error && <p role="alert" className="text-caption text-[var(--color-destructive)]">{error}</p>}
          </div>
        )}

        {job && (
          <div className="space-y-3" role="status">
            {waiting && (
              <>
                <p className="flex items-center gap-2 text-caption text-[var(--color-foreground)]">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {t('admin.machineLinks.join.waiting', { name: job.server_name || job.base_url })}
                </p>
                {job.code && (
                  <div>
                    <div className="text-badge text-[var(--color-foreground-muted)]">{t('admin.machinePairing.code')}</div>
                    <div className="font-mono text-heading font-semibold tracking-[0.12em] tabular-nums text-[var(--color-foreground)]">{formatPairingCode(job.code)}</div>
                  </div>
                )}
              </>
            )}
            {job.status === 'approved' && (
              <p className="flex items-center gap-2 text-caption text-[var(--color-foreground)]">
                <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" aria-hidden="true" />
                {t('admin.machineLinks.join.approved', { name: job.server_name || job.base_url })}
              </p>
            )}
            {(job.status === 'failed' || job.status === 'cancelled') && (
              <p role="alert" className="text-caption text-[var(--color-destructive)]">
                {job.error || t('admin.machineLinks.join.cancelled')}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {step.kind === 'choose' && (
            <Button type="button" variant="ghost" onClick={() => void search()}>
              <RefreshCw />
              {t('admin.machineLinks.join.searchAgain')}
            </Button>
          )}
          {job && (job.status === 'failed' || job.status === 'cancelled') && (
            <Button type="button" variant="outline" onClick={() => void search()}>{t('admin.machineLinks.join.tryAgain')}</Button>
          )}
          <Button type="button" variant={job?.status === 'approved' ? 'default' : 'outline'} onClick={() => close(false)}>
            {job?.status === 'approved' ? t('admin.machineLinks.join.done') : t('common.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
