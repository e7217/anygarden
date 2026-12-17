import * as React from 'react'
import { cn } from '@/lib/utils'

export interface AgentNodeCardProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  label: string
  detail: string
  icon?: React.ReactNode
  selected?: boolean
  indicator?: React.ReactNode
}

/** A selectable agent face. Graph ports and other actions belong outside this button. */
export const AgentNodeCard = React.forwardRef<HTMLButtonElement, AgentNodeCardProps>(
  ({ label, detail, icon, indicator, selected = false, className, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-label={label + ' ' + detail}
      {...props}
      aria-pressed={selected}
      className={cn(
        'flex h-[var(--agent-node-height)] w-[var(--agent-node-width)] shrink-0 items-center gap-[var(--agent-node-gap)] rounded-[var(--radius-lg)] border px-3 text-left shadow-card',
        'border-[var(--agent-node-outline)] bg-[var(--color-surface)] text-[var(--color-foreground)] enabled:hover:bg-[var(--color-surface-hover)] disabled:cursor-not-allowed disabled:border-dashed',
        selected &&
          'border-[var(--agent-node-selected)] bg-[var(--color-surface)] ring-1 ring-[var(--agent-node-selected)]',
        className,
      )}
    >
      {icon && (
        <span aria-hidden="true" className="shrink-0 text-[var(--color-foreground-muted)]">
          {icon}
        </span>
      )}
      <span className="min-w-0">
        <span
          className={cn('block truncate text-caption leading-normal', selected ? 'font-semibold' : 'font-medium')}
        >
          {label}
        </span>
        <span className="flex items-center gap-1 text-badge leading-normal text-[var(--color-foreground-muted)]">
          {indicator && <span aria-hidden>{indicator}</span>}
          <span className="truncate">{detail}</span>
        </span>
      </span>
    </button>
  ),
)
AgentNodeCard.displayName = 'AgentNodeCard'
