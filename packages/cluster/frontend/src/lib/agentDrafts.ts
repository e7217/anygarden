import type { AgentFile } from '@/hooks/useAgents'

export type WorkingFile = AgentFile & {
  originalContent: string | null
  dirty: boolean
  deleted: boolean
  virtual?: boolean
}
interface Draft {
  edits: WorkingFile[]
  selectedPath: string | null
}

// Sensitive instructions never go into browser storage, history or the URL.
export type WorkDraft = { text: string; sha: string; machine: string | null; cwd: string | null }
const workDrafts = new Map<string, Map<string, WorkDraft>>()
const drafts = new Map<string, Draft>()
let owner: string | null = null
function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}
export function setDraftOwner(user: { id: string; is_admin: boolean } | null) {
  const next = user?.is_admin ? user.id : null
  if (owner === next && next) return
  owner = next
  drafts.clear()
  workDrafts.clear()
  if (typeof window !== 'undefined') window.removeEventListener('beforeunload', warn)
}
export function readWorkDrafts(id: string) {
  return workDrafts.get(id)
}
export function saveWorkDrafts(id: string, changes: Map<string, WorkDraft>) {
  if (!owner) return
  if (changes.size) workDrafts.set(id, changes)
  else workDrafts.delete(id)
  syncWarning()
}
function syncWarning() {
  if (drafts.size || workDrafts.size) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
}
export function dropAgentDrafts(id: string) {
  workDrafts.delete(id)
  dropDraft(id)
}
export function dropDraft(id: string) {
  drafts.delete(id)
  syncWarning()
}
export function readDraft(id: string) {
  return drafts.get(id)
}
export function saveDraft(id: string, files: WorkingFile[], selectedPath: string | null) {
  if (!owner) return
  const edits = files.filter((f) => (f.deleted ? f.originalContent !== null : f.dirty))
  if (!edits.length) return dropDraft(id)
  drafts.set(id, { edits, selectedPath })
  syncWarning()
}

// Merge only local edits. Never conceal unrelated upstream changes or forget a
// removed file. A repeated save after a partial success can skip confirmed rows.
export function mergeDraft(fresh: WorkingFile[], edits: WorkingFile[]) {
  const rows = new Map(fresh.map((f) => [f.path, f]))
  const conflicts: string[] = []
  for (const edit of edits) {
    const server = rows.get(edit.path)
    if (edit.deleted ? !server : server?.content === edit.content) continue
    if ((server?.originalContent ?? null) !== edit.originalContent) conflicts.push(edit.path)
    rows.set(edit.path, edit)
  }
  return { files: [...rows.values()], conflicts }
}
