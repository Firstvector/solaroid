import { describe, expect, it } from 'vitest'
import { gridHistorySeries, gridOutageSeconds, gridOutagesInRange } from './formulas'
import type { GridDay, GridOutage } from './types'

const days: readonly GridDay[] = [
  { date: '2026-10-30', outageSeconds: 3600, observedSeconds: 7200 },
  { date: '2026-10-31', outageSeconds: 0, observedSeconds: 86_400 },
  { date: '2026-11-02', outageSeconds: 9000, observedSeconds: 21_600 },
]

describe('grid state chart', () => {
  it('filters daily totals by the selected range without treating a missing day as zero', () => {
    const series = gridHistorySeries(days, 'daily', ['2026-11-02', '2026-10-31'])

    expect(series.periods).toEqual([
      { key: '2026-10-31', duration: { outageSeconds: 0, availableSeconds: 86_400, observedSeconds: 86_400 } },
      { key: '2026-11-01', duration: undefined },
      { key: '2026-11-02', duration: { outageSeconds: 9000, availableSeconds: 12_600, observedSeconds: 21_600 } },
    ])
    expect(series.total).toEqual({ outageSeconds: 9000, availableSeconds: 99_000, observedSeconds: 108_000 })
  })

  it('sums complete selected calendar months without inventing coverage before backfill', () => {
    const series = gridHistorySeries(days, 'monthly', ['2026-09', '2026-10'])

    expect(series.periods).toEqual([
      { key: '2026-09', duration: undefined },
      { key: '2026-10', duration: { outageSeconds: 3600, availableSeconds: 90_000, observedSeconds: 93_600 } },
    ])
    expect(series.total).toEqual(series.periods[1].duration)
  })

  it('does not require matching energy snapshots and keeps DST elapsed time as recorded', () => {
    const series = gridHistorySeries(
      [{ date: '2026-10-25', outageSeconds: 3600, observedSeconds: 90_000 }],
      'daily',
      undefined,
      ['2026-10-27', '2026-10-27'],
    )

    expect(series.periods.map(({ key }) => key)).toEqual(['2026-10-25', '2026-10-26', '2026-10-27'])
    expect(series.total).toEqual({ outageSeconds: 3600, availableSeconds: 86_400, observedSeconds: 90_000 })
    expect(series.periods[2].duration).toBeUndefined()
  })

  it('returns no observed time for a selection outside recorded history', () => {
    const series = gridHistorySeries(days, 'monthly', ['2026-12', '2026-12'])
    expect(series.periods).toEqual([{ key: '2026-12', duration: undefined }])
    expect(series.total).toBeUndefined()
  })

  it('keeps a selectable daily gap for a plant without energy rows', () => {
    const series = gridHistorySeries(days, 'daily', ['2026-11-01', '2026-11-01'])
    expect(series.periods).toEqual([{ key: '2026-11-01', duration: undefined }])
    expect(series.total).toBeUndefined()
  })

  it('shows a single full event in either daily or monthly selection across midnight', () => {
    const outage: GridOutage = {
      startedAt: '2026-11-30T21:10:00Z', observedUntil: '2026-11-30T23:40:00Z',
      firstDate: '2026-11-30', lastDate: '2026-12-01',
      timeZone: 'Europe/Kyiv', startsAtTransition: true, endKind: 'transition',
    }
    expect(gridOutagesInRange([outage], '2026-11-30', '2026-12-01')).toEqual([outage])
    expect(gridOutagesInRange([outage], '2026-12', '2026-12')).toEqual([outage])
    expect(gridOutagesInRange([outage], '2026-12-02', '2026-12-12')).toEqual([])
    expect(gridOutageSeconds(outage)).toBe(9000)
  })
})
