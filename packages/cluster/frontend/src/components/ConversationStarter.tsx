import { FileText, ListChecks, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLocale } from '@/i18n/LocaleProvider'

const EXAMPLES = [
  { icon: ListChecks, label: 'chat.starterNotes', text: 'chat.starterNotesText' },
  { icon: FileText, label: 'chat.starterDraft', text: 'chat.starterDraftText' },
  { icon: Sparkles, label: 'chat.starterAbilities', text: 'chat.starterAbilitiesText' },
] as const

/** AGT-15 — an empty 1:1 conversation: what to ask. Picking an example fills
 *  the composer; the person still sends it. */
export default function ConversationStarter({ name, onPick }: { name: string; onPick: (text: string) => void }) {
  const { t } = useLocale()
  return (
    <div className="chat-column flex flex-1 flex-col items-center justify-center gap-6 bg-[var(--color-surface)] py-4 text-center">
      <p className="max-w-full break-words text-lead text-[var(--color-foreground)]">{t('chat.starterTitle', { name })}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {EXAMPLES.map(({ icon: Icon, label, text }) => (
          // Keep a focused composer focused: on narrow screens it folds on blur,
          // and the button would move from under the pointer before the click.
          <Button key={label} variant="outline" onMouseDown={event => event.preventDefault()} onClick={() => onPick(t(text))}>
            <Icon aria-hidden="true" />{t(label)}
          </Button>
        ))}
      </div>
    </div>
  )
}
