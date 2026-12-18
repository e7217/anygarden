import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Table } from './table'

/** Supply TableHeader and TableBody. The header stays visible inside the list's scroll region. */
export function DataTable({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <Table
      aria-label={label}
      containerClassName="min-h-0 flex-1"
      className={cn('workspace-table table-fixed', className)}
    >
      {children}
    </Table>
  )
}
