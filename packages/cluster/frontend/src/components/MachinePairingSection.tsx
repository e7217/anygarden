import { useState } from 'react'
import { CheckCircle2, Clock, Loader2, Radio, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import { useLocale } from '@/i18n/LocaleProvider'
import { formatPairingCode, useMachinePairing, type PairingRequest } from '@/hooks/useMachinePairing'

function minutesLeft(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/**
 * Rail section for LAN pairing (#1081): an admin turns it on, then approves a
 * machine whose terminal shows the same code. The machine connects once both
 * the admin here and the person at the machine have confirmed.
 */
export default function MachinePairingSection() {
  const { t } = useLocale()
  const { notify } = useFeedback()
  const { requests, settings, setPairingEnabled, approve, reject } = useMachinePairing(true, { withSettings: true })
  const [toggling, setToggling] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const enabled = settings?.enabled ?? false

  async function toggle() {
    setToggling(true)
    try {
      await setPairingEnabled(!enabled)
    } catch {
      notify({ message: t('admin.machinePairing.toggleFailed'), tone: 'error' })
    } finally {
      setToggling(false)
    }
  }

  async function act(request: PairingRequest, action: 'approve' | 'reject') {
    setBusyId(request.id)
    try {
      if (action === 'approve') await approve(request.id)
      else await reject(request.id)
    } catch {
      notify({ message: t('admin.machinePairing.actionFailed'), tone: 'error' })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section aria-labelledby="machine-pairing-title" className="border-t border-[var(--color-border)] px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="machine-pairing-title" className="text-caption font-semibold text-[var(--color-foreground)]">
          {t('admin.machinePairing.title')}
        </h2>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-labelledby="machine-pairing-title"
          disabled={!settings || toggling}
          onClick={() => void toggle()}
          className="inline-flex h-[var(--control-sm-height)] shrink-0 items-center gap-2 rounded-[var(--radius-sm)] px-1.5 text-badge font-medium text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] disabled:opacity-60"
        >
          <span>{enabled ? t('admin.machinePairing.on') : t('admin.machinePairing.off')}</span>
          <span
            aria-hidden="true"
            className={`relative inline-block h-5 w-9 rounded-full transition-colors ${enabled ? 'bg-[var(--color-brand)]' : 'bg-[var(--color-border-strong)]'}`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-[var(--color-surface-elevated)] shadow-whisper transition-[left] ${enabled ? 'left-[1.125rem]' : 'left-0.5'}`}
            />
          </span>
        </button>
      </div>
      <p className="mt-1 text-badge leading-relaxed text-[var(--color-foreground-muted)]">
        {t('admin.machinePairing.purpose')}
      </p>

      {settings?.enabled && (
        settings.advertising ? (
          <p className="mt-2 flex items-start gap-1.5 text-badge text-[var(--color-foreground-muted)]">
            <Radio className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-brand-text)]" aria-hidden="true" />
            <span className="min-w-0 break-words">
              {t('admin.machinePairing.advertising', { addresses: settings.addresses.map(a => `${a}:${settings.port}`).join(', ') })}
            </span>
          </p>
        ) : (
          <p role="status" className="mt-2 flex items-start gap-1.5 text-badge text-[var(--color-foreground)]">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden="true" />
            <span className="min-w-0">{t('admin.machinePairing.notAdvertising')}</span>
          </p>
        )
      )}

      {enabled && (
        requests.length === 0 ? (
          <p className="mt-2 text-caption text-[var(--color-foreground-subtle)]">
            {t('admin.machinePairing.none')}{' '}
            <code className="font-mono text-badge">anygarden machine run</code>
          </p>
        ) : (
          <ul className="mt-2 space-y-2" aria-label={t('admin.machinePairing.listLabel')}>
            {requests.map(request => (
              <li
                key={request.id}
                className="rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate text-caption font-medium text-[var(--color-foreground)]">{request.name}</div>
                  <div className="truncate text-badge text-[var(--color-foreground-muted)]">
                    {[request.hostname, request.client_ip].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div className="mt-2 text-badge text-[var(--color-foreground-muted)]">{t('admin.machinePairing.code')}</div>
                <div
                  className="font-mono text-heading font-semibold tracking-[0.12em] text-[var(--color-foreground)] tabular-nums"
                  aria-label={t('admin.machinePairing.codeLabel', { code: request.code.split('').join(' ') })}
                >
                  {formatPairingCode(request.code)}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-badge text-[var(--color-foreground-muted)]">
                  <span className="flex items-center gap-1">
                    {request.machine_confirmed
                      ? <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-success)]" aria-hidden="true" />
                      : <Clock className="h-3.5 w-3.5" aria-hidden="true" />}
                    {request.machine_confirmed ? t('admin.machinePairing.machineConfirmed') : t('admin.machinePairing.machineWaiting')}
                  </span>
                  <span>{t('admin.machinePairing.expiresIn', { time: minutesLeft(request.expires_in) })}</span>
                </div>
                {request.approved ? (
                  <p className="mt-2 flex items-center gap-1 text-caption text-[var(--color-foreground)]">
                    <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" aria-hidden="true" />
                    {t('admin.machinePairing.approvedWaiting')}
                  </p>
                ) : (
                  <>
                    <p className="mt-2 text-badge text-[var(--color-foreground-muted)]">{t('admin.machinePairing.compareHint')}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" disabled={busyId === request.id} onClick={() => void act(request, 'approve')}>
                        {busyId === request.id && <Loader2 className="animate-spin" />}
                        {t('admin.machinePairing.approve')}
                      </Button>
                      <Button size="sm" variant="outline" disabled={busyId === request.id} onClick={() => void act(request, 'reject')}>
                        {t('admin.machinePairing.reject')}
                      </Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  )
}
