/**
 * A routine's schedule in words, always with the time zone it runs in.
 * Mirrors ``anygarden/goals/policy.py``: a cron schedule without a time
 * zone runs in UTC.
 */
import type { MessageKey } from '@/i18n/messages'

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string

export const DEFAULT_TIMEZONE = 'UTC'

const WEEKDAYS: Record<string, MessageKey> = {
  '0': 'chat.draft.sun', '1': 'chat.draft.mon', '2': 'chat.draft.tue', '3': 'chat.draft.wed',
  '4': 'chat.draft.thu', '5': 'chat.draft.fri', '6': 'chat.draft.sat', '7': 'chat.draft.sun',
}

/** A cron or interval schedule in words; ``null`` when it is not a common shape. */
export function describeSchedule(t: Translate, triggerType: string, config: Record<string, unknown>): string | null {
  if (triggerType === 'manual') return t('chat.draft.manual')
  if (triggerType === 'interval') {
    const seconds = Number(config.interval_seconds)
    if (!Number.isFinite(seconds) || seconds <= 0) return null
    if (seconds % 3600 === 0) return t('chat.draft.everyHours', { n: seconds / 3600 })
    if (seconds % 60 === 0) return t('chat.draft.everyMinutes', { n: seconds / 60 })
    return t('chat.draft.everySeconds', { n: seconds })
  }
  const parts = String(config.cron ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [minute, hour, dom, month, dow] = parts
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour) || dom !== '*' || month !== '*') return null
  const time = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  if (dow === '*') return t('chat.draft.daily', { time })
  if (dow === '1-5') return t('chat.draft.weekdays', { time })
  if (WEEKDAYS[dow]) return t('chat.draft.weekly', { day: t(WEEKDAYS[dow]), time })
  return null
}

/** The IANA time zone a cron schedule is read in. */
export function scheduleTimezone(config: Record<string, unknown>): string {
  return typeof config.timezone === 'string' && config.timezone ? config.timezone : DEFAULT_TIMEZONE
}

/** A cron schedule with its time zone: ``Every day at 09:00 · Asia/Seoul``. */
export function cronText(t: Translate, config: Record<string, unknown>): string {
  const words = describeSchedule(t, 'cron', config) ?? String(config.cron ?? '').trim()
  return [words, scheduleTimezone(config)].filter(Boolean).join(' · ')
}
