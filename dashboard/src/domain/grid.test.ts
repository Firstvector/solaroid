import { describe, expect, it } from 'vitest'
import { calendarPeriods, combinedBounds, latestDailyMonthRange, resolveDailyRange } from './date-range'
import { gridOutages, gridPeriodTotals } from './formulas'
import type { GridHistoryDay, GridHistorySpan } from './types'

function span(state: GridHistorySpan['state'], from: string, until: string, starts = false): GridHistorySpan {
  return { from, until, state, ...(starts ? { confirmedStart: true } : {}) }
}

function day(date: string, ...spans: GridHistorySpan[]): GridHistoryDay {
  return { date, spans, observedUntil: spans.at(-1)!.until }
}

const hour = 3_600_000
const minute = 60_000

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
