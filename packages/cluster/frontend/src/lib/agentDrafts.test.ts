// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  dropAgentDrafts,
  readWorkDrafts,
  saveWorkDrafts,
  dropDraft,
  mergeDraft,
  readDraft,
  saveDraft,
  setDraftOwner,
  type WorkingFile,
} from './agentDrafts'
import { clearAuthSession } from './authStorage'

const row: WorkingFile = {
  path: 'AGENTS.md',
  content: 'private',
  originalContent: 'old',
  dirty: true,
  deleted: false,
  updated_at: '',
  virtual: true,
}
beforeEach(() => setDraftOwner({ id: 'u1', is_admin: true }))
afterEach(() => setDraftOwner(null))
const warned = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

it('warns until all pending drafts have been resolved, without writing them to storage', () => {
  saveDraft('a', [row], row.path)
  saveDraft('b', [row], row.path)
  expect(JSON.stringify(localStorage)).not.toContain('private')
  expect(JSON.stringify(sessionStorage)).not.toContain('private')
  dropDraft('a')
  expect(warned()).toBe(true)
  dropDraft('b')
  expect(warned()).toBe(false)
})
it('clears admin drafts after access changes, account switches and logout', () => {
  saveDraft('a', [row], row.path)
  setDraftOwner({ id: 'u2', is_admin: true })
  expect(readDraft('a')).toBeUndefined()
  saveDraft('a', [row], row.path)
  setDraftOwner({ id: 'u2', is_admin: false })
  expect(readDraft('a')).toBeUndefined()
  setDraftOwner({ id: 'u1', is_admin: true })
  saveDraft('a', [row], row.path)
  clearAuthSession()
  expect(readDraft('a')).toBeUndefined()
  expect(warned()).toBe(false)
})
it('preserves unrelated files and treats identical or already deleted rows as saved', () => {
  const extra = { ...row, path: 'skills/test/SKILL.md', virtual: false, dirty: false }
  const saved = { ...row, originalContent: row.content, dirty: false }
  expect(mergeDraft([extra, saved], [row])).toEqual({ files: [extra, saved], conflicts: [] })
  expect(mergeDraft([saved], [{ ...extra, deleted: true }])).toEqual({ files: [saved], conflicts: [] })
})
it('does not replace another writer’s new file or delete their modified version', () => {
  const theirs = { ...row, originalContent: 'server', content: 'server', dirty: false }
  expect(mergeDraft([theirs], [{ ...row, originalContent: null }]).conflicts).toEqual([row.path])
  expect(mergeDraft([theirs], [{ ...row, deleted: true }]).conflicts).toEqual([row.path])
})

it('keeps work files independent of instruction saves and clears both when access ends', () => {
  const work = new Map([['a.md', { text: 'local work', sha: 'original', machine: 'm', cwd: '/a' }]])
  saveDraft('a', [row], row.path)
  saveWorkDrafts('a', work)
  dropDraft('a')
  expect(warned()).toBe(true)
  expect(readWorkDrafts('a')).toEqual(work)
  expect(readWorkDrafts('b')).toBeUndefined()
  expect(JSON.stringify(localStorage)).not.toContain('local work')
  dropAgentDrafts('a')
  expect(warned()).toBe(false)
  saveWorkDrafts('a', work)
  setDraftOwner({ id: 'u2', is_admin: true })
  expect(readWorkDrafts('a')).toBeUndefined()
  expect(warned()).toBe(false)
})
