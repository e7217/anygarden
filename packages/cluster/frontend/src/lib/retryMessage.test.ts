import { expect, it } from 'vitest'
import type { ChatMessage } from '@/hooks/useWebSocket'
import { retryRequest } from './retryMessage'

const message = (overrides: Partial<ChatMessage>) => ({ id: 'm', room_id: 'room-1', content: '', participant_id: 'me', metadata: {}, created_at: '', ...overrides }) as ChatMessage
const notice = message({ id: 'notice', participant_id: 'agent', metadata: { retry_message_id: 'ask' } })
const mentions = [{ type: 'user', id: 'agent' }]
const ask = message({ id: 'ask', content: '<@user:agent> check', root_message_id: 'root', metadata: { mentions, references: ['file'], turn_id: 'old' } })

it('[ROOM-24] sends the same request to the same thread, without the old turn', () => {
  expect(retryRequest(notice, [ask, notice], 'me')).toEqual({ content: ask.content, metadata: { mentions, references: ['file'] }, rootMessageId: 'root' })
})

it.each([
  ['someone else asked', { ...ask, participant_id: 'other' }, 'me'],
  ['the viewer is not in the room', { ...ask, participant_id: null }, null],
  ['the request was deleted', { ...ask, metadata: { deleted_at: '2026-12-31T00:00:00Z' } }, 'me'],
  ['the request is not loaded', { ...ask, id: 'another' }, 'me'],
])('[ROOM-24] offers nothing when %s', (_why, request, me) => {
  expect(retryRequest(notice, [request as ChatMessage], me)).toBeNull()
})
