import * as React from "react"
import { cn } from "@/lib/utils"

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  density?: 'default' | 'compact'
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, density, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          density === 'compact' ? 'h-[var(--control-sm-height)]' : 'h-[var(--control-height)]',
          "flex w-full ui-control rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--control-fill)] px-3 py-0 text-body text-[var(--color-foreground)] file:border-0 file:bg-transparent file:text-caption file:font-medium file:text-[var(--color-foreground)] placeholder:text-[var(--color-foreground-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-focus)] focus-visible:border-[var(--color-brand-focus)] disabled:cursor-not-allowed disabled:opacity-50 md:text-caption",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
