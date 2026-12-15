import { describe, expect, it } from 'vitest'
import { calendarPeriods, combinedBounds, elapsedKyivPeriodMs, kyivDayBounds, latestDailyMonthRange, resolveDailyRange } from './date-range'
import { gridOffHours, gridOutageDays, gridOutageRecords, gridOutages, gridPeriodTotals, gridTimeShares } from './formulas'
import type { GridHistoryDay, GridHistorySpan } from './types'

function span(state: GridHistorySpan['state'], from: string, until: string, starts = false): GridHistorySpan {
  return { from, until, state, ...(starts ? { confirmedStart: true } : {}) }
}

function day(date: string, ...spans: GridHistorySpan[]): GridHistoryDay {
  return { date, spans, observedUntil: spans.at(-1)!.until }
}

const hour = 3_600_000
const minute = 60_000

describe('Off-grid hours for plant comparison', () => {
  const days = [
    day('2025-12-31', span('off', '2025-12-31T20:00:00Z', '2025-12-31T22:00:00Z')),
    day('2026-11-30', span('on', '2026-11-30T10:00:00Z', '2026-11-30T12:00:00Z')),
    day('2026-12-01', span('off', '2026-12-01T10:00:00Z', '2026-12-01T11:30:00Z'), span('on', '2026-12-01T11:30:00Z', '2026-12-01T12:00:00Z')),
    day('2026-12-02', span('unavailable', '2026-12-02T10:00:00Z', '2026-12-02T12:00:00Z')),
    day('2026-12-04', span('off', '2026-12-04T10:00:00Z', '2026-12-04T13:00:00Z')),
  ]

  it('keeps a period without outages at zero and leaves untracked periods out', () => {
    expect([...gridOffHours(days, '2026-12', 'daily')]).toEqual([['2026-12-01', 1.5], ['2026-12-04', 3]])
    expect([...gridOffHours(days, '2026', 'monthly')]).toEqual([['2026-11', 0], ['2026-12', 4.5]])
    expect(gridOffHours(days, '2026-10', 'daily').size).toBe(0)
    expect(gridOffHours([], '2026', 'monthly').size).toBe(0)
  })
})

describe('Grid outage days', () => {
  it('cuts an outage at Kyiv midnight and keeps each part in its own period', () => {
    const days = [
      day('2026-11-30',
        span('on', '2026-11-30T20:30:00Z', '2026-11-30T21:20:00Z'),
        span('off', '2026-11-30T21:20:00Z', '2026-11-30T22:00:00Z', true)),
      day('2026-12-01',
        span('off', '2026-11-30T22:00:00Z', '2026-11-30T22:50:00Z'),
        span('on', '2026-11-30T22:50:00Z', '2026-12-01T22:00:00Z')),
    ]
    const midnight = Date.parse('2026-11-30T22:00:00Z')

    expect(gridOutageDays(days, '2026-11')).toMatchObject([{ date: '2026-11-30', until: midnight, outages: [
      { until: midnight, observedMs: 40 * minute, confirmedStart: true, end: 'confirmed', partial: false },
    ] }])
    expect(gridOutageDays(days, '2026-12-01')).toMatchObject([{
      date: '2026-12-01', from: midnight, on: [{ from: midnight + 50 * minute }], outages: [
        { from: midnight, observedMs: 50 * minute, confirmedStart: true, end: 'confirmed', partial: false },
      ],
    }])
  })

  it('reports an unknown boundary only on the day it belongs to', () => {
    const days = [
      day('2026-12-12', span('off', '2026-12-12T20:00:00Z', '2026-12-12T22:00:00Z')),
      day('2026-12-13',
        span('off', '2026-12-12T22:00:00Z', '2026-12-13T01:00:00Z'),
        span('unavailable', '2026-12-13T01:00:00Z', '2026-12-13T02:00:00Z'),
        span('on', '2026-12-13T02:00:00Z', '2026-12-13T03:00:00Z')),
    ]
    expect(gridOutageDays(days, '2026-12').map(({ outages }) => outages)).toMatchObject([
      [{ confirmedStart: false, end: 'confirmed', partial: true }],
      [{ confirmedStart: true, end: 'unknown', partial: true }],
    ])
  })

  it('leaves a short gap out of the spans and the duration, and skips days without outages', () => {
    const days = [
      day('2026-12-12', span('on', '2026-12-11T22:00:00Z', '2026-12-12T22:00:00Z')),
      day('2026-12-13',
        span('on', '2026-12-12T22:00:00Z', '2026-12-13T10:00:00Z'),
        span('off', '2026-12-13T10:00:00Z', '2026-12-13T11:00:00Z', true),
        span('unavailable', '2026-12-13T11:00:00Z', '2026-12-13T11:05:00Z'),
        span('off', '2026-12-13T11:05:00Z', '2026-12-13T12:00:00Z'),
        span('on', '2026-12-13T12:00:00Z', '2026-12-13T13:00:00Z')),
    ]
    const result = gridOutageDays(days, '2026-12')
    expect(result.map(({ date }) => date)).toEqual(['2026-12-13'])
    expect(result[0].outages).toMatchObject([{ observedMs: 115 * minute, partial: true }])
    expect(result[0].outages[0].spans).toHaveLength(2)
  })

  it('measures the Kyiv day across clock changes', () => {
    const hours = (date: string) => {
      const [from, until] = kyivDayBounds(date)
      return (until - from) / hour
    }
    expect(['2026-03-29', '2026-10-25', '2026-12-13'].map(hours)).toEqual([23, 25, 24])
  })
})

describe('Grid history', () => {
  it('allocates a cross-month outage to both days without recounting its start', () => {
    const days = [
      day('2026-11-30',
        span('on', '2026-11-30T20:30:00Z', '2026-11-30T21:20:00Z'),
        span('off', '2026-11-30T21:20:00Z', '2026-11-30T22:00:00Z', true)),
      day('2026-12-01',
        span('off', '2026-11-30T22:00:00+00:00', '2026-11-30T22:50:00Z'),
        span('on', '2026-11-30T22:50:00Z', '2026-12-01T22:00:00Z')),
    ]
    expect(gridPeriodTotals(days, ['2026-11', '2026-12'], true)).toEqual({
      periods: [
        { key: '2026-11', totals: { onMs: 50 * minute, offMs: 40 * minute, outageCount: 1 } },
        { key: '2026-12', totals: { onMs: 23 * hour + 10 * minute, offMs: 50 * minute, outageCount: 0 } },
      ],
      total: { onMs: 24 * hour, offMs: 90 * minute, outageCount: 1 },
    })
    expect(gridOutages(days)).toMatchObject([{
      firstDate: '2026-11-30', lastDate: '2026-12-01', observedMs: 90 * minute,
      confirmedStart: true, partial: false, end: 'confirmed',
    }])
    const records = gridOutageRecords(days, ['2026-12-01', '2026-12-01'])
    expect(records.count).toBe(1)
    expect(records.longest[0].observedMs).toBe(90 * minute)
    expect(gridOutageRecords(days, ['2026-12-02', '2026-12-31']).count).toBe(0)
  })

  it.each([10, 11])('uses the whole unavailable window across midnight (%i minutes)', (gap) => {
    const resumed = `2026-12-12T22:0${gap - 5}:00Z`
    const days = [
      day('2026-12-12',
        span('off', '2026-12-12T21:10:00Z', '2026-12-12T21:55:00Z', true),
        span('unavailable', '2026-12-12T21:55:00Z', '2026-12-12T22:00:00Z')),
      day('2026-12-13',
        span('unavailable', '2026-12-12T22:00:00Z', resumed),
        span('off', resumed, '2026-12-12T22:15:00Z'),
        span('on', '2026-12-12T22:15:00Z', '2026-12-12T23:00:00Z')),
    ]
    expect(gridPeriodTotals(days, ['2026-12-12', '2026-12-13'], false).total).toEqual({
      onMs: 45 * minute, offMs: (65 - gap) * minute, outageCount: 1,
    })
    expect(gridOutages(days)).toMatchObject(gap === 10 ? [
      { confirmedStart: true, partial: true, observedMs: 55 * minute, end: 'confirmed' },
    ] : [
      { confirmedStart: true, partial: true, observedMs: 45 * minute, end: 'unknown' },
      { confirmedStart: false, partial: true, observedMs: 9 * minute, end: 'confirmed' },
    ])
    expect(gridOutageRecords(days, ['2026-12-12', '2026-12-13']).count).toBe(0)
  })

  it('keeps missing spans, different states across unavailable and a real brief outage distinct', () => {
    const days = [day('2026-12-13',
      span('on', '2026-12-13T10:00:00Z', '2026-12-13T10:05:00Z'),
      span('unavailable', '2026-12-13T10:05:00Z', '2026-12-13T10:06:00Z'),
      span('off', '2026-12-13T10:06:00Z', '2026-12-13T10:08:00Z'),
      span('off', '2026-12-13T10:09:00Z', '2026-12-13T10:11:00Z'),
      span('on', '2026-12-13T10:11:00Z', '2026-12-13T10:12:00Z'),
      span('off', '2026-12-13T10:12:00.000000Z', '2026-12-13T10:12:00.500000Z', true),
    )]
    expect(gridOutages(days)).toMatchObject([
      { observedMs: 2 * minute, confirmedStart: false, end: 'unknown' },
      { observedMs: 2 * minute, confirmedStart: false, end: 'confirmed' },
      { observedMs: 500, confirmedStart: true, end: 'ongoing' },
    ])
    expect(gridPeriodTotals(days, ['2026-12-13'], false).total?.outageCount).toBe(1)
    expect(gridOutageRecords(days, ['2026-12-13', '2026-12-13'])).toEqual({ count: 0, longest: [], shortest: [] })
  })

  it('ranks exact durations both ways, limits results, and prefers the latest start on ties', () => {
    const date = '2026-12-13'
    const timestamp = (time: string) => `${date}T${time}Z`
    const days = [day(date,
      span('on', timestamp('10:00:00'), timestamp('10:01:00')),
      span('off', timestamp('10:01:00'), timestamp('10:01:30'), true),
      span('on', timestamp('10:01:30'), timestamp('11:00:00')),
      span('off', timestamp('11:00:00'), timestamp('11:30:00'), true),
      span('on', timestamp('11:30:00'), timestamp('12:00:00')),
      span('off', timestamp('12:00:00'), timestamp('12:00:30'), true),
      span('on', timestamp('12:00:30'), timestamp('13:00:00')),
      span('off', timestamp('13:00:00'), timestamp('13:29:55'), true),
      span('on', timestamp('13:29:55'), timestamp('14:00:00')),
      span('off', timestamp('14:00:00'), timestamp('14:30:00'), true),
      span('on', timestamp('14:30:00'), timestamp('15:00:00')),
    )]
    const records = gridOutageRecords(days, [date, date], 2)
    const starts = (...times: string[]) => times.map((time) => Date.parse(timestamp(time)))
    expect(records.count).toBe(5)
    expect(records.longest.map((record) => record.from)).toEqual(starts('14:00:00', '11:00:00'))
    expect(records.shortest.map((record) => record.from)).toEqual(starts('12:00:00', '10:01:00'))
  })

  it('leaves unobserved dates blank but keeps a measured zero for offline time', () => {
    const days = [
      day('2026-12-11', span('on', '2026-12-11T00:00:00Z', '2026-12-11T01:00:00Z')),
      day('2026-12-13', span('unavailable', '2026-12-13T00:00:00Z', '2026-12-13T01:00:00Z')),
    ]
    expect(gridPeriodTotals(days, ['2026-12-11', '2026-12-12', '2026-12-13'], false).periods.map((row) => row.totals)).toEqual([
      { onMs: hour, offMs: 0, outageCount: 0 }, undefined, undefined,
    ])
    expect(gridPeriodTotals(days, ['2026-12-12'], false)).toEqual({ periods: [{ key: '2026-12-12' }], total: undefined })
  })
})

describe('Grid-aware date ranges', () => {
  it('includes sparse grid-only months and uses calendar months for presets', () => {
    const bounds = combinedBounds(['2026-10', '2026-10'], ['2026-01', '2026-12'])
    const months = calendarPeriods(bounds, 'monthly')
    expect(months).toHaveLength(12)
    expect(months.slice(-3)).toEqual(['2026-10', '2026-11', '2026-12'])
  })

  it('honors explicit grid-only days and ends presets at the newest combined date', () => {
    const grid = ['2026-11-29', '2026-12-13'] as const
    expect(latestDailyMonthRange(grid)).toEqual(['2026-12-01', '2026-12-13'])
    const explicit = resolveDailyRange('range', '2026-11-30', '2026-11-30', combinedBounds(['', ''], grid))
    expect(calendarPeriods(explicit, 'daily')).toEqual(['2026-11-30'])
    expect(resolveDailyRange('7d', '', '', combinedBounds(['2026-12-02', '2026-12-09'], grid)))
      .toEqual(['2026-12-07', '2026-12-13'])
  })
})

describe('Grid time shares', () => {
  const asOf = Date.parse('2026-12-14T10:00:00Z')

  it('uses elapsed time, including gaps and unobserved days', () => {
    const bounds = ['2026-12-12', '2026-12-14'] as const
    expect(elapsedKyivPeriodMs(bounds, 'daily', asOf)).toBe(60 * hour)
    expect(gridTimeShares({ onMs: 36 * hour, offMs: 12 * hour, outageCount: 1 }, bounds, 'daily', asOf))
      .toEqual({ on: 60, off: 20 })
  })

  it('uses whole past months and stops the current month at the snapshot viewing time', () => {
    expect(elapsedKyivPeriodMs(['2026-11', '2026-11'], 'monthly', asOf)).toBe(720 * hour)
    expect(elapsedKyivPeriodMs(['2026-12', '2026-12'], 'monthly', asOf)).toBe(324 * hour)
    expect(elapsedKyivPeriodMs(['2026-11', '2026-12'], 'monthly', asOf)).toBe(1044 * hour)
  })

  it('uses Kyiv 23-hour and 25-hour days on DST transitions', () => {
    expect(elapsedKyivPeriodMs(['2026-03-29', '2026-03-29'], 'daily', asOf)).toBe(23 * hour)
    expect(elapsedKyivPeriodMs(['2026-10-25', '2026-10-25'], 'daily', asOf)).toBe(25 * hour)
    expect(elapsedKyivPeriodMs(['2026-10', '2026-10'], 'monthly', asOf)).toBe(745 * hour)
  })

  it('distinguishes measured zero from missing observations or a future period', () => {
    const bounds = ['2026-12-12', '2026-12-12'] as const
    const measured = { onMs: 24 * hour, offMs: 0, outageCount: 0 }
    expect(gridTimeShares(measured, bounds, 'daily', asOf)).toEqual({ on: 100, off: 0 })
    expect(gridTimeShares(undefined, bounds, 'daily', asOf)).toBeUndefined()
    expect(gridTimeShares(measured, ['2026-12-15', '2026-12-15'], 'daily', asOf)).toBeUndefined()
  })
})
