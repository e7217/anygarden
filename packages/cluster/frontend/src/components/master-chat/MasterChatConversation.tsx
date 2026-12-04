import { useEffect, useMemo } from 'react'
import ChatArea from '@/components/ChatArea'
import MessageInput from '@/components/MessageInput'
import type { MentionOption } from '@/components/MentionPopover'
import { useOpenTurns } from '@/hooks/useOpenTurns'
import { useRoomParticipants } from '@/hooks/useRoomParticipants'
import { useRooms } from '@/hooks/useRooms'
import { useWebSocket } from '@/hooks/useWebSocket'
import { useLocale } from '@/i18n/LocaleProvider'
import { roomMembers } from '@/lib/participants'

/**
 * The master DM inside the floating panel (#1073). Same pieces as the guest
 * room shell: one socket for this room, mounted only while the panel is
 * open, so closing it disconnects.
 */
export default function MasterChatConversation({ roomId, agentName }: { roomId: string; agentName: string }) {
  const { t } = useLocale()
  const { markRoomRead } = useRooms()
  const { messages, historyLoading, connected, typingUsers, typingStages, typingProgress, typingWork, typingSince, send, sendTyping } = useWebSocket(roomId)
  const { participants } = useRoomParticipants(roomId)
  const { turns: openTurns, cancel: cancelTurns } = useOpenTurns(roomId, typingUsers)

  const members = useMemo(() => roomMembers(participants), [participants])
  // A DM holds one person, its owner: that is whoever opened the panel.
  const myParticipantId = Object.values(members).find(p => p.kind === 'user' && p.role === 'owner')?.id ?? null
  const agent = Object.values(members).find(p => p.kind === 'agent')
  const mentionUsers: MentionOption[] = useMemo(
    () => Object.values(members).map(p => ({
      id: p.id,
      display: p.display_name,
      kind: (p.kind === 'agent' ? 'agent' : 'user') as 'user' | 'agent',
      description: p.description ?? null,
    })),
    [members],
  )

  const newest = messages.length
  useEffect(() => {
    if (!newest) return
    const timer = window.setTimeout(() => void markRoomRead(roomId), 1500)
    return () => window.clearTimeout(timer)
  }, [roomId, newest, markRoomRead])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {agent && agent.online === false && (
        <p role="status" className="border-b border-[var(--color-border)] bg-[var(--color-warning-soft)] px-[var(--space-4)] py-2 text-caption text-[var(--color-foreground)]">
          {t('masterChat.offline', { name: agentName })}
        </p>
      )}
      <ChatArea
        messages={messages}
        loading={historyLoading}
        participants={participants}
        myParticipantId={myParticipantId}
        typingUsers={typingUsers}
        typingStages={typingStages}
        typingProgress={typingProgress}
        typingWork={typingWork}
        typingSince={typingSince}
        openTurns={openTurns}
        onCancelTurns={cancelTurns}
      />
      <MessageInput
        onSend={send}
        onTyping={sendTyping}
        disabled={!connected}
        mentionUsers={mentionUsers}
        mentionRooms={[]}
        roomId={roomId}
        draftKey={`master:${roomId}`}
        autoFocus
      />
    </div>
  )
}
