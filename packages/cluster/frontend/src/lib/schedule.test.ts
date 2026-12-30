import { describe, expect, it } from 'vitest'
import { cronText, describeSchedule } from './schedule'

describe('describeSchedule (#948)', () => {
  const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? JSON.stringify(vars) : ''}`

  it('puts common schedules into words and gives up on the rest', () => {
    expect(describeSchedule(t as never, 'cron', { cron: '0 9 * * *' })).toBe('chat.draft.daily{"time":"09:00"}')
    expect(describeSchedule(t as never, 'cron', { cron: '30 8 * * 1-5' })).toBe('chat.draft.weekdays{"time":"08:30"}')
    expect(describeSchedule(t as never, 'interval', { interval_seconds: 7200 })).toBe('chat.draft.everyHours{"n":2}')
    expect(describeSchedule(t as never, 'cron', { cron: '*/5 * * * *' })).toBeNull()
  })
})

describe('cronText', () => {
  const t = (key: string, vars?: Record<string, string | number>) => `${key}${vars ? JSON.stringify(vars) : ''}`

  it('[EXE-26] always names the time zone, UTC when the routine has none', () => {
    expect(cronText(t as never, { cron: '0 9 * * *', timezone: 'Asia/Seoul' })).toBe('chat.draft.daily{"time":"09:00"} · Asia/Seoul')
    expect(cronText(t as never, { cron: '*/5 * * * *' })).toBe('*/5 * * * * · UTC')
  })
})
