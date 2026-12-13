import { describe, expect, it } from 'vitest'
import { dailyHistoryBounds, dailyPresetRange, historyMonthKeys, latestDailyMonthRange, selectedDailyDateRange } from './date-range'
import { gridHistorySeries } from './formulas'
import type { GridDay } from './types'

const gridDays: readonly GridDay[] = [
  { date: '2026-10-25', outageSeconds: 3600, observedSeconds: 90_000 },
  { date: '2026-11-02', outageSeconds: 9000, observedSeconds: 21_600 },
  { date: '2026-11-03', outageSeconds: 0, observedSeconds: 86_400 },
]
const energyRows = [
  { date: new Date(2026, 9, 27) },
  { date: new Date(2026, 9, 29) },
]

describe('daily range', () => {
  it('follows a complete, reversed From/To range with no energy rows', () => {
    const bounds = dailyHistoryBounds([], gridDays)
    const selected = selectedDailyDateRange(bounds, 'range', '2026-10-26', '2026-10-25')
    const series = gridHistorySeries(gridDays, 'daily', selected, bounds)
    expect(selected).toEqual(['2026-10-25', '2026-10-26'])
    expect(series.periods.map(({ key }) => key)).toEqual(['2026-10-25', '2026-10-26'])
    expect(series.total?.outageSeconds).toBe(3600)
  })

  it('includes grid dates before and after the energy history', () => {
    const bounds = dailyHistoryBounds(energyRows, gridDays)
    expect(bounds).toEqual(['2026-10-25', '2026-11-03'])
    expect(latestDailyMonthRange(bounds!)).toEqual(['2026-11-01', '2026-11-03'])
    expect(dailyPresetRange(bounds, 7)).toEqual(['2026-10-28', '2026-11-03'])
    expect(selectedDailyDateRange(bounds, '7d', '', '')).toEqual(dailyPresetRange(bounds, 7))
    expect(selectedDailyDateRange(bounds, 'range', '', '')).toEqual(['2026-11-01', '2026-11-03'])
    expect(selectedDailyDateRange(bounds, 'all', '', '')).toBeUndefined()
  })

  it('limits presets to available days and retains energy-only behavior', () => {
    const bounds = dailyHistoryBounds(energyRows, [])
    expect(bounds).toEqual(['2026-10-27', '2026-10-29'])
    expect(dailyPresetRange(bounds, 30)).toEqual(bounds)
    expect(dailyHistoryBounds([], [])).toBeUndefined()
    expect(selectedDailyDateRange(undefined, '7d', '', '')).toBeUndefined()
  })
})

describe('monthly range', () => {
  it('includes grid-only months without creating energy rows or duplicate months', () => {
    const months = historyMonthKeys(energyRows, [
      { date: '2026-11-01', outageSeconds: 0, observedSeconds: 3600 },
      ...gridDays,
      { date: '2026-09-30', outageSeconds: 900, observedSeconds: 7200 },
    ])
    expect(months).toEqual(['2026-09', '2026-10', '2026-11'])
    expect(historyMonthKeys([], gridDays)).toEqual(['2026-10', '2026-11'])
  })

  it('counts calendar months in presets for sparse grid-only history', () => {
    const sparseDays = [
      { date: '2026-12-15', outageSeconds: 900, observedSeconds: 7200 },
      { date: '2026-01-22', outageSeconds: 0, observedSeconds: 86_400 },
    ]
    const months = historyMonthKeys([], sparseDays)
    expect(months).toHaveLength(12)
    expect(months[0]).toBe('2026-01')
    expect(months.slice(-3)).toEqual(['2026-10', '2026-11', '2026-12'])
    expect(gridHistorySeries(sparseDays, 'monthly', ['2026-10', '2026-10'])).toEqual({
      periods: [{ key: '2026-10', duration: undefined }],
      total: undefined,
    })
  })

  it('fills gaps across years and leaves empty history empty', () => {
    const march = { date: '2027-03-07', outageSeconds: 0, observedSeconds: 3600 }
    expect(historyMonthKeys([{ date: new Date(2026, 11, 28) }], [march])).toEqual([
      '2026-12', '2027-01', '2027-02', '2027-03',
    ])
    expect(historyMonthKeys([], [march])).toEqual(['2027-03'])
    expect(historyMonthKeys([], [])).toEqual([])
  })
})
