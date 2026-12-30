import type { MessageKey } from '@/i18n/messages'
import type { useLocale } from '@/i18n/LocaleProvider'
import { workspaceActionTitle } from '@/lib/workspaceActions'
import { topAlert, type AgentActivity, type AgentAlertKind, type AgentAlerts } from '@/lib/agentLinks'

interface AlertLine { key: string; kind: AgentAlertKind | 'queued'; text: string; roomId?: string | null; href?: string | null }
const CARD_ROOMS = 3
const UNAVAILABLE_KEYS: Record<string, MessageKey> = {
  crashed: 'agentLinks.unavailable.crashed',
  crash_loop: 'agentLinks.unavailable.crashed',
  spawn_failed: 'agentLinks.unavailable.crashed',
  no_machine_for_engine: 'agentLinks.unavailable.noMachine',
  machine_removed: 'agentLinks.unavailable.noMachine',
  machine_busy: 'agentLinks.unavailable.noMachine',
  no_room: 'agentLinks.unavailable.noRoom',
}

type Translate = ReturnType<typeof useLocale>['t']
/** COL-20 — the card lists every alert, each opening its room or item. */
function alertLinesFor(alerts: AgentAlerts, room: (id: string) => string, t: Translate): AlertLine[] {
  const lines: AlertLine[] = []
  const more = (key: string, kind: AlertLine['kind'], shown: number, total: number) => {
    if (total > shown) lines.push({ key: `${key}:more`, kind, text: t('agentLinks.alert.more', { count: total - shown }) })
  }
  for (const id of alerts.failed_rooms.slice(0, CARD_ROOMS)) lines.push({ key: `failed:${id}`, kind: 'issue', text: t('agentLinks.alert.failedRoom', { room: room(id) }), roomId: id })
  more('failed', 'issue', Math.min(CARD_ROOMS, alerts.failed_rooms.length), alerts.failed_rooms.length)
  for (const item of alerts.waiting) lines.push({ key: `wait:${item.id}`, kind: 'waiting', text: t('agentLinks.alert.waitingItem', { title: item.action ? workspaceActionTitle(t, item.action, item.title) : item.title }), roomId: item.room_id, href: item.href })
  more('wait', 'waiting', alerts.waiting.length, alerts.waiting_count)
  for (const id of alerts.unread_rooms.slice(0, CARD_ROOMS)) lines.push({ key: `unread:${id}`, kind: 'unread', text: t('agentLinks.alert.unreadRoom', { room: room(id) }), roomId: id })
  more('unread', 'unread', Math.min(CARD_ROOMS, alerts.unread_rooms.length), alerts.unread_rooms.length)
  if (alerts.queued_tasks > 0) lines.push({ key: 'queued', kind: 'queued', text: t('agentLinks.alert.queued', { count: alerts.queued_tasks }) })
  return lines
}

export function activityInfo(
  now: AgentActivity,
  alerts: AgentAlerts | undefined,
  roomName: ((id: string) => string | null) | undefined,
  t: Translate,
) {
  const firstRoom = now.roomIds[0]
  const label = firstRoom ? `#${roomName?.(firstRoom) ?? t('agentLinks.someRoom')}` : ''
  const statusText = now.state === 'busy'
    ? (now.roomIds.length > 1 ? t('agentLinks.busyInMany', { room: label, count: now.roomIds.length - 1 }) : t('agentLinks.busyIn', { room: label }))
    : now.state === 'unavailable'
      ? t(UNAVAILABLE_KEYS[now.unavailableCode ?? ''] ?? 'agentLinks.unavailable.offline')
      : null
  // COL-20 — an agent that cannot answer shows its outline only, no badges.
  const mine = now.state === 'unavailable' ? undefined : alerts
  const alertLines = mine ? alertLinesFor(mine, id => `#${roomName?.(id) ?? t('agentLinks.someRoom')}`, t) : []
  return {
    statusText, roomId: firstRoom, alert: topAlert(mine), queued: mine?.queued_tasks ?? 0, alertLines,
  }
}

interface ActivityInfo extends ReturnType<typeof activityInfo> {
  onOpenRoom?: (id: string) => void
  onOpenHref?: (href: string) => void
}

export function ActivityLines({ data }: { data: ActivityInfo }) {
  return (
    <>
      {data.statusText && <span>
        {data.roomId && data.onOpenRoom
          ? <button type="button" className="agent-link-card__room" onClick={event => { event.stopPropagation(); data.onOpenRoom!(data.roomId!) }}>{data.statusText}</button>
          : data.statusText}
      </span>}
      {data.alertLines.map(line => {
        const open = line.href && data.onOpenHref ? () => data.onOpenHref!(line.href!)
          : line.roomId && data.onOpenRoom ? () => data.onOpenRoom!(line.roomId!) : null
        return <span key={line.key} className={`agent-link-card__alert is-${line.kind}`}>
          {open ? <button type="button" className="agent-link-card__room" onClick={event => { event.stopPropagation(); open() }}>{line.text}</button> : line.text}
        </span>
      })}
    </>
  )
}
