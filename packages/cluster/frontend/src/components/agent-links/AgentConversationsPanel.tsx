import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronDown, MessageSquare, MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAgentConversations } from '@/hooks/useAgentConversations'
import { useRooms } from '@/hooks/useRooms'
import { useLocale } from '@/i18n/LocaleProvider'

interface Props {
  settings?: ReactNode
  agentId: string
  user: { id: string; is_admin: boolean } | null
}
export default function AgentConversationsPanel({ agentId, user, settings }: Props) {
  const { t } = useLocale()
  const navigate = useNavigate()
  const { createAgentDM } = useRooms()
  const { rooms, loading, errorStatus, refresh } = useAgentConversations(agentId, user?.id ?? null)
  const [creating, setCreating] = useState(false)
  const [failed, setFailed] = useState(false)
  const busy = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function create() {
    if (!user?.is_admin || busy.current) return
    busy.current = true
    setCreating(true)
    setFailed(false)
    try {
      const room = await createAgentDM(agentId)
      if (mounted.current) navigate(`/rooms/${room.id}`)
    } catch {
      if (mounted.current) {
        setFailed(true)
        void refresh()
      }
    } finally {
      busy.current = false
      if (mounted.current) setCreating(false)
    }
  }
  const [choosing, setChoosing] = useState(false)
  const single = rooms.length === 1 ? rooms[0] : null
  const newLabel = t(creating ? 'agentLinks.conversationCreating' : 'agentLinks.newConversation')
  return (
    <section className="mt-3 space-y-2" aria-label={t('agentLinks.conversations')}>
      <div className="flex flex-wrap items-center gap-2">
        {single && (
          <Button asChild className="flex-1 px-3">
            <Link to={`/rooms/${single.id}`} title={single.name}>
              <MessageSquare />{t('agentLinks.openChat')}
            </Link>
          </Button>
        )}
        {rooms.length > 1 && (
          <Button className="flex-1 px-3" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
            <MessageSquare />{t('agentLinks.openChat')}<ChevronDown />
          </Button>
        )}
        {user?.is_admin && !loading && (
          <Button
            onClick={() => void create()}
            disabled={creating}
            variant={rooms.length ? 'ghost' : 'default'}
            size={rooms.length ? 'icon' : 'default'}
            className={rooms.length ? 'order-last' : 'flex-1 px-3'}
            aria-label={newLabel}
            title={newLabel}
          >
            <MessageSquarePlus />
            {!rooms.length && newLabel}
          </Button>
        )}
        {settings}
      </div>
      {failed && <p role="alert" className="text-[var(--color-danger)]">{t('agentLinks.conversationCreateFailed')}</p>}
      {loading ? (
        <p role="status">{t('agentLinks.conversationLoading')}</p>
      ) : errorStatus !== null ? (
        <div role="alert">
          {t('agentLinks.conversationLoadFailed')}
          <Button variant="link" onClick={() => void refresh()}>{t('common.retry')}</Button>
        </div>
      ) : !rooms.length && !user?.is_admin ? (
        <p className="text-[var(--color-foreground-muted)]">{t('agentLinks.conversationEmpty')}</p>
      ) : rooms.length > 1 && choosing && (
        <ul className="max-h-48 divide-y overflow-y-auto" aria-label={t('agentLinks.conversations')}>
          {rooms.map(room => (
            <li key={room.id}>
              <Link to={`/rooms/${room.id}`} className="flex min-h-[var(--target-touch)] items-center px-1 py-1 text-[var(--color-link)] hover:underline">
                {room.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
