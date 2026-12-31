import type { ChatMessage } from '@/hooks/useWebSocket'
import { isDeletedMessage } from '@/lib/messageEdits'

/**
 * What to send again for a failed answer, or ``null`` (ROOM-24). The notice
 * names the message it was for. Only its author may send that again; an
 * agent's question is retried by the agent.
 */
export function retryRequest(notice: ChatMessage, messages: ChatMessage[], myParticipantId: string | null | undefined) {
  const id = notice.metadata?.retry_message_id
  if (typeof id !== 'string' || !myParticipantId) return null
  const request = messages.find(entry => entry.id === id)
  if (!request || request.participant_id !== myParticipantId || isDeletedMessage(request)) return null
  const { mentions, references } = request.metadata ?? {}
  return {
    content: request.content,
    metadata: { ...(mentions ? { mentions } : {}), ...(references ? { references } : {}) },
    rootMessageId: request.root_message_id ?? undefined,
  }
}
