import { expect, it } from 'vitest'
import { formatNext } from './taskTime'

const now = new Date(2026, 11, 31, 9, 0).getTime()
const format = (locale: string) => (value: Date, options?: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(value)
const at = (month: number, day: number, hour: number) => new Date(month === 0 ? 2027 : 2026, month, day, hour, 0).toISOString()

it('[ROOM-20] shortens the next run to what tells it apart', () => {
  expect(formatNext(format('en'), at(11, 31, 17), now)).toBe('17:00')
  expect(formatNext(format('en'), at(0, 1, 17), now)).toBe('Fri 17:00')
  expect(formatNext(format('ko'), at(0, 1, 17), now)).toBe('금 17:00')
  expect(formatNext(format('en'), at(0, 9, 17), now)).toBe('Jan 9')
})
