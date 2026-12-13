import type { GridDay, MonthRow } from './types'

export const dailyRangePresets = [7, 14, 21, 30] as const
export type DailyRangeKey = 'all' | 'range' | `${typeof dailyRangePresets[number]}d`
type DayRange = readonly [string, string]

export function dateKey(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function dailyHistoryBounds(rows: readonly Pick<MonthRow, 'date'>[], gridDays: readonly GridDay[]): DayRange | undefined {
  let first = rows.length ? dateKey(rows[0].date) : ''
  let last = rows.length ? dateKey(rows[rows.length - 1].date) : ''
  for (const { date } of gridDays) {
    if (!first || date < first) first = date
    if (!last || date > last) last = date
  }
  return first && last ? [first, last] : undefined
}

export function historyMonthKeys(rows: readonly Pick<MonthRow, 'date'>[], gridDays: readonly GridDay[]): readonly string[] {
  const recorded = [...new Set([
    ...rows.map(({ date }) => dateKey(date).slice(0, 7)),
    ...gridDays.map(({ date }) => date.slice(0, 7)),
  ])].sort()
  const first = recorded[0]
  const last = recorded.at(-1)
  if (!first || !last) return []

  const months: string[] = []
  const end = new Date(last + '-01T00:00:00Z')
  for (const month = new Date(first + '-01T00:00:00Z'); month <= end; month.setUTCMonth(month.getUTCMonth() + 1)) {
    months.push(month.toISOString().slice(0, 7))
  }
  return months
}

export function latestDailyMonthRange([first, last]: DayRange): DayRange {
  const monthStart = last.slice(0, 7) + '-01'
  return [first > monthStart ? first : monthStart, last]
}

export function dailyPresetRange(bounds: DayRange | undefined, count: number): DayRange | undefined {
  if (!bounds) return undefined
  const [first, last] = bounds
  const start = new Date(last + 'T00:00:00Z')
  start.setUTCDate(start.getUTCDate() - count + 1)
  const from = start.toISOString().slice(0, 10)
  return [from < first ? first : from, last]
}

export function selectedDailyDateRange(
  bounds: DayRange | undefined,
  range: DailyRangeKey,
  from: string,
  to: string,
): DayRange | undefined {
  if (range === 'all') return undefined
  if (range !== 'range') return dailyPresetRange(bounds, Number.parseInt(range, 10))
  if (from && to) return from <= to ? [from, to] : [to, from]
  return bounds && latestDailyMonthRange(bounds)
}
