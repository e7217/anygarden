import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface AgentTaskRowProps {
  label: string
  description?: string
  icon?: ReactNode
  status: ReactNode
  selected?: boolean
  onSelect?: () => void
}

/** One named operation. Static rows have no focus stop or disclosure affordance. */
export function AgentTaskRow({ icon, label, description, status, selected, onSelect }: AgentTaskRowProps) {
  const layout =
    'flex w-full min-h-[var(--agent-task-height)] items-center gap-2.5 rounded-[var(--radius-md)] px-2 py-2 text-left text-caption'
  const content = (
    <>
      {icon && (
        <span aria-hidden className="shrink-0">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium leading-normal">{label}</span>{' '}
        {description && (
          <span className="line-clamp-2 text-badge leading-normal text-[var(--color-foreground-muted)]">
            {description}
          </span>
        )}
      </span>{' '}
      <span className="max-w-[45%] text-badge font-medium leading-normal [overflow-wrap:anywhere]">
        {status}
      </span>{' '}
    </>
  )
  return onSelect ? (
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={onSelect}
      className={cn(
        layout,
        'hover:bg-[var(--color-surface-hover)] aria-current:bg-[var(--color-surface-selected)]',
      )}
    >
      {content}
      <ChevronRight size={14} className="shrink-0 text-[var(--color-foreground-muted)]" aria-hidden />
    </button>
  ) : (
    <div className={layout}>{content}</div>
  )
}
