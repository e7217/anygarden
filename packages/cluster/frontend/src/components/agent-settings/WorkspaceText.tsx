import { useRef, type ComponentProps } from 'react'
import { useLocale } from '@/i18n/LocaleProvider'

/** Keep line numbers in sync without rerendering the file tree on scroll. */
export default function WorkspaceText({ value, ...props }: ComponentProps<'textarea'> & { value: string }) {
  const { t } = useLocale()
  const gutter = useRef<HTMLPreElement>(null)
  const lines = value.split('\n').length
  return (
    <div className="ws-text">
      <div className="flex min-h-0 flex-1">
        <pre aria-hidden ref={gutter}>
          {Array.from({ length: lines }, (_, i) => i + 1).join('\n')}
        </pre>
        <textarea
          {...props}
          value={value}
          spellCheck={false}
          onScroll={(event) => {
            if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop
          }}
        />
      </div>
      <div className="ws-footer">{t('workspace.explorer.lines', { count: lines })}</div>
    </div>
  )
}
