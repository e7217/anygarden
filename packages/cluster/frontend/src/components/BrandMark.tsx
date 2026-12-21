import { Sprout } from 'lucide-react'

/** The adjacent wordmark or heading owns the accessible name. */
export default function BrandMark() {
  return (
    <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-brand)] text-[var(--color-on-brand)]">
      <Sprout size={17} strokeWidth={2.25} />
    </span>
  )
}
