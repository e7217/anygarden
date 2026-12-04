import { describe, expect, it } from 'vitest'
import { masterChatHiddenPath, roomIdFromPath } from './masterChat'

describe('[ROOM-17] master chat paths', () => {
  it('hides on sign-in, guest and preview pages only', () => {
    for (const path of ['/login', '/invite/abc', '/g/room-1', '/__preview/federation']) {
      expect(masterChatHiddenPath(path)).toBe(true)
    }
    for (const path of ['/', '/rooms/r1', '/agents/links', '/inbox', '/admin/machines', '/loginx']) {
      expect(masterChatHiddenPath(path)).toBe(false)
    }
  })

  it('reads the room id of a room page', () => {
    expect(roomIdFromPath('/rooms/r-1')).toBe('r-1')
    expect(roomIdFromPath('/rooms/r-1/anything')).toBe('r-1')
    expect(roomIdFromPath('/agents/links')).toBeNull()
  })
})
