import * as React from 'react'
import { cn } from '@/lib/utils'

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  density?: 'default' | 'compact'
}

/** Native keyboard and mobile picker behaviour with the same density as Input. */
export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, density, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        density === 'compact' ? 'h-[var(--control-sm-height)]' : 'h-[var(--control-height)]',
        'w-full min-w-0 ui-control rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--control-fill)] px-3 py-0 text-body text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] disabled:cursor-not-allowed disabled:opacity-50 md:text-caption',
        className,
      )}
      {...props}
    />
  ),
)
Select.displayName = 'Select'
