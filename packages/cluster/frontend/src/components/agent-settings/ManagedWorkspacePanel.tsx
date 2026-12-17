import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ImageIcon,
  ArrowLeft,
  Download,
  FileArchive,
  FileText,
  Folder,
  Search,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useFeedback } from '@/components/feedback/FeedbackProvider'
import { useManagedWorkspace, type WorkspaceEntry } from '@/hooks/useManagedWorkspace'
import { useLocale } from '@/i18n/LocaleProvider'
import './workspace.css'
import { readWorkDrafts, saveWorkDrafts, type WorkDraft } from '@/lib/agentDrafts'
import ManagedWorkspaceEditor from './ManagedWorkspaceEditor'
import {
  changeWorkspace,
  downloadWorkspaceArchive,
  downloadWorkspaceFile,
  fetchWorkspaceFile,
  isImagePath,
  uploadWorkspaceFiles,
  validEntryName,
  type TransferLimits,
  type UploadOutcome,
} from './workspaceFiles'

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MiB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`
  return `${bytes} B`
}

export type ExplorerView = 'list' | 'manifest' | 'work'
interface ExplorerRoot {
  name: string
  view: ExplorerView
  setView: (view: ExplorerView) => void
  controls: ReactNode
  forms: ReactNode
  tree: (filter: string) => ReactNode
  editor: ReactNode
  description: string
  saving: boolean
}
interface Props {
  agentId: string | null
  root?: ExplorerRoot
  onDirtyChange?: (dirty: boolean) => void
}

export default function ManagedWorkspacePanel({ agentId, root, onDirtyChange }: Props) {
  return <Explorer key={agentId} agentId={agentId} root={root} onDirtyChange={onDirtyChange} />
}

function Explorer({ agentId, root, onDirtyChange }: Props) {
  const { t, formatDate } = useLocale()
  const { confirm } = useFeedback()
  const workspace = useManagedWorkspace(agentId)
  const folder = workspace.folderData
  const filePath = !root || root.view === 'work' ? workspace.filePath : null
  const file = filePath ? workspace.fileData : null
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [drafts, setDrafts] = useState(() => (agentId && readWorkDrafts(agentId)) || new Map<string, WorkDraft>())
  const rootFolder = workspace.folders.get('')
  // Machine paths are rooted at either <agent>/ or <agent>/workspace/.
  // Only display the latter prefix. Never send it back in relative API paths.
  const nested = rootFolder?.snapshot?.cwd?.endsWith('/workspace')
  const prefix = nested ? 'workspace/' : ''
  const dirtyUnder = (path: string) => [...drafts.keys()].some((key) => key === path || key.startsWith(path + '/'))
  useEffect(() => {
    onDirtyChange?.(drafts.size > 0)
  }, [drafts.size, onDirtyChange])
  useEffect(() => {
    if (agentId) saveWorkDrafts(agentId, drafts)
  }, [agentId, drafts])
  function setDraft(path: string, draft: WorkDraft | null) {
    setDrafts((previous) => {
      const next = new Map(previous)
      if (draft) next.set(path, draft)
      else next.delete(path)
      return next
    })
  }
  const result = file ?? folder
  const snapshot = result?.snapshot
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ path: string; name: string; value: string } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [uploads, setUploads] = useState<UploadOutcome[]>([])
  const [image, setImage] = useState<{ path: string; url: string | null } | null>(null)
  const imageUrl = image?.path === filePath ? image?.url : null
  const [progress, setProgress] = useState<{ name: string; loaded: number; total: number | null } | null>(null)
  const dragDepth = useRef(0)

  const token = folder?.status === 'ready' ? (folder.snapshot?.edit_token ?? null) : null
  const canEdit = Boolean(folder?.can_edit && token)
  const canManage = Boolean(folder?.can_manage_files && token)
  // #914 — large files and folder zips over HTTP on machines that support it.
  const limits: TransferLimits | null =
    folder?.can_transfer && folder.transfer_max_bytes && folder.archive_max_bytes
      ? { transferMax: folder.transfer_max_bytes, archiveMax: folder.archive_max_bytes }
      : null
  const trackProgress = (name: string) => (loaded: number, total: number | null) => setProgress({ name, loaded, total })
  const canPreviewImage = Boolean(
    agentId &&
      filePath &&
      file?.can_manage_files &&
      file.status === 'ready' &&
      file.snapshot?.preview_status !== 'text' &&
      isImagePath(filePath),
  )

  useEffect(() => {
    setImage(null)
    if (!canPreviewImage || !agentId || !filePath) return
    const abort = new AbortController()
    let url: string | null = null
    fetchWorkspaceFile(agentId, filePath, abort.signal)
      .then((blob) => {
        if (abort.signal.aborted) return
        url = URL.createObjectURL(blob)
        setImage({ path: filePath, url })
      })
      .catch(() => {
        if (!abort.signal.aborted) setImage({ path: filePath, url: null })
      })
    return () => {
      abort.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [canPreviewImage, agentId, filePath])

  useEffect(() => {
    setUploads([])
    setRenaming(null)
    setActionError(null)
  }, [agentId, workspace.folder])

  const statusMessage = (status: string) => {
    const messages: Record<string, string> = {
      not_placed: t('workspace.managed.notPlaced'),
      offline: t('workspace.managed.offline'),
      unsupported: t('workspace.managed.unsupported'),
      not_ready: t('workspace.managed.notReady'),
      stale: t('workspace.managed.stale'),
      blocked: t('workspace.managed.blocked'),
      not_found: t('workspace.managed.notFound'),
      too_many_entries: t('workspace.managed.tooMany'),
      timeout: t('workspace.managed.timeout'),
      busy: t('workspace.managed.busy'),
      conflict: t('workspace.managed.conflict'),
      too_large: limits
        ? t('workspace.managed.tooLargeLimit', { limit: formatBytes(limits.transferMax) })
        : t('workspace.managed.uploadTooLarge'),
    }
    return messages[status] ?? t('workspace.managed.writeFailed')
  }
  const permission: Record<string, string> = {
    restricted: t('workspace.managed.restricted'),
    standard: t('workspace.managed.standard'),
    trusted: t('workspace.managed.trusted'),
  }
  const agentStates: Record<string, string> = {
    running: t('admin.agentSettings.state.running'),
    starting: t('admin.agentSettings.state.starting'),
    stopping: t('admin.agentSettings.state.stopping'),
    stopped: t('admin.agentSettings.state.stopped'),
    pending: t('admin.agentSettings.state.pending'),
    crashed: t('admin.agentSettings.state.crashed'),
    failed: t('admin.agentSettings.state.failed'),
    idle: t('admin.agentSettings.state.idle'),
  }
  const parentOf = (path: string) => path.split('/').slice(0, -1).join('/')
  const tokenFor = (path: string) => workspace.folders.get(parentOf(path))?.snapshot?.edit_token

  async function run(path: string, action: () => Promise<string>) {
    if (busy) return
    setBusy(true)
    setActionError(null)
    try {
      const status = await action()
      if (status !== 'ready') setActionError(statusMessage(status))
      await workspace.openFolder(parentOf(path))
    } catch {
      setActionError(t('workspace.managed.writeFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function download(path: string) {
    if (!agentId || busy) return
    setActionError(null)
    setBusy(true)
    try {
      await downloadWorkspaceFile(agentId, path, { limits, onProgress: trackProgress(path.split('/').pop() ?? path) })
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : 'failed'
      setActionError(
        reason === 'too_large'
          ? limits
            ? t('workspace.managed.tooLargeLimit', { limit: formatBytes(limits.transferMax) })
            : t('workspace.managed.downloadTooLarge')
          : t('workspace.managed.downloadFailed'),
      )
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  async function downloadZip(path: string) {
    if (!agentId || !limits || busy) return
    setActionError(null)
    setBusy(true)
    const name = path ? path.split('/').pop()! : t('agentSetup.managedWorkspace')
    try {
      await downloadWorkspaceArchive(agentId, path, 'workspace', trackProgress(`${name}.zip`))
    } catch (cause) {
      setActionError(
        cause instanceof Error && cause.message === 'too_large'
          ? t('workspace.managed.archiveTooLarge', { limit: formatBytes(limits.archiveMax) })
          : t('workspace.managed.downloadFailed'),
      )
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  async function remove(entry: WorkspaceEntry, path: string) {
    const token = tokenFor(path)
    if (dirtyUnder(path)) return setActionError(t('workspace.explorer.dirtyPath'))
    if (!agentId || !token) return
    const ok = await confirm({
      title: t('workspace.managed.deleteTitle', { name: entry.name }),
      description: entry.kind === 'directory' ? t('workspace.managed.deleteFolder') : t('workspace.managed.deleteFile'),
      confirmLabel: t('workspace.managed.delete'),
      destructive: true,
    })
    if (!ok) return
    await run(path, () => changeWorkspace(agentId, 'delete', { path, edit_token: token }))
  }

  async function rename() {
    if (!renaming) return
    const { path } = renaming
    const token = tokenFor(path)
    if (dirtyUnder(path)) return setActionError(t('workspace.explorer.dirtyPath'))
    if (!agentId || !token || !validEntryName(renaming.value) || renaming.value === renaming.name) return
    const { value } = renaming
    setRenaming(null)
    await run(path, () => changeWorkspace(agentId, 'rename', { path, new_name: value, edit_token: token }))
  }

  async function upload(files: File[]) {
    if (!agentId || !token || files.length === 0 || busy) return
    if (files.some((file) => dirtyUnder([workspace.folder, file.name].filter(Boolean).join('/')))) {
      setActionError(t('workspace.explorer.dirtyPath'))
      return
    }
    setBusy(true)
    setActionError(null)
    setUploads([])
    try {
      const outcomes = await uploadWorkspaceFiles(agentId, workspace.folder, files, token, {
        limits,
        onProgress: (name, loaded, total) => setProgress({ name, loaded, total }),
        canReplace: canManage,
        confirmReplace: (name) =>
          confirm({
            title: t('workspace.managed.replaceTitle', { name }),
            description: t('workspace.managed.replaceDescription'),
            confirmLabel: t('workspace.managed.replace'),
            destructive: true,
          }),
      })
      setUploads(outcomes)
      await workspace.openFolder(workspace.folder)
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  const dropEnabled = canEdit && !workspace.loading && !busy
  const dragProps = dropEnabled
    ? {
        onDragEnter: (event: DragEvent) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          dragDepth.current += 1
          setDragging(true)
        },
        onDragOver: (event: DragEvent) => {
          if (!event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
        },
        onDragLeave: () => {
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDragging(false)
        },
        onDrop: (event: DragEvent) => {
          event.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          void upload(Array.from(event.dataTransfer.files))
        },
      }
    : {}

  const outcomeLabel: Record<UploadOutcome['status'], string> = {
    uploaded: t('workspace.managed.uploaded'),
    skipped: t('workspace.managed.skipped'),
    failed: t('workspace.managed.uploadFailed'),
  }

  function toggle(path: string) {
    const open = workspace.folders.has(path) && !collapsed.has(path)
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (open) next.add(path)
      else next.delete(path)
      return next
    })
    if (!open) void workspace.openFolder(path)
    else if (path && (workspace.folder === path || workspace.folder.startsWith(path + '/'))) {
      void workspace.openFolder(parentOf(path))
    }
  }

  function renderFolder(parent: string, depth: number): ReactNode {
    const data = workspace.folders.get(parent)
    if (data?.status !== 'ready' || !data.snapshot) return null
    const { entries, next_cursor } = data.snapshot
    const canManage = data.can_manage_files && data.snapshot.edit_token
    return (
      <>
        {!entries.length && !filter && (
          <p className="p-3 text-caption text-[var(--color-foreground-muted)]">
            {t('workspace.managed.empty')}
            {dropEnabled && ` ${t('workspace.managed.dropHint')}`}
          </p>
        )}
        {entries.map((entry) => {
          const path = parent ? parent + '/' + entry.name : entry.name
          const directory = entry.kind === 'directory'
          const open = directory && workspace.folders.has(path) && (!!filter || !collapsed.has(path))
          if (filter && !visiblePaths.has(path)) return null
          const Icon = directory
            ? Folder
            : entry.kind === 'link'
              ? Link2
              : isImagePath(path)
                ? ImageIcon
                : /\.zip$/i.test(path)
                  ? FileArchive
                  : FileText
          return (
            <div key={path}>
              <div className="ws-row group">
                {renaming?.path === path ? (
                  <form
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-2 px-3 py-1.5"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void rename()
                    }}
                  >
                    <Input
                      autoFocus
                      aria-label={t('workspace.managed.newName')}
                      value={renaming.value}
                      maxLength={255}
                      onChange={(event) => setRenaming({ path, name: entry.name, value: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setRenaming(null)
                      }}
                      className="min-w-0 flex-1"
                      data-testid="workspace-rename-input"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={busy || !validEntryName(renaming.value) || renaming.value === entry.name}
                    >
                      {t('common.save')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(null)}>
                      {t('common.cancel')}
                    </Button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      style={{ paddingLeft: 8 + 16 * depth + (directory ? 0 : 18) }}
                      aria-expanded={directory ? open : undefined}
                      aria-current={path === filePath ? 'true' : undefined}
                      data-testid={`workspace-entry-${path}`}
                      title={prefix + path}
                      disabled={entry.kind === 'link' || entry.kind === 'unavailable'}
                      onClick={() => {
                        if (directory) toggle(path)
                        else {
                          root?.setView('work')
                          void workspace.openFile(path)
                        }
                      }}
                    >
                      {directory && (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
                      <Icon size={15} aria-hidden />
                      <span className={directory ? 'truncate font-semibold' : 'truncate'}>{entry.name}</span>
                      {drafts.has(path) && (
                        <span className="ws-dirty" aria-label={t('agentSetup.draft')}>
                          •
                        </span>
                      )}
                      {(entry.kind === 'link' || entry.kind === 'unavailable') && (
                        <span className="ml-auto shrink-0 text-badge">{t('workspace.managed.unavailableEntry')}</span>
                      )}
                    </button>
                    {canManage && (entry.kind === 'file' || entry.kind === 'directory') && (
                      <div className="ws-actions">
                        {entry.kind === 'file' && (
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busy}
                            aria-label={t('workspace.managed.downloadName', { name: entry.name })}
                            title={t('workspace.managed.download')}
                            onClick={() => void download(path)}
                            data-testid={`workspace-download-${entry.name}`}
                          >
                            <Download />
                          </Button>
                        )}
                        {entry.kind === 'directory' && limits && (
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busy}
                            aria-label={t('workspace.managed.downloadZipName', { name: entry.name })}
                            title={t('workspace.managed.downloadZip')}
                            onClick={() => void downloadZip(path)}
                            data-testid={`workspace-zip-${entry.name}`}
                          >
                            <FileArchive />
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          aria-label={t('workspace.managed.renameName', { name: entry.name })}
                          title={t('workspace.managed.rename')}
                          onClick={() => setRenaming({ path, name: entry.name, value: entry.name })}
                          data-testid={`workspace-rename-${entry.name}`}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          aria-label={t('workspace.managed.deleteName', { name: entry.name })}
                          title={t('workspace.managed.delete')}
                          onClick={() => void remove(entry, path)}
                          data-testid={`workspace-delete-${entry.name}`}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
              {open && renderFolder(path, depth + 1)}
            </div>
          )
        })}
        {next_cursor && (
          <Button
            variant="ghost"
            size="sm"
            disabled={workspace.loading}
            onClick={() => void workspace.loadMore(parent)}
          >
            {t('workspace.managed.loadMore')}
          </Button>
        )}
      </>
    )
  }
  // Returning to the tree should neither refetch a directory nor drop its loaded pages.
  const list = root?.view === 'list' || (!root && !filePath)
  const instructionRows = root?.tree(filter)
  const visiblePaths = new Set<string>()
  if (filter) {
    for (const [parent, directory] of workspace.folders) {
      for (const entry of directory.snapshot?.entries ?? []) {
        const path = [parent, entry.name].filter(Boolean).join('/')
        if (!(prefix + path).toLowerCase().includes(filter)) continue
        for (let part = path; part; part = parentOf(part)) visiblePaths.add(part)
      }
    }
  }
  const showWorkTree = !filter || visiblePaths.size > 0
  const noResults = !showWorkTree && Array.isArray(instructionRows) && !instructionRows.some(Boolean)
  const back = () => {
    root?.setView('list')
    if (filePath && !root) void workspace.openFolder(workspace.folder)
  }
  const heading = filePath && (
    <>
      <strong className="min-w-0 flex-1 truncate" title={prefix + filePath}>
        {prefix + filePath}
      </strong>
      {file?.can_manage_files && file.status === 'ready' && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('workspace.managed.download')}
          onClick={() => void download(filePath)}
          data-testid="workspace-download-current"
        >
          <Download />
        </Button>
      )}
    </>
  )
  const editable =
    canEdit &&
    file?.can_edit !== false &&
    file?.status === 'ready' &&
    file.snapshot?.preview_status === 'text' &&
    !!file.snapshot.sha256
  const status = (
    <>
      {workspace.loading && (
        <p role="status" className="flex items-center gap-2 text-caption text-[var(--color-foreground-muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('workspace.managed.loading')}
        </p>
      )}
      {workspace.failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-[var(--color-destructive)]">
          <p>{t('workspace.managed.failed')}</p>
          <Button variant="outline" size="sm" onClick={() => void workspace.retry()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {!workspace.loading && result && result.status !== 'ready' && (
        <p role="status" className="text-caption text-[var(--color-foreground-muted)]">
          {statusMessage(result.status)}
        </p>
      )}
    </>
  )
  const workEditor = filePath && (
    <>
      {status}
      {!editable && <div className="ws-bar">{heading}</div>}
      {agentId && editable && folder && (
        <ManagedWorkspaceEditor
          heading={heading}
          key={filePath}
          agentId={agentId}
          folder={workspace.folder}
          filePath={filePath}
          folderData={folder}
          fileData={file}
          pending={drafts.get(filePath)}
          onDraft={(draft) => setDraft(filePath, draft)}
          reloadFolder={() => workspace.openFolder(workspace.folder)}
          reloadFile={(path) => workspace.openFile(path)}
        />
      )}
      {file?.status === 'ready' && file.snapshot?.preview_status === 'text' && !editable && (
        <pre
          className="max-h-full overflow-auto rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-alt)] p-3 text-badge leading-relaxed"
          aria-label={t('workspace.managed.preview')}
        >
          <code>{file.snapshot.text}</code>
        </pre>
      )}
      {imageUrl && (
        <img
          onError={() => setImage({ path: filePath, url: null })}
          src={imageUrl}
          alt={t('workspace.managed.imagePreview', { name: filePath.split('/').pop() ?? '' })}
          className="max-h-full max-w-full rounded-[var(--radius-md)] border border-[var(--color-border)] object-contain"
          data-testid="workspace-image-preview"
        />
      )}
      {canPreviewImage && image?.path !== filePath && <p role="status">{t('common.loading')}</p>}
      {!imageUrl &&
        (!canPreviewImage || image?.path === filePath) &&
        file?.status === 'ready' &&
        file.snapshot?.preview_status === 'binary' && (
          <p className="text-caption text-[var(--color-foreground-muted)]">{t('workspace.managed.binary')}</p>
        )}
      {!imageUrl &&
        (!canPreviewImage || image?.path === filePath) &&
        file?.status === 'ready' &&
        file.snapshot?.preview_status === 'too_large' && (
          <p className="text-caption text-[var(--color-foreground-muted)]">{t('workspace.managed.tooLarge')}</p>
        )}
    </>
  )
  return (
    <section data-testid="managed-workspace-panel" aria-busy={workspace.loading || busy} className="ws-panel">
      <div className="ws-explorer" data-list={list} inert={root?.saving}>
        <div className="ws-tree">
          <div className="ws-bar">
            <strong className="min-w-0 flex-1 truncate" title={root?.name}>
              {root?.name ?? t('agentSetup.managedWorkspace')} /
            </strong>
            {root?.controls}
          </div>
          <label className="ws-search">
            <Search size={15} />
            <input
              type="search"
              aria-label={t('workspace.explorer.search')}
              placeholder={t('workspace.explorer.search')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {root?.forms}
          <div
            className="ws-entries"
            aria-label={t('workspace.explorer.files')}
            role="group"
            data-testid="workspace-file-list"
            {...dragProps}
          >
            {dragging && (
              <div
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[var(--color-surface-selected)] p-4 text-center text-caption font-medium text-[var(--color-brand-text)]"
                data-testid="workspace-drop-overlay"
              >
                <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t('workspace.managed.dropHere', { folder: prefix + workspace.folder })}
              </div>
            )}

            {instructionRows}
            {noResults && <p role="status">{t('workspace.explorer.empty')}</p>}
            {nested && showWorkTree && (
              <div className="ws-row">
                <button
                  aria-expanded={!collapsed.has('') || !!filter}
                  onClick={() => toggle('')}
                  style={{ paddingLeft: 8 }}
                >
                  {collapsed.has('') && !filter ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  <Folder size={15} />
                  <strong>workspace</strong>
                </button>
              </div>
            )}
            {showWorkTree && (!nested || !collapsed.has('') || filter) && renderFolder('', nested ? 1 : 0)}
            {!filePath && status}
          </div>
          <div className="ws-tools">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <span className="min-w-0 flex-1 truncate" title={prefix + workspace.folder}>
                /{prefix}
                {workspace.folder}
              </span>
              {limits && (
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={busy}
                  aria-label={t('workspace.managed.downloadFolderZip')}
                  title={t('workspace.managed.downloadFolderZip')}
                  onClick={() => void downloadZip(workspace.folder)}
                  data-testid="workspace-download-folder-zip"
                >
                  <FileArchive />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                disabled={!agentId || workspace.loading || busy}
                onClick={() => void (filePath ? workspace.refresh() : workspace.openFolder(workspace.folder))}
                title={t('common.refresh')}
                aria-label={t('common.refresh')}
              >
                <RefreshCw className={workspace.loading ? 'animate-spin' : ''} />
              </Button>
            </div>
            {agentId && canEdit && folder && (
              <ManagedWorkspaceEditor
                key={workspace.folder}
                agentId={agentId}
                folder={workspace.folder}
                filePath={null}
                folderData={folder}
                fileData={null}
                reloadFolder={() => workspace.openFolder(workspace.folder)}
                reloadFile={(path) => workspace.openFile(path)}
                onUploadFiles={(files) => void upload(files)}
              />
            )}
          </div>
        </div>
        <div className="ws-preview">
          {!list && (
            <Button
              variant="ghost"
              size="sm"
              className="ws-back"
              onClick={back}
              aria-label={t('workspace.managed.back')}
            >
              <ArrowLeft />
              {t('workspace.explorer.files')}
            </Button>
          )}
          {filePath ? workEditor : root?.editor}
        </div>
      </div>
      {progress && (
        <div role="status" className="space-y-1 text-caption" data-testid="workspace-transfer-progress">
          <p className="break-all">{t('workspace.managed.transferring', { name: progress.name })}</p>
          <div
            className="h-2 overflow-hidden rounded-full bg-[var(--color-surface-alt)]"
            role="progressbar"
            aria-label={progress.name}
            aria-valuemin={0}
            aria-valuemax={progress.total ?? undefined}
            aria-valuenow={progress.loaded}
          >
            <div
              className="h-full bg-[var(--color-brand)] motion-safe:transition-[width]"
              style={{ width: progress.total ? `${Math.min(100, (progress.loaded / progress.total) * 100)}%` : '100%' }}
            />
          </div>
          <p className="text-caption font-medium text-[var(--color-foreground-muted)]">
            {progress.total
              ? t('workspace.managed.progress', {
                  loaded: formatBytes(progress.loaded),
                  total: formatBytes(progress.total),
                })
              : formatBytes(progress.loaded)}
          </p>
        </div>
      )}
      {uploads.length > 0 && (
        <div
          role="status"
          className="space-y-1 rounded-[var(--radius-md)] border border-[var(--color-border)] p-3 text-caption"
          data-testid="workspace-upload-results"
        >
          <p className="font-medium">{t('workspace.managed.uploadResults')}</p>
          <ul className="space-y-0.5">
            {uploads.map((outcome, index) => (
              <li key={`${outcome.name}-${index}`} className="flex flex-wrap gap-x-2">
                <span className="min-w-0 break-all">{outcome.name}</span>
                <span
                  className={
                    outcome.status === 'failed' ? 'text-[var(--color-danger)]' : 'text-[var(--color-foreground-muted)]'
                  }
                >
                  {outcomeLabel[outcome.status]}
                  {outcome.reason ? ` — ${statusMessage(outcome.reason)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {actionError && (
        <p role="alert" className="text-caption text-[var(--color-destructive)]">
          {actionError}
        </p>
      )}

      <details className="space-y-2 px-4 text-caption text-[var(--color-foreground-muted)]">
        <summary className="cursor-pointer py-3">
          {t('workspace.explorer.details')}
          {result?.machine_name && ` · ${result.machine_name}`}
        </summary>
        <p>{root?.description}</p>
        <p className="text-caption leading-relaxed text-[var(--color-foreground-muted)]">
          {t('workspace.managed.hint')}
        </p>
        {result?.machine_name && (
          <p className="break-words text-caption">
            {t('workspace.managed.machine')}: {result.machine_name}
          </p>
        )}
        {snapshot?.cwd && (
          <dl className="grid gap-2 text-badge sm:grid-cols-[auto_1fr]">
            <dt className="text-[var(--color-foreground-muted)]">{t('workspace.managed.path')}</dt>
            <dd className="min-w-0 break-all font-mono">{snapshot.cwd}</dd>
            <dt className="text-[var(--color-foreground-muted)]">{t('workspace.managed.runtime')}</dt>
            <dd>
              {snapshot.engine} · {agentStates[result?.agent_state ?? ''] ?? t('admin.agentSettings.state.unknown')}
              {!snapshot.live && ` · ${t('workspace.managed.lastRun')}`}
            </dd>
            <dt className="text-[var(--color-foreground-muted)]">{t('workspace.managed.permission')}</dt>
            <dd>{permission[snapshot.permission_level ?? ''] ?? snapshot.permission_level}</dd>
            {snapshot.reported_at && (
              <>
                <dt className="text-[var(--color-foreground-muted)]">{t('workspace.managed.reported')}</dt>
                <dd>{formatDate(new Date(snapshot.reported_at), { dateStyle: 'short', timeStyle: 'medium' })}</dd>
              </>
            )}
          </dl>
        )}
        {folder?.status === 'ready' && !folder.can_edit && (
          <p className="text-caption text-[var(--color-foreground-muted)]">{t('workspace.managed.editUnavailable')}</p>
        )}
        {folder?.status === 'ready' && folder.can_edit && !folder.can_manage_files && (
          <p className="text-caption text-[var(--color-foreground-muted)]" data-testid="workspace-manage-unavailable">
            {t('workspace.managed.manageUnavailable')}
          </p>
        )}
        {folder?.status === 'ready' && folder.can_manage_files && !folder.can_transfer && (
          <p className="text-caption text-[var(--color-foreground-muted)]" data-testid="workspace-transfer-unavailable">
            {t('workspace.managed.transferUnavailable', { limit: '20 MiB' })}
          </p>
        )}
      </details>
    </section>
  )
}
