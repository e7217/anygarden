import type { ComponentPropsWithoutRef, ReactNode, Ref } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'

interface DetailPanelProps extends ComponentPropsWithoutRef<'aside'> {
  panelRef?: Ref<HTMLElement>
  label: string
  closeLabel: string
  onClose: () => void
  inlineClose?: boolean
  resizeHandle?: ReactNode
}

/** Keep the resize target outside the scroll container. The host chooses its mobile layout. */
export function DetailPanel({
  panelRef,
  label,
  closeLabel,
  onClose,
  inlineClose = true,
  resizeHandle,
  className,
  children,
  ...props
}: DetailPanelProps) {
  return (
    <aside
      {...props}
      ref={panelRef}
      aria-label={label}
      className={cn(
        'relative flex min-h-0 min-w-0 shrink-0 flex-col border-l border-[var(--color-border)] bg-[var(--color-surface)]',
        className,
      )}
    >
      {resizeHandle}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 md:pb-20 [overflow-wrap:anywhere]">
        <div className={inlineClose ? 'float-right ml-2' : 'mb-2 flex justify-end'}>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={closeLabel}>
            <X />
          </Button>
        </div>
        {children}
      </div>
    </aside>
  )
}
