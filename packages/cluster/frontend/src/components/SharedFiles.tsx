import { useRef, useState } from 'react'
import { FileText, Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useRoomFiles } from '@/hooks/useRoomFiles'
import { useLocale } from '@/i18n/LocaleProvider'
import { useFeedback } from '@/components/feedback/FeedbackProvider'

interface SharedFilesProps {
  roomId: string
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Files every agent in the room receives (#246), with the upload that adds one. */
export default function SharedFiles({ roomId }: SharedFilesProps) {
  const { t } = useLocale()
  const { confirm } = useFeedback()
  const { files, error, upload, remove } = useRoomFiles(roomId)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [uploading, setUploading] = useState(false)

  const handlePick = () => fileInputRef.current?.click()

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    setUploading(true)
    await upload(f)
    setUploading(false)
    // Reset so the same filename can be re-picked later.
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleDelete = async (fileId: string) => {
    if (!await confirm({
      title: t('guest.removeFileTitle'),
      description: t('guest.deleteFileConfirm'),
      confirmLabel: t('guest.removeFileTitle'),
      destructive: true,
    })) return
    await remove(fileId)
  }

  return (
    <section data-testid="shared-files" className="flex min-w-0 flex-col">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-caption font-semibold text-[var(--color-foreground)]">{t('files.shared')}</h3>
        <input ref={fileInputRef} type="file" className="hidden" onChange={handleFiles} aria-label={t('files.uploadToRoom')} />
        <Button variant="ghost" size="icon" onClick={handlePick} disabled={uploading} aria-label={t('files.upload')} title={t('files.upload')} className="text-[var(--color-brand-text)]">
          {uploading ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Plus />}
        </Button>
      </header>

      {error && (
        <p
          role="alert"
          className="px-3 py-1 text-caption font-normal text-[var(--color-destructive)]"
        >
          {error}
        </p>
      )}

      <div className="min-w-0">
        {files.map((f) => (
          <div
            key={f.id}
            data-testid={`shared-file-${f.id}`}
            className="group relative flex min-w-0 items-center gap-2 rounded-[var(--radius-sm)] py-1.5 pl-2 pr-[calc(var(--control-icon-size)+.5rem)] hover:bg-[var(--color-surface-alt)] md:pointer-fine:pr-2"
          >
            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--color-foreground-subtle)]" />
            <div className="min-w-0 flex-1">
              <p
                className="truncate text-caption font-normal text-[var(--color-foreground)]"
                title={f.filename}
              >
                {f.filename}
              </p>
              <p className="truncate text-badge font-normal text-[var(--color-foreground-subtle)]">
                {formatBytes(f.size_bytes)} · {f.mime}
              </p>
            </div>
            {/* #325 — delete is absolute so the meta column reaches
                the row's inner right edge at rest, aligning with the
                section header's right-side counter. On touch it stays
                visible, so the row reserves its width instead. */}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => handleDelete(f.id)}
              className="absolute right-1 top-1/2 -translate-y-1/2 text-[var(--color-destructive)] opacity-100 transition-[background-color,opacity] hover:bg-[var(--color-danger-soft)] focus-visible:opacity-100 lg:right-2 md:pointer-fine:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
              aria-label={t('guest.deleteFile', { name: f.filename })}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        ))}
      </div>
    </section>
  )
}
