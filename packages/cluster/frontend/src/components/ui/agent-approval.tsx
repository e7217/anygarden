import { ShieldQuestion } from 'lucide-react'
import { Button } from './button'

export interface AgentApprovalProps {
  question: string
  impact: string
  status: string
  decision?: { approve: string; decline: string; onDecide: (approved: boolean) => void }
  busy?: boolean
  error?: string
}

/** The caller owns eligibility and server state. No automatic success or implicit retry. */
export function AgentApproval({ question, impact, status, decision, busy, error }: AgentApprovalProps) {
  return (
    <section
      aria-label={question}
      className="rounded-[var(--radius-lg)] border bg-[var(--color-surface)] text-caption shadow-card"
    >
      <div className="flex items-start gap-3 p-4">
        <ShieldQuestion size={19} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-foreground-muted)]" />
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <p className="font-semibold leading-normal">{question}</p>
          <p className="mt-1 text-[var(--color-foreground-muted)]">{impact}</p>
          {error && (
            <p role="alert" className="mt-2 text-[var(--color-danger)]">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-[inherit] border-t bg-[var(--color-surface-alt)] px-3 py-2">
        <span
          className="mr-auto text-badge font-medium leading-normal text-[var(--color-foreground-muted)]"
          role="status"
        >
          {status}
        </span>
        {decision && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => decision.onDecide(false)}
            >
              {decision.decline}
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => decision.onDecide(true)}>
              {decision.approve}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}
