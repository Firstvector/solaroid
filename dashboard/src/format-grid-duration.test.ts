import { describe, expect, it } from 'vitest'
import { formatGridDuration, formatGridShare } from './format-grid-duration'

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

describe('formatGridShare', () => {
  it('keeps two decimals by default and rounds to whole percents on request', () => {
    expect(formatGridShare(57.268)).toBe('57.27%')
    expect(formatGridShare(0.004)).toBe('<0.01%')
    expect(formatGridShare(57.268, 0)).toBe('57%')
    expect(formatGridShare(0.4, 0)).toBe('<1%')
    expect(formatGridShare(0, 0)).toBe('0%')
    expect(formatGridShare(undefined, 0)).toBe('—')
  })
})
