import { type ReactNode, useEffect, useRef, useState } from 'react'
import { FilePlus2, FolderPlus, Save, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { ManagedWorkspaceResult } from '@/hooks/useManagedWorkspace'
import { useLocale } from '@/i18n/LocaleProvider'
import type { WorkDraft } from '@/lib/agentDrafts'
import WorkspaceText from './WorkspaceText'
import { apiFetch } from '@/lib/api'

const MAX_UPLOAD_BYTES = 1024 * 1024
const MAX_TEXT_BYTES = 64 * 1024

function base64File(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read_failed'))
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '')
    reader.readAsDataURL(file)
  })
}

type Props = {
  heading?: ReactNode
  pending?: WorkDraft
  onDraft?: (draft: WorkDraft | null) => void
  agentId: string
  folder: string
  filePath: string | null
  folderData: ManagedWorkspaceResult
  fileData: ManagedWorkspaceResult | null
  reloadFolder: () => Promise<void>
  reloadFile: (path: string) => Promise<void>
  /** #908 — when given, the upload button takes several files and hands
   *  them to the panel (which also handles drag-and-drop and replace). */
  onUploadFiles?: (files: File[]) => void
}

export default function ManagedWorkspaceEditor({
  heading,
  pending,
  onDraft,
  agentId,
  folder,
  filePath,
  folderData,
  fileData,
  reloadFolder,
  reloadFile,
  onUploadFiles,
}: Props) {
  const { t } = useLocale()
  const [mode, setMode] = useState<'folder' | 'file' | null>(null)
  const [name, setName] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      requestRef.current?.abort()
    }
  }, [])
  useEffect(() => {
    if (!onDraft && filePath !== null && fileData?.snapshot?.preview_status === 'text') {
      setDraft(fileData.snapshot.text ?? '')
    }
  }, [filePath, fileData?.snapshot?.sha256, fileData?.snapshot?.preview_status])

  const token = (filePath !== null ? fileData?.snapshot?.edit_token : null) ?? folderData.snapshot?.edit_token
  const pathFor = (leaf: string) => (folder ? `${folder}/${leaf}` : leaf)
  const message = (reason: string) => {
    const known: Record<string, Parameters<typeof t>[0]> = {
      conflict: 'workspace.managed.conflict',
      stale: 'workspace.managed.staleEdit',
      too_large: 'workspace.managed.uploadTooLarge',
      blocked: 'workspace.managed.blocked',
      not_found: 'workspace.managed.notFound',
      unsupported: 'workspace.managed.editUnavailable',
      offline: 'workspace.managed.offline',
      timeout: 'workspace.managed.timeout',
      busy: 'workspace.managed.busy',
      not_ready: 'workspace.managed.notReady',
    }
    return t(known[reason] ?? 'workspace.managed.writeFailed')
  }
  const validName = (value: string) =>
    value.length > 0 && value.length <= 255 && !['.', '..'].includes(value) && !/[\\/\x00-\x1f\x7f]/.test(value)

  async function change(
    endpoint: 'folder' | 'upload' | 'file',
    method: 'POST' | 'PUT',
    body: Record<string, string>,
    refreshFile = false,
  ) {
    if (!token || busy) return false
    const abort = new AbortController()
    requestRef.current?.abort()
    requestRef.current = abort
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const response = await apiFetch(`/api/v1/agents/${encodeURIComponent(agentId)}/workspace/${endpoint}`, {
        method,
        signal: abort.signal,
        body: JSON.stringify({ ...body, edit_token: token }),
      })
      const result = (await response.json().catch(() => ({}))) as { status?: string }
      if (!alive.current || abort.signal.aborted) return false
      if (!response.ok || result.status !== 'ready') {
        throw new Error(response.status === 409 ? 'conflict' : (result.status ?? 'failed'))
      }
      if (refreshFile && filePath) {
        onDraft?.(null)
        await reloadFile(filePath)
      } else await reloadFolder()
      if (alive.current && !abort.signal.aborted) {
        setMode(null)
        setName('')
        setNotice(t('workspace.managed.saved'))
      }
      return true
    } catch (cause) {
      if (alive.current && !abort.signal.aborted) setError(message(cause instanceof Error ? cause.message : 'failed'))
      return false
    } finally {
      if (alive.current && !abort.signal.aborted) setBusy(false)
    }
  }

  async function upload(file: File) {
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(message('too_large'))
      return
    }
    if (!validName(file.name)) {
      setError(message('blocked'))
      return
    }
    try {
      const content_base64 = await base64File(file)
      if (!alive.current) return
      await change('upload', 'POST', { path: pathFor(file.name), content_base64 })
    } catch {
      if (alive.current) setError(message('failed'))
    }
  }

  const editable =
    filePath !== null &&
    fileData?.status === 'ready' &&
    fileData.snapshot?.preview_status === 'text' &&
    Boolean(fileData.snapshot.sha256)
  const text = pending?.text ?? (onDraft && filePath ? (fileData?.snapshot?.text ?? '') : draft)
  const changed = editable && text !== fileData?.snapshot?.text
  const conflict =
    pending &&
    changed &&
    (pending.sha !== fileData?.snapshot?.sha256 ||
      pending.machine !== fileData?.machine_id ||
      pending.cwd !== fileData?.snapshot?.cwd)
  const tooLarge = new TextEncoder().encode(text).length > MAX_TEXT_BYTES
  return (
    <div className={filePath ? 'ws-work-editor' : 'ws-create'} data-testid="managed-workspace-editor">
      {filePath === null && (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              title={t('workspace.managed.newFolder')}
              aria-label={t('workspace.managed.newFolder')}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setMode('folder')
                setName('')
                setError(null)
              }}
            >
              <FolderPlus />
            </Button>
            <Button
              title={t('workspace.managed.newFile')}
              aria-label={t('workspace.managed.newFile')}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setMode('file')
                setName('')
                setDraft('')
                setError(null)
              }}
            >
              <FilePlus2 />
            </Button>
            <Button
              title={t('workspace.managed.upload')}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => uploadRef.current?.click()}
            >
              <Upload />
              <span className="sr-only">{t('workspace.managed.upload')}</span>
            </Button>
            <input
              ref={uploadRef}
              className="hidden"
              type="file"
              multiple={Boolean(onUploadFiles)}
              aria-label={t('workspace.managed.upload')}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (onUploadFiles) onUploadFiles(files)
                else if (files[0]) void upload(files[0])
              }}
            />
          </div>
          {mode && (
            <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-alt)] p-3">
              <label className="block space-y-1 text-caption">
                <span>{mode === 'folder' ? t('workspace.managed.folderName') : t('workspace.managed.fileName')}</span>
                <Input value={name} maxLength={255} onChange={(event) => setName(event.target.value)} disabled={busy} />
              </label>
              {mode === 'file' && (
                <label className="block space-y-1 text-caption">
                  <span>{t('workspace.managed.editContent')}</span>
                  <Textarea
                    value={draft}
                    rows={9}
                    onChange={(event) => setDraft(event.target.value)}
                    disabled={busy}
                    className="min-h-44 font-mono"
                  />
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={
                    busy ||
                    !validName(name) ||
                    (mode === 'file' && new TextEncoder().encode(draft).length > MAX_TEXT_BYTES)
                  }
                  onClick={() =>
                    void change(
                      mode,
                      mode === 'file' ? 'PUT' : 'POST',
                      mode === 'file'
                        ? { path: pathFor(name), text: draft, expected_sha256: 'absent' }
                        : { path: pathFor(name) },
                    )
                  }
                >
                  {t('workspace.managed.create')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setMode(null)
                    setError(null)
                  }}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {editable && (
        <>
          <div className="ws-bar">
            {heading}
            {pending && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  onDraft?.(null)
                }}
              >
                {t('agentSetup.discard')}
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy || !changed || tooLarge || conflict}
              onClick={() =>
                void change(
                  'file',
                  'PUT',
                  { path: filePath!, text, expected_sha256: pending?.sha ?? fileData!.snapshot!.sha256! },
                  true,
                )
              }
            >
              <Save />
              {t('common.save')}
            </Button>

            {tooLarge && (
              <span className="text-caption text-[var(--color-destructive)]">
                {t('workspace.managed.textTooLarge')}
              </span>
            )}
          </div>
          {conflict && <p role="alert">{t('workspace.managed.conflict')}</p>}
          <WorkspaceText
            aria-label={t('workspace.managed.editContent')}
            value={text}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value
              if (!onDraft) setDraft(next)
              else
                onDraft(
                  next === fileData!.snapshot!.text
                    ? null
                    : {
                        text: next,
                        sha: pending?.sha ?? fileData!.snapshot!.sha256!,
                        machine: pending ? pending.machine : fileData!.machine_id,
                        cwd: pending ? pending.cwd : fileData!.snapshot!.cwd,
                      },
                )
            }}
          />
        </>
      )}
      {error && (
        <p role="alert" className="text-caption text-[var(--color-destructive)]">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-caption text-[var(--color-foreground-muted)]">
          {notice}
        </p>
      )}
    </div>
  )
}
