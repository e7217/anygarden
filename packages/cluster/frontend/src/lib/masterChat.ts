import { apiFetch } from '@/lib/api'

// #1073 — the admin-chosen agent every signed-in user can reach from any page.

export interface MasterAgent {
  id: string
  name: string
  engine: string
  avatar_kind: string | null
  avatar_value: string | null
}

export interface MasterChatInfo {
  agent: MasterAgent | null
  room_id: string | null
  can_designate: boolean
}

/** Fired after the master changes so every mounted widget reloads. */
export const MASTER_CHAT_CHANGED_EVENT = 'anygarden:master-chat:changed'

// Pages with their own session or no product shell: login, guest entry,
// the guest room and the dev-only fixture preview.
const HIDDEN_PREFIXES = ['/invite/', '/g/', '/__preview/']

export function masterChatHiddenPath(pathname: string): boolean {
  return pathname === '/login' || HIDDEN_PREFIXES.some(prefix => pathname.startsWith(prefix))
}

/** Room id of a `/rooms/:roomId` page, else null. */
export function roomIdFromPath(pathname: string): string | null {
  const match = /^\/rooms\/([^/]+)/.exec(pathname)
  return match ? decodeURIComponent(match[1]) : null
}

export async function fetchMasterChat(signal?: AbortSignal): Promise<MasterChatInfo | null> {
  const response = await apiFetch('/api/v1/master-chat', { signal })
  if (!response.ok) return null
  return await response.json() as MasterChatInfo
}

/** This user's DM with the master, made on first use. */
export async function openMasterRoom(): Promise<string> {
  const response = await apiFetch('/api/v1/master-chat/room', { method: 'POST' })
  if (!response.ok) throw new Error(`master room ${response.status}`)
  return (await response.json() as { room_id: string }).room_id
}

export async function designateMaster(agentId: string | null): Promise<MasterChatInfo> {
  const response = await apiFetch('/api/v1/master-chat/settings', {
    method: 'PUT',
    body: JSON.stringify({ agent_id: agentId }),
  })
  if (!response.ok) throw new Error(`master settings ${response.status}`)
  const info = await response.json() as MasterChatInfo
  window.dispatchEvent(new Event(MASTER_CHAT_CHANGED_EVENT))
  return info
}
