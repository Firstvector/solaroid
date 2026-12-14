import { describe, expect, it } from 'vitest'
import { formatGridDuration } from './format-grid-duration'

const plain = (duration: string) => duration.replaceAll('\u00a0', ' ')

describe('formatGridDuration', () => {
  it.each([
    [500, '<1 s'],
    [5_000, '5 s'],
    [46_999, '46 s'],
    [180_000, '3 m'],
    [5_407_000, '1 h 30 m 7 s'],
  ])('labels individual outage duration %i', (ms, expected) => {
    expect(plain(formatGridDuration(ms, 'en'))).toBe(expected)
  })

  it('rounds chart durations to minutes but preserves outages shorter than a minute', () => {
    const duration = 171 * 3_600_000 + 55 * 60_000 + 32_000
    expect(plain(formatGridDuration(duration, 'en', 'minute'))).toBe('171 h 56 m')
    expect(plain(formatGridDuration(duration, 'uk', 'minute'))).toBe('171 год 56 хв')
    expect(plain(formatGridDuration(5_000, 'en', 'minute'))).toBe('5 s')
  })

  it('distinguishes zero measured time from missing data', () => {
    expect(plain(formatGridDuration(0, 'en', 'minute'))).toBe('0 m')
    expect(formatGridDuration(undefined, 'en', 'minute')).toBe('—')
  })
})
